/**
 * @packageDocumentation
 * The demo form of {@link DashboardsApi} for `?demo=1`: two dashboards over the Saved fixtures, kept in memory. It makes no network call.
 * - Writes change the in-memory copy, so edit mode, versions, pins and restore all work on the demo page. A reload starts over.
 * - Widget results come from `saved/fixtures/panels.json` by widget ID. An unknown widget gets a small sample result.
 */
import { z } from 'zod'
import { panelSchema, resultColumnSchema } from '../../../shared/contract'
import {
  type Dashboard,
  DashboardAction,
  DashboardScope,
  type DashboardSpec,
  type DashboardSummary,
  type DashboardVersion,
  type DeletedDashboard,
  type PinnedDashboard,
  PROJECT_FILTER_SQL,
  SeriesStyle,
  VariableName,
  type WidgetKind,
  WidgetKind as Kind,
  WidgetWidth,
  type WidgetResult,
  widgetsOf,
  newDashboardId,
} from '../../../shared/dashboard'
import panels from '../../saved/fixtures/panels.json'
import { DashboardHttpError, type DashboardsApi } from './api'

/**
 * The account of the demo page.
 */
const ME = { id: 'demo-me', name: 'You' }
const TEAMMATE = { id: 'demo-teammate', name: 'Sam' }

const resultSchema = z.object({
  columns: z.array(resultColumnSchema),
  rows: z.array(z.record(z.string(), z.unknown())),
  truncated: z.boolean(),
  elapsedMs: z.number(),
})
const fixtures = new Map(Object.entries(z.record(z.string(), resultSchema).parse(panels.results)))
const fixturePanels = z.array(panelSchema).parse(panels.panels)

/**
 * Demo answers wait this long, so the loading states show for a moment as on the live page.
 */
const DELAY_MS = 240
const later = <T>(value: T, delay = DELAY_MS) =>
  new Promise<T>((resolve) => globalThis.setTimeout(() => resolve(structuredClone(value)), delay))

const costTotal = (fixtures.get('demo-panel-cost')?.rows ?? []).reduce((sum, row) => sum + Number(row.cost_usd), 0)

/**
 * Widget ID to fixture result.
 */
const RESULTS: Record<string, WidgetResult> = {
  w_costkpi1: {
    columns: [{ name: 'cost_usd', type: 'Float64' }],
    rows: [{ cost_usd: Math.round(costTotal * 100) / 100 }],
    truncated: false,
    elapsedMs: 4,
  },
  w_cachekp1: {
    columns: [{ name: 'share', type: 'Float64' }],
    rows: [{ share: 86.4 }],
    truncated: false,
    elapsedMs: 3,
  },
  w_costday1: fixtures.get('demo-panel-cost') as WidgetResult,
  w_cacheday: { ...(fixtures.get('demo-panel-cache') as WidgetResult) },
  w_toolfail: fixtures.get('demo-panel-fail') as WidgetResult,
  w_toolproj: fixtures.get('demo-panel-proj') as WidgetResult,
}

const sqlOf = (panelId: string) => fixturePanels.find((panel) => panel.panelId === panelId)?.sql ?? 'SELECT 1 AS value'

const costSpec: DashboardSpec = {
  title: 'Cost watch',
  description: 'Total spend, the daily cost of each model, and the share of input tokens that the cache served.',
  variables: [VariableName.Project, VariableName.Model],
  defaults: { time: '30d' },
  groups: [
    {
      id: 'g_summar',
      title: 'Summary',
      widgets: [
        {
          id: 'w_costkpi1',
          kind: Kind.Number,
          title: 'Total cost',
          sql: `SELECT round(sum(cost_usd), 2) AS cost_usd FROM idb.usage_unique WHERE ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} AND ${PROJECT_FILTER_SQL}`,
          column: 'cost_usd',
          unit: 'USD',
          width: WidgetWidth.Quarter,
        },
        {
          id: 'w_cachekp1',
          kind: Kind.Number,
          title: 'Cache share',
          description: 'Input tokens that the cache served.',
          sql: 'SELECT 86.4 AS share',
          column: 'share',
          unit: '%',
          width: WidgetWidth.Quarter,
        },
        {
          id: 'w_notes001',
          kind: Kind.Note,
          title: 'How to read this',
          markdown: 'Costs come from the **recorded usage** of each request. A day with no requests shows no point.',
          width: WidgetWidth.Half,
        },
      ],
    },
    {
      id: 'g_trends',
      title: 'Trends',
      widgets: [
        {
          id: 'w_costday1',
          kind: Kind.TimeSeries,
          title: 'Daily cost per model',
          sql: sqlOf('demo-panel-cost'),
          x: 'day',
          y: 'cost_usd',
          series: 'model',
          unit: 'USD',
          width: WidgetWidth.TwoThirds,
        },
        {
          id: 'w_cacheday',
          kind: Kind.TimeSeries,
          title: 'Cache share per day',
          sql: sqlOf('demo-panel-cache'),
          x: 'day',
          y: 'cache_read_share',
          style: SeriesStyle.Area,
          width: WidgetWidth.Third,
        },
      ],
    },
  ],
}

