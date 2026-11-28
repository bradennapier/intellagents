/**
 * @packageDocumentation
 * The Ask dashboard tools (spec `combined-explorer` WS5): list, read, create, update, delete, restore, and change a shared dashboard of another account.
 * - Every write runs the widget queries that changed first ({@link checkWidgets}). One failed query writes nothing.
 * - Scope rule: `update_dashboard`, `delete_dashboard` and `restore_dashboard` refuse a shared dashboard of another account. `change_shared_dashboard` does that work and always needs the user's approval.
 *
 * <agent>The tool definitions and their schemas are in `shared/dashboard.ts`, so the approval cards (`src/ask/tools/DashboardCards.tsx`) read the same input. The prompt rules are `dashboardRules` in `prompt.ts`.</agent>
 */
import type { AnyServerTool } from '@tanstack/ai'
import {
  changeSharedDashboardDefinition,
  createDashboardDefinition,
  type Dashboard,
  dashboardHref,
  DashboardScope,
  dashboardSpecSchema,
  type DashboardSpec,
  type DashboardSummary,
  type DashboardWriteOutput,
  DEFAULT_TIME,
  deleteDashboardDefinition,
  listDashboardsDefinition,
  readDashboardDefinition,
  restoreDashboardDefinition,
  type UpdateDashboardInput,
  updateDashboardDefinition,
  widgetsOf,
} from '../shared/dashboard'
import { applyAskChanges, DashboardEditError, specFromAsk } from '../shared/dashboard-edit'
import { HttpStatus } from './constants'
import { type Actor, checkWidgets, DashboardStore } from './dashboards'
import { RequestError } from './errors'
import type { AiStore } from './store'

/**
 * The output of every write tool: what changed and where to open it.
 */
function written(dashboard: Dashboard, message: string): DashboardWriteOutput {
  return {
    dashboardId: dashboard.dashboardId,
    title: dashboard.spec.title,
    version: dashboard.version,
    scope: dashboard.scope,
    ownerName: dashboard.ownerName,
    widgetCount: widgetsOf(dashboard.spec).length,
    href: dashboardHref(dashboard.dashboardId),
    message,
  }
}

/**
 * The words for a scope in a tool message.
 */
const scopeText = (scope: DashboardScope): string =>
  scope === DashboardScope.Shared ? 'shared: every account sees it' : 'private: only its owner sees it'

/**
 * Runs a spec change, and turns a spec edit error into a 400 for the model.
 */
function edit(change: () => DashboardSpec): DashboardSpec {
  try {
    return dashboardSpecSchema.parse(change())
  } catch (error) {
    if (error instanceof DashboardEditError) throw new RequestError(error.message)
    throw error
  }
}

/**
 * The spec after an update input.
 */
const updatedSpec = (before: Dashboard, input: Omit<UpdateDashboardInput, 'scope'>) =>
  edit(() => applyAskChanges(before.spec, input))

/**
 * The model-facing form of a dashboard: snake case, every widget with its ID, and the facts that decide which tool may change it.
 */
function forModel(dashboard: Dashboard) {
  return {
    dashboard_id: dashboard.dashboardId,
    version: dashboard.version,
    scope: dashboard.scope,
    owner_name: dashboard.ownerName,
    owned_by_you: dashboard.mine,
    change_tool: dashboard.mine
      ? 'update_dashboard'
      : dashboard.scope === DashboardScope.Shared
        ? 'change_shared_dashboard'
        : 'none',
    deleted: dashboard.deleted,
    title: dashboard.spec.title,
    description: dashboard.spec.description ?? '',
    variables: dashboard.spec.variables ?? [],
    default_time: dashboard.spec.defaults?.time ?? DEFAULT_TIME,
    updated_at: dashboard.updatedAt,
    updated_by: dashboard.authorName,
    last_note: dashboard.note,
    href: dashboardHref(dashboard.dashboardId),
    groups: dashboard.spec.groups.map((group) => ({ title: group.title, widgets: group.widgets })),
  }
}

/**
 * The dashboard tools for one Ask turn.
 * - `approveAllWrites`: the user's "Ask before every change" setting. `change_shared_dashboard` asks in every mode.
 * - `reads` (list, read) also load with read-only tool access. `writes` load only when Ask may write.
 */
