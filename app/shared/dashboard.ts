/**
 * @packageDocumentation
 * Dashboards (spec `combined-explorer` WS5): the spec, IDs, scope, template variables, API shapes and the Ask tool contracts.
 * - A dashboard is a list of versions in `ai.dashboard_versions` (`stack/sql/098-dashboards.sql`). Each save inserts one row with the whole spec. The newest row is the dashboard.
 * - The server and the browser share these schemas, so a spec that one side accepts the other side reads.
 *
 * <agent>
 * - Pure spec changes (add, move, remove a widget) are in `dashboard-edit.ts`. The browser editor and the Ask tools both call them.
 * - The server store, validation and routes are in `app/server/dashboards*.ts`.
 * </agent>
 */
import { toolDefinition } from '@tanstack/ai/client'
import { z } from 'zod'
import { isNumericType, toNumber } from './clickhouse-values'
import {
  BarLayout,
  ChartKind,
  chartSpecSchema,
  type ChartSpec,
  ProjectKey,
  resultColumnSchema,
  type ResultColumn,
  ToolName,
} from './contract'

/**
 * The REST root of the dashboards (`app/server/dashboards-rest.ts`).
 */
export const DASHBOARDS_PATH = '/api/ai/dashboards'

/**
 * Lower-case letters and digits: an ID needs no escape in a URL, a file name or SQL text.
 */
const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * A random ID of `length` characters from {@link ID_ALPHABET}, from `crypto.getRandomValues` (browser and Node).
 * - Rejection sampling keeps every character equally likely: a byte of 252 or more (7 × 36) is drawn again.
 */
export function randomId(length: number): string {
  let out = ''
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2))
    for (const byte of bytes) {
      if (byte >= 252) continue
      out += ID_ALPHABET[byte % 36]
      if (out.length === length) break
    }
  }
  return out
}

/**
 * `dash_` and 12 characters: about 62 random bits. The ID is global: it does not depend on the account.
 */
export const dashboardIdSchema = z
  .string()
  .regex(/^dash_[0-9a-z]{12}$/, 'A dashboard ID is "dash_" and 12 lower-case letters or digits.')
export const widgetIdSchema = z
  .string()
  .regex(/^w_[0-9a-z]{8}$/, 'A widget ID is "w_" and 8 lower-case letters or digits.')
export const groupIdSchema = z
  .string()
  .regex(/^g_[0-9a-z]{6}$/, 'A group ID is "g_" and 6 lower-case letters or digits.')
export const newDashboardId = (): string => `dash_${randomId(12)}`
export const newWidgetId = (): string => `w_${randomId(8)}`
export const newGroupId = (): string => `g_${randomId(6)}`

/**
 * Who sees and changes a dashboard.
 */
export const DashboardScope = {
  /**
   * Only the owner sees and changes it. The default for a new dashboard from the page.
   */
  Private: 'private',
  /**
   * Every account sees it and can change its widgets. Only the owner can delete it or make it private. Each change records its author.
   */
  Shared: 'shared',
} as const
export type DashboardScope = (typeof DashboardScope)[keyof typeof DashboardScope]

/**
 * What made a version. The history shows it beside the author.
 */
export const DashboardAction = {
  /**
   * The first version.
   */
  Create: 'create',
  /**
   * A change of the spec or the scope.
   */
  Update: 'update',
  /**
   * A copy of an older version became the newest version.
   */
  Restore: 'restore',
  /**
   * The dashboard left every list. The row keeps the last spec, so a restore can bring it back.
   */
  Delete: 'delete',
  /**
   * The first version of a copy of another dashboard.
   */
  Clone: 'clone',
  /**
   * The first version of a dashboard made from an older name-based panel group (`ai.panels`).
   */
  Migrate: 'migrate',
} as const
export type DashboardAction = (typeof DashboardAction)[keyof typeof DashboardAction]

/**
 * What one widget shows.
 */
export const WidgetKind = {
  /**
   * One number from a query that returns one row, with an optional unit.
   */
  Number: 'number',
  /**
   * Values over time: a line or an area chart.
   */
  TimeSeries: 'timeseries',
  /**
   * A bar chart, stacked or grouped by series.
   */
  Bar: 'bar',
  /**
   * Another chart kind of the Ask chart: scatter, heatmap, histogram or sankey.
   */
  Chart: 'chart',
  /**
   * The query rows as a table.
   */
  Table: 'table',
  /**
   * Markdown text with no query: a heading, a note or a link list.
   */
  Note: 'note',
} as const
export type WidgetKind = (typeof WidgetKind)[keyof typeof WidgetKind]

