/**
 * @packageDocumentation
 * The dashboard store in ClickHouse `ai.*`, widget query runs and whole-dashboard validation (spec `combined-explorer` WS5).
 * - A dashboard is its newest row in `ai.dashboard_versions`. Each save inserts the next version with the whole spec, so a save is one insert.
 * - A file lock per dashboard (the Ask stream lock directory) makes "read the newest version, insert the next" safe across the services that share the database.
 * - Access: a reader sees a shared dashboard and their own private ones. Any reader can change the widgets of a shared dashboard. Only the owner can delete it or change its scope.
 *
 * <agent>
 * - Routes: `dashboards-rest.ts`. Ask tools: `dashboards-tools.ts`. Shared schemas and spec changes: `shared/dashboard.ts`, `shared/dashboard-edit.ts`.
 * - Reads must also work on the test fake (`test-support.ts`), which ignores `LIMIT 1 BY` and most params: every read narrows and reduces the rows in code again.
 * - Never write the text `deleted = 0` in a version query: the fake filters on it before the newest version is chosen, so a deleted dashboard would show again.
 * </agent>
 */
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { SqlKind, type Panel } from '../shared/contract'
import {
  chartOf,
  type Dashboard,
  DashboardAction,
  type DashboardList,
  type DashboardPrefs,
  dashboardPrefsSchema,
  DashboardScope,
  type DashboardSpec,
  dashboardSpecSchema,
  type DashboardSummary,
  type DashboardVersion,
  type DeletedDashboard,
  type LegacyGroup,
  missesNoProject,
  type PinnedDashboard,
  PROJECT_FILTER_SQL,
  type QueryWidget,
  readMetric,
  WidgetKind,
  type WidgetParams,
  widgetParams,
  type WidgetResult,
  widgetsOf,
  newDashboardId,
  newGroupId,
} from '../shared/dashboard'
import { widgetOfPanel } from '../shared/dashboard-edit'
import { validateChartColumns } from './charts'
import { QuerySettings } from './clickhouse'
import { AiTable, HttpStatus, Limits } from './constants'
import { RequestError } from './errors'
import { classify } from './sql-guard'
import { type AiStore, nextTimestamp } from './store'
import { tryStreamLock } from './stream-lock'

/**
 * The account that makes a change. `name` is stored beside the ID, so the history shows a name.
 */
export interface Actor {
  id: string
  name: string
  /**
   * The Ask thread that made the change, when Ask made it.
   */
  threadId?: string | undefined
}

/**
 * The author of a dashboard change that a machine request makes: an Ask turn with the machine password (the eval harness) has no account.
 * - Its private dashboards are visible to no person. Use shared scope or clean up with a delete version (`server/evals/run.ts`).
 */
export const MACHINE_ACTOR: Actor = { id: 'machine', name: 'Machine API' }

const versionRowSchema = z.object({
  dashboard_id: z.string(),
  version: z.coerce.number().int(),
  scope: z.enum(DashboardScope),
  owner: z.string(),
  owner_name: z.string(),
  author: z.string(),
  author_name: z.string(),
  action: z.enum(DashboardAction),
  note: z.string(),
  title: z.string(),
  spec: z.string(),
  thread_id: z.string(),
  deleted: z.coerce.number(),
  created_at: z.string(),
})
type VersionRow = z.infer<typeof versionRowSchema>

const pinRowSchema = z.object({
  account: z.string(),
  dashboard_id: z.string(),
  pinned: z.coerce.number(),
  updated_at: z.string(),
})
const prefsRowSchema = z.object({
  account: z.string(),
  dashboard_id: z.string(),
  prefs: z.string(),
  updated_at: z.string(),
})

/**
 * Widget queries: the analytic memory limits of Ask, and at most {@link Limits.QueryRows} rows (the rest are cut).
 */
const WIDGET_SETTINGS = {
  ...QuerySettings.Analytics,
  max_result_rows: String(Limits.QueryRows),
  result_overflow_mode: 'break',
  max_execution_time: '60',
} as const

/**
 * How many widget queries run at once while a save checks them.
 */
const CHECK_CONCURRENCY = 4

/**
 * How long a save waits for the lock of its dashboard, in milliseconds.
 */
const LOCK_WAIT_MS = 3000