export function createDashboardTools(
  ai: AiStore,
  context: { owner: string; ownerName: string; threadId: string; approveAllWrites: boolean },
): { reads: AnyServerTool[]; writes: AnyServerTool[] } {
  const store = new DashboardStore(ai)
  const actor: Actor = { id: context.owner, name: context.ownerName, threadId: context.threadId }

  const list = listDashboardsDefinition.server(async ({ query, include_deleted }) => {
    const { dashboards, legacyGroups, deleted } = await store.list(actor.id)
    const wanted = query?.trim().toLowerCase()
    const matching = <T extends DashboardSummary>(items: readonly T[]) =>
      wanted ? items.filter((item) => `${item.title} ${item.description}`.toLowerCase().includes(wanted)) : [...items]
    const row = (item: DashboardSummary) => ({
      dashboard_id: item.dashboardId,
      title: item.title,
      scope: item.scope,
      owner_name: item.ownerName,
      owned_by_you: item.mine,
      version: item.version,
      widget_count: item.widgetCount,
      updated_at: item.updatedAt,
      href: dashboardHref(item.dashboardId),
    })
    return {
      dashboards: [
        ...matching(dashboards).map(row),
        ...(include_deleted
          ? matching(deleted).map((item) => ({ ...row(item), deleted: true, restore_version: item.restoreVersion }))
          : []),
      ],
      older_panel_groups: legacyGroups.map((group) => ({ name: group.name, panel_count: group.panelCount })),
    }
  })

  /**
   * A deleted dashboard that this account owns reads as its delete version with `restore_version`, so Ask can restore it without a guess.
   */
  const read = readDashboardDefinition.server(async ({ dashboard_id, version }) => {
    const dashboard = await store.get(actor.id, dashboard_id, version, { ownDeleted: true })
    return {
      ...forModel(dashboard),
      ...(dashboard.deleted && version === undefined ? { restore_version: dashboard.version - 1 } : {}),
    }
  })

  const create = createDashboardDefinition.server(async (input, ctx) => {
    const spec = edit(() => specFromAsk(input))
    await checkWidgets(ai, spec, null, ctx?.abortSignal)
    const dashboard = await store.create(actor, {
      spec,
      scope: input.scope,
      note: input.note || 'Ask created the dashboard.',
    })
    return written(dashboard, `The dashboard was created. It is ${scopeText(dashboard.scope)}.`)
  })

  /**
   * Refuses a write tool for a shared dashboard of another account, and names the tool that asks first.
   */
  async function owned(dashboardId: string): Promise<Dashboard> {
    const before = await store.get(actor.id, dashboardId)
    if (!before.mine && before.scope === DashboardScope.Shared) {
      throw new RequestError(
        `${before.ownerName || 'Another account'} owns this shared dashboard. Use change_shared_dashboard, which asks the user first, or clone it on the page.`,
        HttpStatus.Forbidden,
      )
    }
    return before
  }

  const update = updateDashboardDefinition.server(async (input, ctx) => {
    const before = await owned(input.dashboard_id)
    const spec = updatedSpec(before, input)
    await checkWidgets(ai, spec, before.spec, ctx?.abortSignal)
    const dashboard = await store.save(actor, input.dashboard_id, {
      spec,
      scope: input.scope ?? before.scope,
      note: input.note,
      baseVersion: input.base_version,
    })
    return written(dashboard, `Saved version ${dashboard.version}. The dashboard is ${scopeText(dashboard.scope)}.`)
  })

  const remove = deleteDashboardDefinition.server(async ({ dashboard_id, title, note }) => {
    const before = await owned(dashboard_id)
    if (before.spec.title !== title)
      throw new RequestError(
        'The title does not match this dashboard. Read the dashboard again and give its exact title.',
      )
    const dashboard = await store.remove(actor, dashboard_id, { baseVersion: before.version, note })
    return written(
      dashboard,
      `The dashboard was deleted. To bring it back, call restore_dashboard with version ${dashboard.version - 1} and base_version ${dashboard.version}. The owner can also restore it from "Recently deleted" on the Dashboards page.`,
    )
  })

  const restore = restoreDashboardDefinition.server(async ({ dashboard_id, version, base_version, note }) => {
    const rows = await store.versions(actor.id, dashboard_id)
    const newest = await store.get(actor.id, dashboard_id, rows[0]?.version)
    if (!newest.mine)
      throw new RequestError(
        `${newest.ownerName || 'Another account'} owns this dashboard. Use change_shared_dashboard with restore_version, which asks the user first.`,
        HttpStatus.Forbidden,
      )
    const dashboard = await store.restore(actor, dashboard_id, { version, baseVersion: base_version, note })
    return written(dashboard, `Version ${version} is now version ${dashboard.version}.`)
  })

  const changeShared = changeSharedDashboardDefinition.server(async (input, ctx) => {
    const before = await store.get(actor.id, input.dashboard_id)
    if (before.mine)
      throw new RequestError('This account owns this dashboard. Use update_dashboard or restore_dashboard.')
    if (before.scope !== DashboardScope.Shared)
      throw new RequestError('This dashboard is private to another account.', HttpStatus.Forbidden)
    if (input.restore_version !== undefined) {
      const dashboard = await store.restore(actor, input.dashboard_id, {
        version: input.restore_version,
        baseVersion: input.base_version,
        note: input.note,
      })
      return written(
        dashboard,
        `Restored version ${input.restore_version} of the shared dashboard of ${before.ownerName || 'another account'}. Every account sees the change.`,
      )
    }
    const spec = updatedSpec(before, input)
    await checkWidgets(ai, spec, before.spec, ctx?.abortSignal)
    const dashboard = await store.save(actor, input.dashboard_id, {
      spec,
      scope: before.scope,
      note: input.note,
      baseVersion: input.base_version,
    })
    return written(
      dashboard,
      `Saved version ${dashboard.version} of the shared dashboard of ${before.ownerName || 'another account'}. Every account sees the change.`,
    )
  })

  const approve = context.approveAllWrites
  return {
    reads: [list, read],
    writes: [
      { ...create, needsApproval: approve },
      { ...update, needsApproval: approve },
      { ...remove, needsApproval: approve },
      { ...restore, needsApproval: approve },
      { ...changeShared, needsApproval: true },
    ],
  }
}