/**
 * The plain name of each widget kind, for menus and lists.
 */
export const WIDGET_KIND_LABEL: Readonly<Record<WidgetKind, string>> = {
  [WidgetKind.Number]: 'Key number',
  [WidgetKind.TimeSeries]: 'Time series',
  [WidgetKind.Bar]: 'Bar chart',
  [WidgetKind.Chart]: 'Other chart',
  [WidgetKind.Table]: 'Table',
  [WidgetKind.Note]: 'Note',
}

/**
 * The width of a widget in a 12-column grid. A narrow dashboard container gives each widget more columns (`dashboards.css`).
 */
export const WidgetWidth = {
  /**
   * 3 of 12 columns: a key number in a row of four.
   */
  Quarter: 'quarter',
  /**
   * 4 of 12 columns.
   */
  Third: 'third',
  /**
   * 6 of 12 columns.
   */
  Half: 'half',
  /**
   * 8 of 12 columns.
   */
  TwoThirds: 'two-thirds',
  /**
   * The whole row.
   */
  Full: 'full',
} as const
export type WidgetWidth = (typeof WidgetWidth)[keyof typeof WidgetWidth]

export const WIDGET_WIDTH_LABEL: Readonly<Record<WidgetWidth, string>> = {
  [WidgetWidth.Quarter]: 'Quarter',
  [WidgetWidth.Third]: 'Third',
  [WidgetWidth.Half]: 'Half',
  [WidgetWidth.TwoThirds]: 'Two thirds',
  [WidgetWidth.Full]: 'Full',
}

/**
 * The line form of a time series widget.
 */
export const SeriesStyle = {
  Line: 'line',
  Area: 'area',
} as const
export type SeriesStyle = (typeof SeriesStyle)[keyof typeof SeriesStyle]

/**
 * The template variables a dashboard can offer, besides the time range. Each filters the widgets whose SQL uses it.
 * - The SQL reads one as a String query parameter. An empty value means all.
 * - Project: {@link PROJECT_FILTER_SQL}. The bar offers `(none)` for the sessions with no project, so the SQL maps it to `''`.
 * - Model, harness and host: `({model:String} = '' OR model = {model:String})`. Their value lists never hold `(none)`.
 */
export const VariableName = {
  Project: 'project',
  Model: 'model',
  Harness: 'harness',
  Host: 'host',
} as const
export type VariableName = (typeof VariableName)[keyof typeof VariableName]
export const VARIABLE_NAMES: readonly VariableName[] = Object.values(VariableName)

export const VARIABLE_LABEL: Readonly<Record<VariableName, string>> = {
  [VariableName.Project]: 'Project',
  [VariableName.Model]: 'Model',
  [VariableName.Harness]: 'Harness',
  [VariableName.Host]: 'Host',
}

/**
 * The time range presets of the variable bar. A custom range has its own bounds (`from_ts`, `to_ts`).
 */
export const TimePreset = {
  /**
   * The last hour.
   */
  Hour: '1h',
  /**
   * The last 4 hours.
   */
  FourHours: '4h',
  /**
   * The last 24 hours.
   */
  Day: '24h',
  /**
   * The last 7 days. The default of a new dashboard.
   */
  Week: '7d',
  /**
   * The last 30 days.
   */
  Month: '30d',
  /**
   * The last 90 days.
   */
  Quarter: '90d',
  /**
   * No lower bound.
   */
  All: 'all',
} as const
export type TimePreset = (typeof TimePreset)[keyof typeof TimePreset]
export const DEFAULT_TIME: TimePreset = TimePreset.Week

export const TIME_PRESET_LABEL: Readonly<Record<TimePreset, string>> = {
  [TimePreset.Hour]: 'Past hour',
  [TimePreset.FourHours]: 'Past 4 hours',
  [TimePreset.Day]: 'Past day',
  [TimePreset.Week]: 'Past 7 days',
  [TimePreset.Month]: 'Past 30 days',
  [TimePreset.Quarter]: 'Past 90 days',
  [TimePreset.All]: 'All time',
}