/**
 * Runs `change` while this process holds the file lock of dashboard `id`.
 * - The lock shares the Ask stream lock directory, so the production and development servers on one host see the same lock.
 */
export async function withDashboardLock<T>(id: string, change: () => Promise<T>): Promise<T> {
  const until = performance.now() + LOCK_WAIT_MS
  do {
    const lock = await tryStreamLock('thread-state', `dashboard:${id}`)
    if (lock) {
      try {
        return await change()
      } finally {
        await lock.close()
      }
    }
    await delay(30)
  } while (performance.now() < until)
  throw new RequestError('Another change of this dashboard is being saved. Try again in a moment.', HttpStatus.Conflict)
}

/**
 * The newest row of each dashboard in `rows`.
 */
function newestOfEach(rows: readonly VersionRow[]): VersionRow[] {
  const newest = new Map<string, VersionRow>()
  for (const row of rows) {
    const current = newest.get(row.dashboard_id)
    if (!current || row.version > current.version) newest.set(row.dashboard_id, row)
  }
  return [...newest.values()]
}

const parseSpec = (row: VersionRow): DashboardSpec => dashboardSpecSchema.parse(JSON.parse(row.spec))

/**
 * True when `account` may see the dashboard of `row`.
 */
export const canRead = (row: Pick<VersionRow, 'scope' | 'owner'>, account: string): boolean =>
  row.scope === DashboardScope.Shared || row.owner === account
/**
 * True when `account` may change the spec: the owner, or any account for a shared dashboard.
 */
export const canEdit = (row: Pick<VersionRow, 'scope' | 'owner'>, account: string): boolean =>
  row.owner === account || row.scope === DashboardScope.Shared

/**
 * The widget count per kind of a spec.
 */
function kindsOf(spec: DashboardSpec): Partial<Record<WidgetKind, number>> {
  const counts: Partial<Record<WidgetKind, number>> = {}
  for (const widget of widgetsOf(spec)) counts[widget.kind] = (counts[widget.kind] ?? 0) + 1
  return counts
}

/**
 * `dash_` and 12 characters from the SHA-256 of an `ai.panels` group name: the same name always gives the same ID, so a second migration finds the first.
 */
export function legacyDashboardId(name: string): string {
  const digest = createHash('sha256').update(`legacy:${name}`).digest()
  let out = ''
  for (const byte of digest) {
    if (byte >= 252) continue
    out += '0123456789abcdefghijklmnopqrstuvwxyz'[byte % 36]
    if (out.length === 12) break
  }
  return `dash_${out}`
}

/**
 * Runs one widget query as the telemetry reader with the variable values as query parameters.
 * - The SQL guard refuses a statement that is not a read, so a widget can never write.
 */
export async function runWidgetQuery(
  ai: AiStore,
  sql: string,
  params: WidgetParams,
  signal?: AbortSignal,
): Promise<WidgetResult> {
  const reader = ai.telemetryReader
  const { kind, reason } = await classify(sql, reader, signal)
  if (kind !== SqlKind.Read) throw new RequestError(`A widget runs read queries only. ${reason}`)
  const result = await reader.query(sql, { params: { ...params }, settings: WIDGET_SETTINGS, signal })
  return {
    columns: result.columns,
    rows: result.rows,
    truncated: result.rowCount >= Limits.QueryRows,
    elapsedMs: result.elapsedMs,
  }
}

/**
 * Why one widget cannot show its result, or null when it can.
 */
function widgetProblem(widget: QueryWidget, result: WidgetResult): string | null {
  const chart = chartOf(widget)
  if (chart) {
    validateChartColumns(chart, result.columns)
    return null
  }
  if (widget.kind === WidgetKind.Number && result.rows.length > 0 && readMetric(widget.column, result) === undefined) {
    return `A key number needs one row with a number in the "${widget.column}" column. The query returned ${result.rows.length} rows.`
  }
  return null
}

/**
 * The save error of a widget SQL that {@link missesNoProject}: it gives the form to use.
 */
const NO_PROJECT_PROBLEM = `The SQL reads {project:String} but cannot match the "(none)" choice of the variable bar, so that choice would show 0. Use ${PROJECT_FILTER_SQL}.`

