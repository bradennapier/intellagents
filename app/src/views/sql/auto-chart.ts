import { ColumnKind, columnKind, isNumericKind } from '../../data/format'
import { ChartForm, type ChartHint } from '../../shell/chart/chart-model'
import type { TableResult } from '../../shell/table/ResultTable'

/** Results with more rows draw no automatic chart. */
export const AUTO_CHART_MAX_ROWS = 2000
/** A second text column becomes the series only up to this many values. */
export const AUTO_SERIES_MAX = 40

/**
 * The chart hint of an ad-hoc SQL result (the old `pageSql` rule, `explorer/public/pages.js:749-756`), or null for no chart.
 * - x: the first column that is not a number or an array. Series: the second such column, when it has at most {@link AUTO_SERIES_MAX} values.
 * - y: every number column. "Chart shows" picks one of them.
 * - A chart needs an x column, a y column, and 2 to {@link AUTO_CHART_MAX_ROWS} rows.
 * - A date or time x with no series draws a line, else columns.
 */
export function autoChartHint(result: TableResult): ChartHint | null {
  const columns = result.columns.map((column) => ({ name: column.name, kind: columnKind(column) }))
  const [x, second] = columns.filter((column) => !isNumericKind(column.kind) && column.kind !== ColumnKind.Array)
  const y = columns.filter((column) => isNumericKind(column.kind)).map((column) => column.name)
  if (!x || y.length === 0 || result.rows.length < 2 || result.rows.length > AUTO_CHART_MAX_ROWS) return null
  const series =
    second && new Set(result.rows.map((row) => row[second.name])).size <= AUTO_SERIES_MAX ? second.name : null
  const timeX = x.kind === ColumnKind.Date || x.kind === ColumnKind.Time
  return { kind: timeX && !series ? ChartForm.Line : ChartForm.Bar, x: [x.name], y, series }
}