const HOUR_MS = 3_600_000
const PRESET_MS: Readonly<Record<TimePreset, number | null>> = {
  [TimePreset.Hour]: HOUR_MS,
  [TimePreset.FourHours]: 4 * HOUR_MS,
  [TimePreset.Day]: 24 * HOUR_MS,
  [TimePreset.Week]: 7 * 24 * HOUR_MS,
  [TimePreset.Month]: 30 * 24 * HOUR_MS,
  [TimePreset.Quarter]: 90 * 24 * HOUR_MS,
  [TimePreset.All]: null,
}

/**
 * The values of the variable bar. The URL holds them (`tpl_var_<name>`, `time`, `from_ts`, `to_ts`), so a link reproduces the view.
 */
export interface VariableValues {
  /**
   * A preset. Ignored when `fromTs` and `toTs` are both set.
   */
  time?: TimePreset | undefined
  /**
   * A custom range start, in epoch milliseconds.
   */
  fromTs?: number | undefined
  /**
   * A custom range end, in epoch milliseconds.
   */
  toTs?: number | undefined
  project?: string | undefined
  model?: string | undefined
  harness?: string | undefined
  host?: string | undefined
}

/**
 * The wire form of {@link VariableValues}: the body of a widget result request.
 */
export const variableValuesSchema = z.object({
  time: z.enum(TimePreset).optional(),
  fromTs: z.number().int().nonnegative().optional(),
  toTs: z.number().int().nonnegative().optional(),
  project: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  harness: z.string().max(200).optional(),
  host: z.string().max(200).optional(),
})

/**
 * The query parameters that every widget query receives. A widget SQL uses the ones it needs.
 * - `from` and `to` are `DateTime64(3)` text in UTC. `bucket_seconds` is a time bucket that gives about 120 points or fewer.
 * - A variable with no value is `''`, which means all.
 */
export interface WidgetParams {
  from: string
  to: string
  bucket_seconds: string
  project: string
  model: string
  harness: string
  host: string
}

/**
 * The bucket sizes in seconds, small to large: one minute up to one week.
 */
const BUCKETS = [60, 300, 600, 900, 1800, 3600, 10_800, 21_600, 43_200, 86_400] as const
/**
 * The largest bucket: one week.
 */
const WEEK_SECONDS = 604_800
const MAX_POINTS = 120

/**
 * `2026-11-19 10:00:00.000` in UTC: the text form of a ClickHouse `DateTime64(3)` parameter.
 */
export const clickhouseTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '')

/**
 * The smallest bucket that keeps `spanMs` at {@link MAX_POINTS} points or fewer.
 */
export function bucketSeconds(spanMs: number): number {
  for (const seconds of BUCKETS) if (spanMs / (seconds * 1000) <= MAX_POINTS) return seconds
  return WEEK_SECONDS
}

/**
 * The time bounds of `values`, in epoch milliseconds. "All time" starts at 0.
 */
export function timeBounds(values: VariableValues, now: number = Date.now()): { from: number; to: number } {
  if (values.fromTs !== undefined && values.toTs !== undefined && values.fromTs < values.toTs)
    return { from: values.fromTs, to: values.toTs }
  const span = PRESET_MS[values.time ?? DEFAULT_TIME]
  return { from: span === null ? 0 : now - span, to: now }
}

/**
 * The widget query parameters of `values` at time `now`.
 */
export function widgetParams(values: VariableValues, now: number = Date.now()): WidgetParams {
  const { from, to } = timeBounds(values, now)
  const span = values.time === TimePreset.All && values.fromTs === undefined ? 365 * 24 * HOUR_MS : to - from
  return {
    from: clickhouseTime(from),
    to: clickhouseTime(to),
    bucket_seconds: String(bucketSeconds(span)),
    project: values.project ?? '',
    model: values.model ?? '',
    harness: values.harness ?? '',
    host: values.host ?? '',
  }
}

/**
 * The names of the query parameters that `sql` uses: `{name:Type}`.
 */