/**
 * Runs each query widget of `spec` that `before` does not have with the same SQL and display, and checks its columns.
 * - One failed widget refuses the whole save: the caller writes nothing. The error lists every failed widget, so Ask can fix them in one change.
 * - An unchanged widget is not run again: a save of one widget does not fail because the data of another widget changed.
 * - A changed widget whose project filter {@link missesNoProject} fails before its query runs.
 */
export async function checkWidgets(
  ai: AiStore,
  spec: DashboardSpec,
  before: DashboardSpec | null,
  signal?: AbortSignal,
): Promise<void> {
  const old = new Map((before ? widgetsOf(before) : []).map((widget) => [widget.id, JSON.stringify(widget)]))
  const todo = widgetsOf(spec).filter(
    (widget): widget is QueryWidget => widget.kind !== WidgetKind.Note && old.get(widget.id) !== JSON.stringify(widget),
  )
  const params = widgetParams(spec.defaults ?? {})
  const failures: string[] = []
  for (let start = 0; start < todo.length; start += CHECK_CONCURRENCY) {
    signal?.throwIfAborted()
    await Promise.all(
      todo.slice(start, start + CHECK_CONCURRENCY).map(async (widget) => {
        if (missesNoProject(widget.sql)) {
          failures.push(`Widget "${widget.title}": ${NO_PROJECT_PROBLEM}`)
          return
        }
        try {
          const problem = widgetProblem(widget, await runWidgetQuery(ai, widget.sql, params, signal))
          if (problem) failures.push(`Widget "${widget.title}": ${problem}`)
        } catch (error) {
          if (signal?.aborted) throw error
          failures.push(`Widget "${widget.title}": ${error instanceof Error ? error.message : String(error)}`)
        }
      }),
    )
  }
  if (failures.length) throw new RequestError(`Nothing was saved. ${failures.join(' ')}`)
}

/**
 * The fields of a save that the caller chooses.
 */
interface SaveInput {
  spec: DashboardSpec
  scope: DashboardScope
  note: string
}

export class DashboardStore {
  constructor(private readonly ai: AiStore) {}

  private get reader() {
    return this.ai.clients.reader
  }

  /**
   * Every row of one dashboard, oldest version first.
   */
  private async rowsOf(dashboardId: string): Promise<VersionRow[]> {
    const result = await this.reader.query(
      `SELECT * FROM ${AiTable.DashboardVersions} FINAL WHERE dashboard_id = {dashboardId:String} ORDER BY version`,
      {
        params: { dashboardId },
        settings: QuerySettings.State,
      },
    )
    return result.rows
      .map((row) => versionRowSchema.parse(row))
      .filter((row) => row.dashboard_id === dashboardId)
      .sort((a, b) => a.version - b.version)
  }

  /**
   * The newest row of every dashboard, deleted ones included.
   */
  private async newestRows(): Promise<VersionRow[]> {
    const result = await this.reader.query(
      `SELECT * FROM ${AiTable.DashboardVersions} FINAL ORDER BY dashboard_id, version DESC LIMIT 1 BY dashboard_id`,
      { settings: QuerySettings.State },
    )
    return newestOfEach(result.rows.map((row) => versionRowSchema.parse(row)))
  }

  /**
   * The first and the newest row of a dashboard. A missing or unreadable dashboard is a 404, so its existence stays private.
   */
  private async readable(account: string, dashboardId: string): Promise<{ rows: VersionRow[]; newest: VersionRow }> {
    const rows = await this.rowsOf(dashboardId)
    const newest = rows.at(-1)
    if (!newest || !canRead(newest, account))
      throw new RequestError('No dashboard has this ID, or it is private to another account.', HttpStatus.NotFound)
    return { rows, newest }
  }

  private toDashboard(row: VersionRow, first: VersionRow, account: string): Dashboard {
    return {
      dashboardId: row.dashboard_id,
      version: row.version,
      scope: row.scope,
      owner: row.owner,
      ownerName: row.owner_name,
      author: row.author,
      authorName: row.author_name,
      action: row.action,
      note: row.note,
      createdAt: first.created_at,
      updatedAt: row.created_at,
      deleted: row.deleted === 1,
      spec: parseSpec(row),
      mine: row.owner === account,
      canEdit: canEdit(row, account) && row.deleted !== 1,
    }
  }