const toolSpec: DashboardSpec = {
  title: 'Tool health',
  description: 'Failed tool calls and the busiest projects.',
  variables: [VariableName.Project],
  groups: [
    {
      id: 'g_toolsx',
      title: '',
      widgets: [
        {
          id: 'w_toolfail',
          kind: Kind.Bar,
          title: 'Failed tool calls',
          sql: sqlOf('demo-panel-fail'),
          x: 'tool',
          y: 'failed',
          width: WidgetWidth.Half,
        },
        {
          id: 'w_toolproj',
          kind: Kind.Bar,
          title: 'Tool calls per project',
          sql: sqlOf('demo-panel-proj'),
          x: 'project',
          y: 'calls',
          width: WidgetWidth.Half,
        },
        {
          id: 'w_tooltabl',
          kind: Kind.Table,
          title: 'Failures by tool',
          sql: sqlOf('demo-panel-fail'),
          width: WidgetWidth.Full,
        },
      ],
    },
  ],
}
RESULTS.w_tooltabl = fixtures.get('demo-panel-fail') as WidgetResult

interface Row {
  dashboard: Dashboard
}

/**
 * A new in-memory demo API. Each call of the page gets its own copy (`useMemo`).
 */
export function createDemoDashboardsApi(): DashboardsApi {
  const history = new Map<string, Row[]>()
  const pins: string[] = []
  const now = Date.now()
  const iso = (offset: number) => new Date(now - offset).toISOString()
  function seed(
    id: string,
    spec: DashboardSpec,
    owner: { id: string; name: string },
    scope: DashboardScope,
    created: number,
  ) {
    history.set(id, [
      {
        dashboard: {
          dashboardId: id,
          version: 1,
          scope,
          owner: owner.id,
          ownerName: owner.name,
          author: owner.id,
          authorName: owner.name,
          action: DashboardAction.Create,
          note: 'Created the dashboard.',
          createdAt: iso(created),
          updatedAt: iso(created),
          deleted: false,
          spec,
          mine: owner.id === ME.id,
          canEdit: owner.id === ME.id || scope === DashboardScope.Shared,
        },
      },
    ])
  }
  seed('dash_democostwatc', costSpec, ME, DashboardScope.Shared, 3 * 86_400_000)
  seed('dash_demotoolheal', toolSpec, TEAMMATE, DashboardScope.Shared, 6 * 86_400_000)
  pins.push('dash_democostwatc')

  const newest = (id: string): Dashboard => {
    const rows = history.get(id)
    const top = rows?.at(-1)?.dashboard
    if (!top || top.deleted) throw new Error('No dashboard has this ID.')
    return top
  }
  function push(
    id: string,
    change: Partial<Dashboard> & { spec: DashboardSpec; action: DashboardAction; note: string },
  ): Dashboard {
    const rows = history.get(id) ?? []
    const top = rows.at(-1)?.dashboard
    const base: Dashboard = top ?? {
      dashboardId: id,
      version: 0,
      scope: DashboardScope.Private,
      owner: ME.id,
      ownerName: ME.name,
      author: ME.id,
      authorName: ME.name,
      action: DashboardAction.Create,
      note: '',
      createdAt: new Date().toISOString(),
      updatedAt: '',
      deleted: false,
      spec: change.spec,
      mine: true,
      canEdit: true,
    }
    const next: Dashboard = {
      ...base,
      ...change,
      version: base.version + 1,
      author: ME.id,
      authorName: ME.name,
      updatedAt: new Date().toISOString(),
      deleted: change.deleted ?? false,
    }
    next.canEdit = !next.deleted && (next.mine || next.scope === DashboardScope.Shared)
    history.set(id, [...rows, { dashboard: next }])
    return next
  }
  const summary = (dashboard: Dashboard): DashboardSummary => {
    const kinds: Partial<Record<WidgetKind, number>> = {}
    for (const widget of widgetsOf(dashboard.spec)) kinds[widget.kind] = (kinds[widget.kind] ?? 0) + 1
    return {
      dashboardId: dashboard.dashboardId,
      version: dashboard.version,
      scope: dashboard.scope,
      owner: dashboard.owner,
      ownerName: dashboard.ownerName,
      authorName: dashboard.authorName,
      createdAt: dashboard.createdAt,
      updatedAt: dashboard.updatedAt,
      title: dashboard.spec.title,
      description: dashboard.spec.description ?? '',
      widgetCount: widgetsOf(dashboard.spec).length,
      kinds,
      mine: dashboard.mine,
      pinned: pins.includes(dashboard.dashboardId),
    }
  }
  const sample = (): WidgetResult => ({
    columns: [{ name: 'value', type: 'UInt64' }],
    rows: [{ value: 42 }],
    truncated: false,
    elapsedMs: 2,
  })
  const tops = () =>
    [...history.values()].map((rows) => rows.at(-1)?.dashboard).filter((item): item is Dashboard => !!item)
  /**
   * The rail list: a deleted dashboard leaves it, as on the server.
   */
  const pinned = () =>
    pins.flatMap((id): PinnedDashboard[] => {
      const top = history.get(id)?.at(-1)?.dashboard
      return top && !top.deleted ? [{ dashboardId: id, title: top.spec.title }] : []
    })
  /**
   * A save on an older version than the newest is a 409, as on the server (`server/dashboards.ts` `change`).
   */
  const checkBase = (id: string, baseVersion: number | undefined) => {
    const top = history.get(id)?.at(-1)?.dashboard
    if (top && baseVersion !== undefined && top.version !== baseVersion)
      throw new DashboardHttpError(
        409,
        `${top.authorName} saved version ${top.version} after version ${baseVersion}. Read the dashboard again and repeat the change.`,
      )
  }

  return {
    list: () =>
      later({
        dashboards: tops()
          .filter((item) => !item.deleted)
          .map(summary)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        legacyGroups: [],
        deleted: tops()
          .filter((item) => item.deleted && item.mine)
          .map((item): DeletedDashboard => ({ ...summary(item), restoreVersion: item.version - 1 })),
      }),
    get: (id, version) =>
      later(
        version
          ? (history.get(id)?.find((row) => row.dashboard.version === version)?.dashboard ?? newest(id))
          : newest(id),
      ),
    versions: (id) =>
      later(
        (history.get(id) ?? [])
          .map(({ dashboard }): DashboardVersion => ({
            version: dashboard.version,
            action: dashboard.action,
            note: dashboard.note,
            author: dashboard.author,
            authorName: dashboard.authorName,
            createdAt: dashboard.updatedAt,
            title: dashboard.spec.title,
            scope: dashboard.scope,
            widgetCount: widgetsOf(dashboard.spec).length,
            deleted: dashboard.deleted,
          }))
          .reverse(),
      ),
    create: (input) =>
      later(
        push(newDashboardId(), {
          spec: input.spec,
          scope: input.scope,
          action: DashboardAction.Create,
          note: input.note ?? 'Created the dashboard.',
          mine: true,
          owner: ME.id,
          ownerName: ME.name,
        }),
      ),
    save: async (id, input) => {
      checkBase(id, input.baseVersion)
      return later(
        push(id, {
          spec: input.spec,
          scope: input.scope,
          action: DashboardAction.Update,
          note: input.note ?? 'Changed the dashboard.',
        }),
      )
    },
    remove: (id) =>
      later(
        push(id, {
          spec: newest(id).spec,
          action: DashboardAction.Delete,
          note: 'Deleted the dashboard.',
          deleted: true,
        }),
      ),
    restore: async (id, version, baseVersion) => {
      const source = history.get(id)?.find((row) => row.dashboard.version === version)?.dashboard
      if (!source) throw new Error(`This dashboard has no version ${version}.`)
      checkBase(id, baseVersion)
      return later(
        push(id, {
          spec: source.spec,
          scope: source.scope,
          action: DashboardAction.Restore,
          note: `Restored version ${version}.`,
        }),
      )
    },
    clone: (id, input = {}) =>
      later(
        push(newDashboardId(), {
          spec: { ...newest(id).spec, title: input.title || `${newest(id).spec.title} (copy)` },
          scope: input.scope ?? DashboardScope.Private,
          action: DashboardAction.Clone,
          note: 'Copied.',
          mine: true,
          owner: ME.id,
          ownerName: ME.name,
        }),
      ),
    pins: () => later(pinned()),
    setPin: (id, on) => {
      const index = pins.indexOf(id)
      if (on && index === -1) pins.push(id)
      if (!on && index !== -1) pins.splice(index, 1)
      return later(pinned(), 60)
    },
    prefs: () => later({}),
    savePrefs: (_id, prefs) => later(prefs, 0),
    runWidget: (_id, widgetId) => later(RESULTS[widgetId] ?? sample(), DELAY_MS + Math.random() * 300),
    runSql: () => later(sample()),
    migrateLegacy: () => later([]),
    findLegacy: () => later(null),
    legacyPanels: () => later([]),
    runLegacySql: () => later(sample()),
  }
}