export function usedParams(sql: string): Set<string> {
  return new Set([...sql.matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map((match) => match[1] as string))
}

/**
 * The time range of `values` as words: "Past 7 days", or the two dates of a custom range.
 */
export function describeTime(values: VariableValues): string {
  if (values.fromTs !== undefined && values.toTs !== undefined) {
    const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    return `${format.format(values.fromTs)} to ${format.format(values.toTs)}`
  }
  return TIME_PRESET_LABEL[values.time ?? DEFAULT_TIME]
}

/**
 * The common fields of every widget.
 */
const widgetCommon = {
  title: z.string().trim().min(1).max(200),
  /**
   * One or two sentences under the title: what the widget shows and how to read it.
   */
  description: z.string().trim().max(1000).optional(),
  width: z.enum(WidgetWidth).optional(),
}
const sqlField = z.string().trim().min(1).max(16_384)
const columnField = z.string().trim().min(1).max(200)
const unitField = z.string().trim().min(1).max(20).optional()

/**
 * The members of the widget union, with the extra fields of one use (a stored ID, or the group name of an Ask input).
 */
function widgetMembers<Extra extends z.ZodRawShape>(extra: Extra) {
  return [
    z.object({
      ...extra,
      ...widgetCommon,
      kind: z.literal(WidgetKind.Number),
      sql: sqlField,
      column: columnField,
      unit: unitField,
    }),
    z.object({
      ...extra,
      ...widgetCommon,
      kind: z.literal(WidgetKind.TimeSeries),
      sql: sqlField,
      x: columnField,
      y: columnField,
      series: columnField.optional(),
      style: z.enum(SeriesStyle).optional(),
      unit: unitField,
    }),
    z.object({
      ...extra,
      ...widgetCommon,
      kind: z.literal(WidgetKind.Bar),
      sql: sqlField,
      x: columnField,
      y: columnField,
      series: columnField.optional(),
      layout: z.enum(BarLayout).optional(),
      unit: unitField,
    }),
    z.object({ ...extra, ...widgetCommon, kind: z.literal(WidgetKind.Chart), sql: sqlField, chart: chartSpecSchema }),
    z.object({ ...extra, ...widgetCommon, kind: z.literal(WidgetKind.Table), sql: sqlField }),
    z.object({
      ...extra,
      ...widgetCommon,
      kind: z.literal(WidgetKind.Note),
      markdown: z.string().trim().min(1).max(20_000),
    }),
  ] as const
}

/**
 * A widget as a dashboard stores it.
 */
export const widgetSchema = z.discriminatedUnion('kind', widgetMembers({ id: widgetIdSchema }))
export type Widget = z.infer<typeof widgetSchema>
/**
 * A widget as Ask writes it: no ID (the server gives one), and an optional group title.
 */
export const widgetInputSchema = z.discriminatedUnion(
  'kind',
  widgetMembers({ group: z.string().trim().max(120).optional() }),
)
export type WidgetInput = z.infer<typeof widgetInputSchema>
/**
 * A widget that runs a query.
 */
export type QueryWidget = Exclude<Widget, { kind: typeof WidgetKind.Note }>

/**
 * A collapsible group of widgets. A dashboard with one group that has no title shows no group header.
 */
export const groupSchema = z.object({
  id: groupIdSchema,
  title: z.string().trim().max(120),
  /**
   * The group starts closed for a reader who has not opened it yet. A reader's own open state is in `prefs`.
   */
  collapsed: z.boolean().optional(),
  widgets: z.array(widgetSchema).max(60),
})
export type DashboardGroup = z.infer<typeof groupSchema>

const variableValueField = z.string().max(200).optional()
/**
 * The values the variable bar starts with when the URL and the reader's saved values have none.
 */
export const variableDefaultsSchema = z.object({
  time: z.enum(TimePreset).optional(),
  project: variableValueField,
  model: variableValueField,
  harness: variableValueField,
  host: variableValueField,
})
export type VariableDefaults = z.infer<typeof variableDefaultsSchema>

/**
 * The most widgets of one dashboard.
 */
export const MAX_WIDGETS = 60

/**
 * One dashboard spec: what a save writes into a version row.
 */
export const dashboardSpecSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    /**
     * The variables the bar offers, besides the time range.
     */
    variables: z.array(z.enum(VariableName)).max(VARIABLE_NAMES.length).optional(),
    defaults: variableDefaultsSchema.optional(),
    groups: z.array(groupSchema).min(1).max(20),
    /**
     * The name of the `ai.panels` group this dashboard came from (`DashboardAction.Migrate`). Old `/dashboards?name=` links find it.
     */
    legacyName: z.string().max(200).optional(),
  })
  .superRefine((spec, ctx) => {
    const groupIds = new Set<string>()
    const widgetIds = new Set<string>()
    let widgets = 0
    for (const group of spec.groups) {
      if (groupIds.has(group.id))
        ctx.addIssue({ code: 'custom', path: ['groups'], message: `Two groups have the ID ${group.id}.` })
      groupIds.add(group.id)
      for (const widget of group.widgets) {
        widgets += 1
        if (widgetIds.has(widget.id))
          ctx.addIssue({ code: 'custom', path: ['groups'], message: `Two widgets have the ID ${widget.id}.` })
        widgetIds.add(widget.id)
      }
    }
    if (widgets > MAX_WIDGETS)
      ctx.addIssue({ code: 'custom', path: ['groups'], message: `A dashboard has at most ${MAX_WIDGETS} widgets.` })
    if (spec.variables && new Set(spec.variables).size !== spec.variables.length)
      ctx.addIssue({ code: 'custom', path: ['variables'], message: 'Each variable can show once.' })
  })
