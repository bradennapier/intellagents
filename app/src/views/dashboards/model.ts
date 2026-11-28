/**
 * @packageDocumentation
 * Pure helpers of the dashboard pages: the list filter and sort, the SQL page hand-off, the gap step of a time series, and the client of the page.
 */
import {
  type DashboardSummary,
  usedParams,
  type VariableValues,
  type Widget,
  WidgetKind,
  type WidgetParams,
  widgetParams,
  type WidgetResult,
} from '../../../shared/dashboard'
import { gridStep, isMultiple } from '../../ask/tools/time-gaps'
import { parseTemporal } from '../../ask/tools/values'
import { createHttpDashboardsApi, type DashboardsApi } from './api'
import { createDemoDashboardsApi } from './demo'
import { DashboardSort, type DashboardsSearch, OwnerFilter } from './search'

/**
 * The bucket step of a time series widget in milliseconds, so the chart breaks its line at a bucket with no row (`ResultChart` `gapStepMs`).
 * - The SQL uses `{bucket_seconds:UInt32}`: that bucket, when every x value sits on its grid. The bucket depends only on the length of the range, not on the clock.
 * - Else: the grid of the x values ({@link gridStep}), or undefined when they are not on one grid. Then the line joins every point.
 */
export function widgetGapStep(
  widget: Widget,
  result: Pick<WidgetResult, 'rows'>,
  values: VariableValues | undefined,
): number | undefined {
  if (widget.kind !== WidgetKind.TimeSeries) return undefined
  const times = [...new Set(result.rows.flatMap((row) => parseTemporal(row[widget.x])?.getTime() ?? []))].sort(
    (a, b) => a - b,
  )
  if (values && usedParams(widget.sql).has('bucket_seconds' satisfies keyof WidgetParams)) {
    const bucket = Number(widgetParams(values).bucket_seconds) * 1000
    if (bucket > 0 && times.slice(1).every((time, index) => isMultiple(time - (times[index] as number), bucket)))
      return bucket
  }
  return gridStep(times) ?? undefined
}

/**
 * The dashboards that match the list filters, in the chosen order.
 */
export function filterDashboards(
  dashboards: readonly DashboardSummary[],
  search: DashboardsSearch,
  pinned: ReadonlySet<string>,
): DashboardSummary[] {
  const words = (search.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const rows = dashboards.filter((item) => {
    if (search.scope && item.scope !== search.scope) return false
    if (search.owner === OwnerFilter.Mine && !item.mine) return false
    if (search.owner === OwnerFilter.Others && item.mine) return false
    if (search.pinned && !pinned.has(item.dashboardId) && !item.pinned) return false
    const text = `${item.title} ${item.description} ${item.ownerName}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  if (search.sort === DashboardSort.Title) return rows.sort((a, b) => a.title.localeCompare(b.title))
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/**
 * A SQL string literal.
 */
const literal = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/**
 * The widget SQL with each query parameter replaced by its value as a literal, for the SQL page: `/api/sql` takes no parameters.
 * - A `DateTime64` parameter becomes `toDateTime64('…', 3, 'UTC')`, a number type becomes the number, every other type a string literal.
 */
export function inlineParams(sql: string, params: WidgetParams): string {
  const values: Record<string, string> = { ...params }
  return sql.replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^}]+)\}/g, (whole, name: string, type: string) => {
    const value = values[name]
    if (value === undefined) return whole
    if (/^DateTime64/i.test(type.trim())) return `toDateTime64(${literal(value)}, 3, 'UTC')`
    if (/^U?Int\d+$|^Float\d+$/i.test(type.trim())) return String(Number(value))
    return literal(value)
  })
}

/**
 * The `localStorage` key of the SQL page text (`views/sql/SqlPage.tsx` `SQL_KEY`).
 */
export const SQL_PAGE_KEY = 'idb-explorer-sql'

/**
 * Puts `sql` into the SQL page editor. Storage can throw (blocked site data): then the SQL page opens with its own text.
 */
export function handToSqlPage(sql: string): void {
  try {
    localStorage.setItem(SQL_PAGE_KEY, sql)
  } catch {
    /**
     * Storage is blocked: the SQL page keeps its own text.
     */
  }
}

let demo: DashboardsApi | undefined
/**
 * The client of the page: one demo client for the whole visit, so a demo change survives a move between the list and a dashboard.
 */
export function dashboardsApi(isDemo: boolean, account: string | undefined): DashboardsApi {
  if (isDemo) return (demo ??= createDemoDashboardsApi())
  return createHttpDashboardsApi(account)
}