  /**
   * The pinned dashboard IDs of `account`, oldest pin first.
   */
  private async pinnedIds(account: string): Promise<string[]> {
    const result = await this.reader.query(
      `SELECT * FROM ${AiTable.DashboardPins} FINAL WHERE account = {account:String}`,
      { params: { account }, settings: QuerySettings.State },
    )
    const newest = new Map<string, z.infer<typeof pinRowSchema>>()
    for (const raw of result.rows) {
      const row = pinRowSchema.parse(raw)
      if (row.account !== account) continue
      const current = newest.get(row.dashboard_id)
      if (!current || row.updated_at >= current.updated_at) newest.set(row.dashboard_id, row)
    }
    return [...newest.values()]
      .filter((row) => row.pinned === 1)
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
      .map((row) => row.dashboard_id)
  }

  /**
   * The dashboards `account` can see, newest change first, and the `ai.panels` groups that no dashboard took over.
   */
  async list(account: string): Promise<DashboardList> {
    const [rows, pins, panels] = await Promise.all([this.newestRows(), this.pinnedIds(account), this.ai.listPanels()])
    const firstTimes = await this.firstTimes()
    const pinned = new Set(pins)
    const dashboards: DashboardSummary[] = []
    const deleted: DeletedDashboard[] = []
    const migrated = new Set<string>()
    for (const row of rows) {
      const spec = parseSpec(row)
      if (spec.legacyName !== undefined) migrated.add(spec.legacyName)
      if (!canRead(row, account)) continue
      const summary: DashboardSummary = {
        dashboardId: row.dashboard_id,
        version: row.version,
        scope: row.scope,
        owner: row.owner,
        ownerName: row.owner_name,
        authorName: row.author_name,
        createdAt: firstTimes.get(row.dashboard_id) ?? row.created_at,
        updatedAt: row.created_at,
        title: spec.title,
        description: spec.description ?? '',
        widgetCount: widgetsOf(spec).length,
        kinds: kindsOf(spec),
        mine: row.owner === account,
        pinned: pinned.has(row.dashboard_id),
        ...(spec.legacyName !== undefined ? { legacyName: spec.legacyName } : {}),
      }
      /**
       * A delete inserts one row after a row that is not deleted ({@link DashboardStore.remove}), so the version before it holds the last spec.
       */
      if (row.deleted !== 1) dashboards.push(summary)
      else if (row.owner === account && row.version > 1)
        deleted.push({ ...summary, pinned: false, restoreVersion: row.version - 1 })
    }
    dashboards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title))
    deleted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { dashboards, legacyGroups: legacyGroups(panels, migrated), deleted }
  }

  /**
   * The time of the first version of each dashboard.
   */
  private async firstTimes(): Promise<Map<string, string>> {
    const result = await this.reader.query(
      `SELECT dashboard_id, min(created_at) AS created_at FROM ${AiTable.DashboardVersions} FINAL GROUP BY dashboard_id`,
      { settings: QuerySettings.State },
    )
    const times = new Map<string, string>()
    for (const raw of result.rows) {
      const row = z.object({ dashboard_id: z.string(), created_at: z.string() }).safeParse(raw)
      if (!row.success) continue
      const current = times.get(row.data.dashboard_id)
      if (!current || row.data.created_at < current) times.set(row.data.dashboard_id, row.data.created_at)
    }
    return times
  }

  /**
   * One dashboard, or one of its versions. A deleted dashboard is a 404, except a version read: the history and a restore need it.
   * - `ownDeleted`: return the delete version of a dashboard that `account` owns instead of the 404 (`read_dashboard` of Ask). Another account still gets the 404.
   */
  async get(
    account: string,
    dashboardId: string,
    version?: number,
    options: { ownDeleted?: boolean } = {},
  ): Promise<Dashboard> {
    const { rows, newest } = await this.readable(account, dashboardId)
    const first = rows[0] as VersionRow
    if (version === undefined) {
      if (newest.deleted === 1 && !(options.ownDeleted && newest.owner === account)) {
        throw new RequestError(
          newest.owner === account
            ? 'This dashboard was deleted. Restore it from "Recently deleted" on the Dashboards page or from its history.'
            : 'This dashboard was deleted. Only its owner can restore it.',
          HttpStatus.NotFound,
        )
      }
      return this.toDashboard(newest, first, account)
    }
    const row = rows.find((item) => item.version === version)
    if (!row) throw new RequestError(`This dashboard has no version ${version}.`, HttpStatus.NotFound)
    return { ...this.toDashboard(row, first, account), canEdit: false }
  }

  /**
   * The history of one dashboard, newest version first.
   */
  async versions(account: string, dashboardId: string): Promise<DashboardVersion[]> {
    const { rows } = await this.readable(account, dashboardId)
    return rows
      .map((row) => {
        const spec = parseSpec(row)
        return {
          version: row.version,
          action: row.action,
          note: row.note,
          author: row.author,
          authorName: row.author_name,
          createdAt: row.created_at,
          title: spec.title,
          scope: row.scope,
          widgetCount: widgetsOf(spec).length,
          deleted: row.deleted === 1,
        }
      })
      .reverse()
  }

  /**
   * Inserts version `version` of `dashboardId` and returns it as the API shape.
   */
  private async insert(
    actor: Actor,
    dashboardId: string,
    version: number,
    owner: { id: string; name: string },
    input: SaveInput & { action: DashboardAction; deleted?: boolean },
    previous: VersionRow[],
  ): Promise<Dashboard> {
    const row: VersionRow = {
      dashboard_id: dashboardId,
      version,
      scope: input.scope,
      owner: owner.id,
      owner_name: owner.name,
      author: actor.id,
      author_name: actor.name,
      action: input.action,
      note: input.note,
      title: input.spec.title,
      spec: JSON.stringify(dashboardSpecSchema.parse(input.spec)),
      thread_id: actor.threadId ?? '',
      deleted: input.deleted ? 1 : 0,
      created_at: nextTimestamp(previous.map((item) => item.created_at)),
    }
    await this.ai.clients.agent.insert(AiTable.DashboardVersions, [row])
    return this.toDashboard(row, previous[0] ?? row, actor.id)
  }

  /**
   * Creates a dashboard. The caller has checked the widgets ({@link checkWidgets}).
   * - `dashboardId` is given only by a migration, which needs a fixed ID. A taken ID returns the existing dashboard.
   */
  async create(
    actor: Actor,
    input: SaveInput & { action?: DashboardAction; dashboardId?: string },
  ): Promise<Dashboard> {
    const dashboardId = input.dashboardId ?? newDashboardId()
    return withDashboardLock(dashboardId, async () => {
      const rows = await this.rowsOf(dashboardId)
      const newest = rows.at(-1)
      if (newest) return this.toDashboard(newest, rows[0] as VersionRow, actor.id)
      return this.insert(
        actor,
        dashboardId,
        1,
        { id: actor.id, name: actor.name },
        { ...input, action: input.action ?? DashboardAction.Create },
        [],
      )
    })
  }

  /**
   * Runs `change` on the newest row under the dashboard lock, after the access and version checks.
   * - `baseVersion`: the version the caller saw. A newer version refuses the change (409), so two editors never lose each other's work.
   */
  private async change<T>(
    actor: Actor,
    dashboardId: string,
    baseVersion: number | undefined,
    change: (newest: VersionRow, rows: VersionRow[]) => Promise<T>,
  ): Promise<T> {
    return withDashboardLock(dashboardId, async () => {
      const { rows, newest } = await this.readable(actor.id, dashboardId)
      if (baseVersion !== undefined && newest.version !== baseVersion) {
        throw new RequestError(
          `${newest.author_name || 'Another account'} saved version ${newest.version} after version ${baseVersion}. Read the dashboard again and repeat the change.`,
          HttpStatus.Conflict,
        )
      }
      return change(newest, rows)
    })
  }

  /**
   * Saves a new version of the spec. The caller has checked the widgets that changed ({@link checkWidgets}).
   * - Only the owner may change the scope.
   */
  async save(
    actor: Actor,
    dashboardId: string,
    input: SaveInput & { baseVersion?: number | undefined; action?: DashboardAction },
  ): Promise<Dashboard> {
    return this.change(actor, dashboardId, input.baseVersion, async (newest, rows) => {
      if (newest.deleted === 1)
        throw new RequestError('This dashboard was deleted. Restore it first.', HttpStatus.Conflict)
      if (!canEdit(newest, actor.id))
        throw new RequestError('Only the owner can change this private dashboard.', HttpStatus.Forbidden)
      if (input.scope !== newest.scope && newest.owner !== actor.id)
        throw new RequestError(
          `Only the owner (${newest.owner_name || 'another account'}) can change who sees this dashboard.`,
          HttpStatus.Forbidden,
        )
      return this.insert(
        actor,
        dashboardId,
        newest.version + 1,
        { id: newest.owner, name: newest.owner_name },
        { ...input, action: input.action ?? DashboardAction.Update },
        rows,
      )
    })
  }

  /**
   * Deletes a dashboard: a newer version with `deleted = 1` and the last spec. Only the owner can delete.
   */
  async remove(
    actor: Actor,
    dashboardId: string,
    input: { baseVersion?: number | undefined; note?: string | undefined },
  ): Promise<Dashboard> {
    return this.change(actor, dashboardId, input.baseVersion, async (newest, rows) => {
      if (newest.deleted === 1) return this.toDashboard(newest, rows[0] as VersionRow, actor.id)
      if (newest.owner !== actor.id)
        throw new RequestError(
          `Only the owner (${newest.owner_name || 'another account'}) can delete this dashboard.`,
          HttpStatus.Forbidden,
        )
      return this.insert(
        actor,
        dashboardId,
        newest.version + 1,
        { id: newest.owner, name: newest.owner_name },
        {
          spec: parseSpec(newest),
          scope: newest.scope,
          note: input.note || 'Deleted the dashboard.',
          action: DashboardAction.Delete,
          deleted: true,
        },
        rows,
      )
    })
  }

  /**
   * Makes version `version` the newest version: a new version with its spec and scope. It also brings back a deleted dashboard.
   * - The owner can restore any version. Another account can restore a version of a shared dashboard that is shared in that version too, and never a deleted dashboard.
   */
  async restore(
    actor: Actor,
    dashboardId: string,
    input: { version: number; baseVersion?: number | undefined; note?: string | undefined },
  ): Promise<Dashboard> {
    return this.change(actor, dashboardId, input.baseVersion, async (newest, rows) => {
      const source = rows.find((row) => row.version === input.version)
      if (!source) throw new RequestError(`This dashboard has no version ${input.version}.`, HttpStatus.NotFound)
      const owner = newest.owner === actor.id
      if (
        !owner &&
        (newest.deleted === 1 || newest.scope !== DashboardScope.Shared || source.scope !== DashboardScope.Shared)
      ) {
        throw new RequestError(
          `Only the owner (${newest.owner_name || 'another account'}) can restore this version.`,
          HttpStatus.Forbidden,
        )
      }
      return this.insert(
        actor,
        dashboardId,
        newest.version + 1,
        { id: newest.owner, name: newest.owner_name },
        {
          spec: parseSpec(source),
          scope: source.scope,
          note: input.note || `Restored version ${input.version}.`,
          action: DashboardAction.Restore,
        },
        rows,
      )
    })
  }

  /**
   * A private copy of a dashboard that the reader can see, owned by the reader.
   */
  async clone(
    actor: Actor,
    dashboardId: string,
    input: { title?: string | undefined; scope?: DashboardScope | undefined },
  ): Promise<Dashboard> {
    const source = await this.get(actor.id, dashboardId)
    const { legacyName: _legacyName, ...spec } = source.spec
    return this.create(actor, {
      spec: { ...spec, title: input.title?.trim() || `${source.spec.title} (copy)`.slice(0, 200) },
      scope: input.scope ?? DashboardScope.Private,
      note: `Copied from ${source.spec.title}, version ${source.version}.`,
      action: DashboardAction.Clone,
    })
  }

  /**
   * The rail list: the pinned dashboards that `account` can still see, oldest pin first.
   */
  async pins(account: string): Promise<PinnedDashboard[]> {
    const [ids, rows] = await Promise.all([this.pinnedIds(account), this.newestRows()])
    const byId = new Map(rows.map((row) => [row.dashboard_id, row]))
    return ids.flatMap((id) => {
      const row = byId.get(id)
      return row && row.deleted !== 1 && canRead(row, account) ? [{ dashboardId: id, title: row.title }] : []
    })
  }

  /**
   * Pins or unpins a dashboard for `account` only.
   */
  async setPin(account: string, dashboardId: string, pinned: boolean): Promise<void> {
    if (pinned) await this.readable(account, dashboardId)
    await this.ai.clients.agent.insert(AiTable.DashboardPins, [
      { account, dashboard_id: dashboardId, pinned: pinned ? 1 : 0, updated_at: nextTimestamp() },
    ])
  }

  /**
   * The reader's own state of a dashboard. Empty when none is stored.
   */
  async prefs(account: string, dashboardId: string): Promise<DashboardPrefs> {
    const result = await this.reader.query(
      `SELECT * FROM ${AiTable.DashboardPrefs} FINAL WHERE account = {account:String} AND dashboard_id = {dashboardId:String}`,
      {
        params: { account, dashboardId },
        settings: QuerySettings.State,
      },
    )
    const rows = result.rows
      .map((row) => prefsRowSchema.parse(row))
      .filter((row) => row.account === account && row.dashboard_id === dashboardId)
    const newest = rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0]
    if (!newest) return {}
    const parsed = dashboardPrefsSchema.safeParse(JSON.parse(newest.prefs))
    return parsed.success ? parsed.data : {}
  }

  async savePrefs(account: string, dashboardId: string, prefs: DashboardPrefs): Promise<DashboardPrefs> {
    await this.readable(account, dashboardId)
    const value = dashboardPrefsSchema.parse(prefs)
    await this.ai.clients.agent.insert(AiTable.DashboardPrefs, [
      { account, dashboard_id: dashboardId, prefs: JSON.stringify(value), updated_at: nextTimestamp() },
    ])
    return value
  }

  /**
   * Moves each `ai.panels` group that no dashboard took over into a shared dashboard (`DashboardAction.Migrate`).
   * - The ID comes from the group name ({@link legacyDashboardId}), so a second run creates nothing new. The panel rows stay as they are.
   * - Old `/dashboards?name=` links find the dashboard by `spec.legacyName`.
   */
  async migrateLegacy(actor: Actor): Promise<Dashboard[]> {
    const [rows, panels] = await Promise.all([this.newestRows(), this.ai.listPanels()])
    const migrated = new Set(rows.flatMap((row) => parseSpec(row).legacyName ?? []))
    const created: Dashboard[] = []
    for (const group of groupPanels(panels)) {
      if (migrated.has(group.name)) continue
      const spec: DashboardSpec = {
        title: group.name,
        legacyName: group.name,
        groups: [{ id: newGroupId(), title: '', widgets: group.panels.map((panel) => widgetOfPanel(panel)) }],
      }
      created.push(
        await this.create(actor, {
          spec,
          scope: DashboardScope.Shared,
          note: `Moved the older panel group "${group.name}" into a dashboard.`,
          action: DashboardAction.Migrate,
          dashboardId: legacyDashboardId(group.name),
        }),
      )
    }
    return created
  }

  /**
   * The dashboard that took over the `ai.panels` group `name`, if one did and the reader can see it.
   */
  async findLegacy(account: string, name: string): Promise<string | null> {
    const rows = await this.newestRows()
    const row = rows.find((item) => item.deleted !== 1 && canRead(item, account) && parseSpec(item).legacyName === name)
    return row?.dashboard_id ?? null
  }
}

/**
 * The `ai.panels` rows by group name, each group oldest panel first. The server sorts panels newest first.
 */
function groupPanels(panels: readonly Panel[]): { name: string; panels: Panel[]; changedAt: string }[] {
  const groups = new Map<string, Panel[]>()
  for (const panel of panels) groups.set(panel.dashboard, [...(groups.get(panel.dashboard) ?? []), panel])
  return [...groups].map(([name, list]) => ({ name, panels: [...list].reverse(), changedAt: list[0]?.createdAt ?? '' }))
}

/**
 * The older panel groups that no dashboard took over.
 */
function legacyGroups(panels: readonly Panel[], migrated: ReadonlySet<string>): LegacyGroup[] {
  return groupPanels(panels)
    .filter((group) => !migrated.has(group.name))
    .map((group) => ({ name: group.name, panelCount: group.panels.length, changedAt: group.changedAt }))
}