export type DashboardSpec = z.infer<typeof dashboardSpecSchema>

/**
 * Every widget of a spec, in display order.
 */
export const widgetsOf = (spec: DashboardSpec): Widget[] => spec.groups.flatMap((group) => group.widgets)

/**
 * The widget with `id`, or undefined.
 */
export const findWidget = (spec: DashboardSpec, id: string): Widget | undefined =>
  widgetsOf(spec).find((widget) => widget.id === id)

/**
 * One version of a dashboard with its record fields: the API shape of a dashboard.
 */
export const dashboardSchema = z.object({
  dashboardId: dashboardIdSchema,
  version: z.number().int().min(1),
  scope: z.enum(DashboardScope),
  /**
   * The account that owns the dashboard. Only the owner can delete it or change its scope.
   */
  owner: z.string(),
  ownerName: z.string(),
  /**
   * The account that wrote this version.
   */
  author: z.string(),
  authorName: z.string(),
  action: z.enum(DashboardAction),
  note: z.string(),
  /**
   * The time of the first version.
   */
  createdAt: z.string(),
  /**
   * The time of this version.
   */
  updatedAt: z.string(),
  deleted: z.boolean(),
  spec: dashboardSpecSchema,
  /**
   * True when the reader owns the dashboard.
   */
  mine: z.boolean(),
  /**
   * True when the reader may change the spec: the owner, or any account for a shared dashboard.
   */
  canEdit: z.boolean(),
})
export type Dashboard = z.infer<typeof dashboardSchema>

/**
 * One entry of the dashboard list.
 */
export const dashboardSummarySchema = z.object({
  dashboardId: dashboardIdSchema,
  version: z.number().int().min(1),
  scope: z.enum(DashboardScope),
  owner: z.string(),
  ownerName: z.string(),
  authorName: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  title: z.string(),
  description: z.string(),
  widgetCount: z.number().int().nonnegative(),
  /**
   * Widget count per kind.
   */
  kinds: z.partialRecord(z.enum(WidgetKind), z.number().int().positive()),
  mine: z.boolean(),
  pinned: z.boolean(),
  legacyName: z.string().optional(),
})
export type DashboardSummary = z.infer<typeof dashboardSummarySchema>

/**
 * An `ai.panels` group that no dashboard has taken over yet.
 */
export const legacyGroupSchema = z.object({
  name: z.string(),
  panelCount: z.number().int().positive(),
  changedAt: z.string(),
})
export type LegacyGroup = z.infer<typeof legacyGroupSchema>

/**
 * A deleted dashboard of the reader: the "Recently deleted" list.
 */
export const deletedDashboardSchema = dashboardSummarySchema.extend({
  /**
   * The version before the delete. A restore of it brings the dashboard back with the base `version` (the delete version).
   */
  restoreVersion: z.number().int().min(1),
})
export type DeletedDashboard = z.infer<typeof deletedDashboardSchema>

/**
 * `GET /api/ai/dashboards`.
 */
export const dashboardListSchema = z.object({
  dashboards: z.array(dashboardSummarySchema),
  legacyGroups: z.array(legacyGroupSchema),
  /**
   * The reader's own deleted dashboards, newest delete first. Another account never sees them here.
   */
  deleted: z.array(deletedDashboardSchema).default([]),
})
export type DashboardList = z.infer<typeof dashboardListSchema>

/**
 * One row of the version history.
 */
export const dashboardVersionSchema = z.object({
  version: z.number().int().min(1),
  action: z.enum(DashboardAction),
  note: z.string(),
  author: z.string(),
  authorName: z.string(),
  createdAt: z.string(),
  title: z.string(),
  scope: z.enum(DashboardScope),
  widgetCount: z.number().int().nonnegative(),
  deleted: z.boolean(),
})
export type DashboardVersion = z.infer<typeof dashboardVersionSchema>

/**
 * A pinned dashboard for the rail.
 */
export const pinnedDashboardSchema = z.object({ dashboardId: dashboardIdSchema, title: z.string() })
export type PinnedDashboard = z.infer<typeof pinnedDashboardSchema>

/**
 * The reader's own state of one dashboard. It never changes what another account sees.
 */
export const dashboardPrefsSchema = z.object({
  /**
   * The last variable values, used when the URL has none.
   */
  variables: variableDefaultsSchema.optional(),
  /**
   * Groups the reader closed or opened, by group ID: true is closed.
   */
  collapsed: z.record(z.string(), z.boolean()).optional(),
})
export type DashboardPrefs = z.infer<typeof dashboardPrefsSchema>

/**
 * The result of one widget query.
 */
export const widgetResultSchema = z.object({
  columns: z.array(resultColumnSchema),
  rows: z.array(z.record(z.string(), z.unknown())),
  /**
   * The server stops a result at 10,000 rows.
   */
  truncated: z.boolean(),
  elapsedMs: z.number().nonnegative(),
})
export type WidgetResult = z.infer<typeof widgetResultSchema>

/**
 * The browser body of a save: `POST /api/ai/dashboards` and `PUT /api/ai/dashboards/:id`.
 */
export const dashboardSaveSchema = z.object({
  spec: dashboardSpecSchema,
  scope: z.enum(DashboardScope),
  note: z.string().trim().max(300).optional(),
  /**
   * The version the change starts from. A newer version on the server refuses the save (409). Absent for a create.
   */
  baseVersion: z.number().int().min(1).optional(),
})
export type DashboardSave = z.infer<typeof dashboardSaveSchema>

/**
 * The app link of one dashboard.
 */
export const dashboardHref = (dashboardId: string): string => `/dashboards/${dashboardId}`

/**
 * One finite number from a numeric column of a one-row result, including quoted 64-bit values. Else undefined.
 */
export function readMetric(
  column: string,
  result: { columns: readonly ResultColumn[]; rows: readonly Record<string, unknown>[] },
): number | undefined {
  const match = result.columns.find((item) => item.name === column)
  if (result.rows.length !== 1 || !match || !isNumericType(match.type)) return undefined
  return toNumber(result.rows[0]?.[match.name]) ?? undefined
}

/**
 * The Ask chart spec that draws a chart widget. Null for a key number, a table or a note.
 */
export function chartOf(widget: Widget): ChartSpec | null {
  switch (widget.kind) {
    case WidgetKind.TimeSeries:
      return {
        kind: widget.style === SeriesStyle.Area ? ChartKind.Area : ChartKind.Line,
        x: widget.x,
        y: widget.y,
        ...(widget.series ? { series: widget.series } : {}),
      }
    case WidgetKind.Bar:
      return {
        kind: ChartKind.Bar,
        x: widget.x,
        y: widget.y,
        ...(widget.series ? { series: widget.series } : {}),
        ...(widget.layout ? { barLayout: widget.layout } : {}),
      }
    case WidgetKind.Chart:
      return widget.chart
    default:
      return null
  }
}

/**
 * The width a widget takes when it sets none: a key number is a quarter, a table and the other charts are full, a chart is half.
 */
export function widthOf(widget: Widget): WidgetWidth {
  if (widget.width) return widget.width
  if (widget.kind === WidgetKind.Number) return WidgetWidth.Quarter
  if (widget.kind === WidgetKind.Table || widget.kind === WidgetKind.Note) return WidgetWidth.Full
  if (
    widget.kind === WidgetKind.Chart &&
    (widget.chart.kind === ChartKind.Heatmap || widget.chart.kind === ChartKind.Sankey)
  )
    return WidgetWidth.Full
  return WidgetWidth.Half
}

/**
 * The columns a widget reads from its result. A missing one makes the widget show its data instead.
 */
export function widgetColumns(widget: Widget): string[] {
  const chart = chartOf(widget)
  if (chart) return [chart.x, chart.y, ...(chart.series ? [chart.series] : [])]
  if (widget.kind === WidgetKind.Number) return [widget.column]
  return []
}

/**
 * The project filter of a widget SQL. The variable bar offers {@link ProjectKey.NonePath} for the sessions with no project, and the column stores those as `''`.
 */
export const PROJECT_FILTER_SQL = `({project:String} = '' OR project = if({project:String} = '${ProjectKey.NonePath}', '', {project:String}))`

/**
 * True when `sql` reads the project variable but cannot match the {@link ProjectKey.NonePath} choice of the variable bar: that choice would show 0 or no rows.
 * <agent>The save check (`server/dashboards.ts` `checkWidgets`) refuses such a widget, and the variable bar hides the choice while an older widget has this form.</agent>
 */
export const missesNoProject = (sql: string): boolean =>
  usedParams(sql).has(VariableName.Project) && !sql.includes(`'${ProjectKey.NonePath}'`)

/**
 * The zero fill of a count or a sum over time buckets: an empty bucket shows 0, not a line from the last bucket to the next one. With a series column, write `ORDER BY series, time WITH FILL …`, so each series fills on its own.
 */
export const TIME_FILL_SQL = 'ORDER BY time WITH FILL STEP toIntervalSecond({bucket_seconds:UInt32})'

/**
 * The SQL rules that Ask, the editor hint and the prompt share.
 */
export const WIDGET_SQL_HELP = `Use {from:DateTime64(3)} and {to:DateTime64(3)} for the time range, and toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32})) AS time for time buckets. For a count or a sum over time, end with ${TIME_FILL_SQL}, so an empty bucket shows 0. Do not fill an average, a ratio or a percentile. For the project use ${PROJECT_FILTER_SQL}. For model, harness and host use ({model:String} = '' OR model = {model:String}).`

/**
 * Fields of an Ask dashboard write that set the dashboard, not a widget.
 */
const dashboardFields = {
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  variables: z.array(z.enum(VariableName)).max(VARIABLE_NAMES.length).optional(),
  default_time: z.enum(TimePreset).optional(),
}

/**
 * One change of an Ask `update_dashboard` call. Groups are named by title: a new title makes a new group.
 */
export const AskChange = {
  AddWidget: 'add_widget',
  ReplaceWidget: 'replace_widget',
  RemoveWidget: 'remove_widget',
  MoveWidget: 'move_widget',
  RenameGroup: 'rename_group',
} as const
export type AskChange = (typeof AskChange)[keyof typeof AskChange]

export const askChangeSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal(AskChange.AddWidget),
    widget: widgetInputSchema,
    /**
     * 0-based place in its group. Absent: the end.
     */
    position: z.number().int().min(0).optional(),
  }),
  z.object({ op: z.literal(AskChange.ReplaceWidget), widget_id: widgetIdSchema, widget: widgetInputSchema }),
  z.object({ op: z.literal(AskChange.RemoveWidget), widget_id: widgetIdSchema }),
  z.object({
    op: z.literal(AskChange.MoveWidget),
    widget_id: widgetIdSchema,
    group: z.string().trim().max(120).optional(),
    position: z.number().int().min(0).optional(),
  }),
  z.object({
    op: z.literal(AskChange.RenameGroup),
    group: z.string().trim().max(120),
    new_title: z.string().trim().max(120),
  }),
])
export type AskChangeInput = z.infer<typeof askChangeSchema>

/**
 * The input of `update_dashboard` and of the update form of `change_shared_dashboard`.
 */
export const updateDashboardInputSchema = z.object({
  dashboard_id: dashboardIdSchema,
  /**
   * The version that `read_dashboard` returned. A newer version on the server refuses the change.
   */
  base_version: z.number().int().min(1),
  /**
   * A short note for the history: what changed and why.
   */
  note: z.string().trim().min(1).max(300),
  changes: z.array(askChangeSchema).max(40).optional(),
  scope: z.enum(DashboardScope).optional(),
  ...dashboardFields,
})
export type UpdateDashboardInput = z.infer<typeof updateDashboardInputSchema>

/**
 * The output of every dashboard write tool.
 */
export const dashboardWriteOutputSchema = z.object({
  dashboardId: dashboardIdSchema,
  title: z.string(),
  version: z.number().int().min(1),
  scope: z.enum(DashboardScope),
  ownerName: z.string(),
  widgetCount: z.number().int().nonnegative(),
  href: z.string(),
  message: z.string(),
})
export type DashboardWriteOutput = z.infer<typeof dashboardWriteOutputSchema>

export const listDashboardsDefinition = toolDefinition({
  name: ToolName.ListDashboards,
  description:
    'List the dashboards this account can see: ID, title, scope, owner, version and widget count. Also lists older panel groups. Call it before you create a dashboard, so you change an existing one when it fits. With include_deleted, also list the deleted dashboards that this account owns, each with deleted true and its restore_version.',
  inputSchema: z.object({
    query: z.string().trim().max(200).optional(),
    /**
     * Also list this account's deleted dashboards. Another account's deleted dashboards never show.
     */
    include_deleted: z.boolean().optional(),
  }),
})

export const readDashboardDefinition = toolDefinition({
  name: ToolName.ReadDashboard,
  description:
    'Read one dashboard: its version, scope, owner, variables, groups and every widget with its ID and SQL. With version, read that older version. Read a dashboard before you change it.',
  inputSchema: z.object({ dashboard_id: dashboardIdSchema, version: z.number().int().min(1).optional() }),
})

export const createDashboardDefinition = toolDefinition({
  name: ToolName.CreateDashboard,
  description: `Create one dashboard. Each widget runs its read-only SQL when a person opens it. The server runs every query first: one failed query saves nothing. Scope private: only this account sees it. Scope shared: every account sees it. ${WIDGET_SQL_HELP}`,
  inputSchema: z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    scope: z.enum(DashboardScope),
    variables: z.array(z.enum(VariableName)).max(VARIABLE_NAMES.length).optional(),
    default_time: z.enum(TimePreset).optional(),
    widgets: z.array(widgetInputSchema).min(1).max(MAX_WIDGETS),
    note: z.string().trim().max(300).optional(),
  }),
  outputSchema: dashboardWriteOutputSchema,
  needsApproval: true,
})

export const updateDashboardDefinition = toolDefinition({
  name: ToolName.UpdateDashboard,
  description: `Change a dashboard that this account owns, or a private one: add, replace, remove or move widgets, rename a group, or change the title, variables, default time or scope. The server runs every query of the result first: one failed query changes nothing. For a shared dashboard of another account, use change_shared_dashboard. ${WIDGET_SQL_HELP}`,
  inputSchema: updateDashboardInputSchema,
  outputSchema: dashboardWriteOutputSchema,
  needsApproval: true,
})

export const deleteDashboardDefinition = toolDefinition({
  name: ToolName.DeleteDashboard,
  description:
    'Delete a dashboard that this account owns. Give its exact title. The history keeps it, so restore_dashboard can bring it back.',
  inputSchema: z.object({
    dashboard_id: dashboardIdSchema,
    title: z.string().trim().min(1),
    note: z.string().trim().max(300).optional(),
  }),
  outputSchema: dashboardWriteOutputSchema,
  needsApproval: true,
})

export const restoreDashboardDefinition = toolDefinition({
  name: ToolName.RestoreDashboard,
  description:
    'Make an older version of a dashboard that this account owns the newest version. The restore is a new version, so it can be undone. It also brings back a deleted dashboard: give version = its restore_version and base_version = its version from list_dashboards with include_deleted.',
  inputSchema: z.object({
    dashboard_id: dashboardIdSchema,
    version: z.number().int().min(1),
    base_version: z.number().int().min(1),
    note: z.string().trim().max(300).optional(),
  }),
  outputSchema: dashboardWriteOutputSchema,
  needsApproval: true,
})

/**
 * Changes a shared dashboard that another account owns. It always asks the user first, because the change shows to every account and to the owner.
 * - With `restore_version`: a restore. Else: the same changes as `update_dashboard`, except scope.
 */
export const changeSharedDashboardDefinition = toolDefinition({
  name: ToolName.ChangeSharedDashboard,
  description: `Change a shared dashboard that another account owns. The user approves each call, because every account sees the change. Give restore_version to restore an older version, or changes as in update_dashboard. You cannot delete it or change its scope. ${WIDGET_SQL_HELP}`,
  inputSchema: updateDashboardInputSchema
    .omit({ scope: true })
    .extend({ restore_version: z.number().int().min(1).optional() }),
  outputSchema: dashboardWriteOutputSchema,
  needsApproval: true,
})

/**
 * The dashboard tools that write. A pending approval of one of them must finish with the same account (`app/server/chat.ts`).
 */
export const DASHBOARD_WRITE_TOOLS: ReadonlySet<string> = new Set([
  ToolName.CreateDashboard,
  ToolName.UpdateDashboard,
  ToolName.DeleteDashboard,
  ToolName.RestoreDashboard,
  ToolName.ChangeSharedDashboard,
])
