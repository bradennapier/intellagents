import { ColumnKind, columnKind, formatTime, projectName, toNumber } from '../../data/format'
import { label } from '../../data/labels'
import { Dimension } from '../../data/metrics'
import type { TokenPart } from '../../data/token-parts'
import { NEUTRAL, SERIES } from '../../gallery/palette'
import type { TableResult } from '../table/ResultTable'

/** The chart forms of the old `chartCard` (`@chart` hints of the saved queries). */
export const ChartForm = {
  /** Columns: a category or time x axis. */
  Bar: 'bar',
  /** Horizontal bars, ranked: the 20 largest. */
  HBar: 'hbar',
  Line: 'line',
  /** Stacked areas. */
  Area: 'area',
} as const
export type ChartForm = (typeof ChartForm)[keyof typeof ChartForm]

/** A saved query's `@chart` hint, or one a view builds. */
export interface ChartHint {
  kind: ChartForm
  x: readonly string[]
  y: readonly string[]
  /** Pivots the rows into one stacked series per value of this column: the 7 largest, then "Other". */
  series?: string | null
}

export interface ChartModelOptions {
  /** Names the `key` column in labels. */
  group?: string | null
  /** The y column to draw first. Default: the first of `hint.y` that the result has. */
  metric?: string | null
  /** Sorts the x labels as text, for days and weeks. */
  sortX?: boolean
  /** Stacks these columns as one bar per row, in their fixed colors: the token parts. */
  parts?: readonly TokenPart[] | null
  /** Keeps the row order of the result for ranked bars (the caller sorted it). */
  keepOrder?: boolean
  /** A CSS custom property for a one-series chart, for example `--tok-cread`. */
  color?: string | null
}

export interface ChartDatum {
  key: string
  x: string
  series: string
  value: number
}

export interface ChartModel {
  kind: ChartForm
  /** x labels in axis order. */
  labels: string[]
  /** Series in stack order, with their paints. */
  series: { name: string; color: string }[]
  data: ChartDatum[]
  /** The kind of the drawn y column, for tick and tooltip formats. */
  valueKind: ColumnKind
  /** {@link valueUnit} of the drawn y column. */
  unit: string | null
  /** The y column drawn now. */
  metric: string
  /** The y columns that "Chart shows" can pick. */
  metrics: string[]
  /** The result rows behind each x label, for `onPick`. */
  rowsOf: Map<string, Readonly<Record<string, unknown>>[]>
  /** True when the series are the token parts. */
  parts: boolean
}

/** Ranked bars keep this many rows. */
export const RANKED_ROWS = 20
/** Categorical slots before "Other" (dataviz: a 9th series is never a new hue). */
const SLOTS = SERIES.length
export const OTHER = 'Other'

type Row = Readonly<Record<string, unknown>>

const value = (row: Row, column: string) => toNumber(row[column]) ?? 0

/**
 * A label shortened for an axis tick. Only ticks use it.
 * - Data keys, `labels`, `rowsOf` and `onPick` keep the full value: two long values with the same prefix must stay two categories, and a click must pass the real value to `useExplain`.
 */
export function shortLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * The unit word of a value axis and a readout, in lower case: "tokens", "requests". Null when the formatted value already carries its unit ("12%", "$4.20", "3 min").
 * - A plain count takes the column label as its unit: `tool_calls` gives "tool calls".
 */
export function valueUnit(kind: ColumnKind, metric: string, group: string | null = null): string | null {
  if (kind === ColumnKind.Tokens) return 'tokens'
  if (kind === ColumnKind.Number) return label(metric, group).toLowerCase()
  return null
}

const DAY_MS = 86_400_000
/** Day steps between time ticks: 1 day, then whole weeks, so a tick always falls on the same weekday. */
const DAY_STEPS = [1, 7, 14, 28, 56, 91, 182, 364] as const
const shortDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const shortMonth = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const longDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const dayMs = (text: string) => Date.parse(`${text}T00:00:00Z`)
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text)

/** Time ticks of a day or week axis. */
export interface TimeTicks {
  /** Axis labels that get a tick, at a regular step. */
  values: string[]
  /** Short tick text: "Oct 20", or "Oct 2025" on an axis longer than about a year. */
  format: (text: string) => string
}

/**
 * Regular ticks for an axis of `YYYY-MM-DD` labels (days, or the Mondays of weeks). Null when a label is not a date.
 * - The step is the smallest of {@link DAY_STEPS} that keeps `maxTicks` or fewer, counted from the first label.
 * - Calendar days format in UTC, as `formatDate` in `data/format.ts` does.
 */
export function timeTicks(labels: readonly string[], maxTicks: number): TimeTicks | null {
  const first = labels[0]
  const last = labels.at(-1)
  if (first === undefined || last === undefined || !labels.every(isDay)) return null
  const start = dayMs(first)
  const span = (dayMs(last) - start) / DAY_MS
  const step = DAY_STEPS.find((days) => span / days + 1 <= Math.max(2, maxTicks)) ?? 364
  const values = labels.filter((text) => Math.round((dayMs(text) - start) / DAY_MS) % step === 0)
  const formatter = span > 330 ? shortMonth : shortDay
  return { values, format: (text) => formatter.format(dayMs(text)) }
}

/** A `YYYY-MM-DD` label as "Oct 20, 2026" for a readout title. Other labels pass through. */
export const readoutLabel = (text: string): string => (isDay(text) ? longDay.format(dayMs(text)) : text)

/**
 * The pivot behind a chart (the old `chartCard`, `explorer/public/chart.js`), as plain data. Null when the result cannot draw: no rows, or a missing x or y column.
 * - `parts`: each row is one stacked bar of the given columns.
 * - `hint.series`: one series per value of that column, ranked by the metric; past 8 the tail folds into "Other".
 * - Else one series of the metric.
 * - Ranked bars (`hbar`) keep the 20 largest x labels unless `keepOrder` or `sortX`.
 */
/**
 * The axis text of an empty key: {@link projectName} for a project column or the key of a project group, else "None".
 * <agent>Keep equal to `emptyCell` in `shell/table/ResultTable.tsx`, and keep `explainValue` in `views/compare/compare-model.ts` able to map both texts back to `''`.</agent>
 */
export const emptyKeyLabel = (name: string, group: string | null): string =>
  name === Dimension.Project || (name === 'key' && group === Dimension.Project) ? projectName('') : 'None'

export function buildChartModel(
  result: TableResult,
  hint: ChartHint,
  options: ChartModelOptions = {},
): ChartModel | null {
  const { group = null, sortX = false, parts = null, keepOrder = false, color = null } = options
  const names = new Set(result.columns.map((column) => column.name))
  const metrics = parts?.[0] ? [parts[0].key] : hint.y.filter((name) => names.has(name))
  const first = metrics[0]
  if (first === undefined || result.rows.length === 0 || !hint.x.every((name) => names.has(name))) return null
  const metric = options.metric && metrics.includes(options.metric) ? options.metric : first
  const kindOf = (name: string) =>
    columnKind(result.columns.find((column) => column.name === name) ?? { name, type: '' })
  const xKinds = hint.x.map(kindOf)
  const xLabel = (row: Row) =>
    hint.x
      .map((name, index) => {
        const raw = row[name]
        if (raw === '' || raw === null || raw === undefined) return emptyKeyLabel(name, group)
        if (xKinds[index] === ColumnKind.Time) return formatTime(String(raw))
        return String(raw)
      })
      .join(' / ')
  const partSum = (row: Row) => (parts ?? []).reduce((total, part) => total + value(row, part.key), 0)
  const bySortX = (rows: readonly Row[]) =>
    sortX
      ? rows.slice().sort((a, b) => String(a[hint.x[0] ?? '']).localeCompare(String(b[hint.x[0] ?? ''])))
      : rows.slice()

  let rows: Row[] = result.rows.slice()
  if (hint.kind === ChartForm.HBar && !hint.series && !keepOrder)
    rows = rows
      .sort((a, b) => (parts ? partSum(b) - partSum(a) : value(b, metric) - value(a, metric)))
      .slice(0, RANKED_ROWS)

  const rowsOf = new Map<string, Row[]>()
  for (const row of rows) {
    const key = xLabel(row)
    rowsOf.set(key, [...(rowsOf.get(key) ?? []), row])
  }

  const base = {
    kind: hint.kind,
    valueKind: kindOf(metric),
    unit: valueUnit(kindOf(metric), metric, group),
    metric,
    metrics,
    rowsOf,
  }

  if (parts) {
    const sorted = bySortX(rows)
    return {
      ...base,
      labels: sorted.map(xLabel),
      series: parts.map((part) => ({ name: part.text, color: `var(${part.color})` })),
      data: sorted.flatMap((row, index) =>
        parts.map((part) => ({
          key: `${index}:${part.key}`,
          x: xLabel(row),
          series: part.text,
          value: value(row, part.key),
        })),
      ),
      parts: true,
    }
  }

  const seriesColumn = hint.series && names.has(hint.series) ? hint.series : null
  if (seriesColumn) {
    const totals = new Map<unknown, number>()
    for (const row of rows) totals.set(row[seriesColumn], (totals.get(row[seriesColumn]) ?? 0) + value(row, metric))
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key)
    const keep = new Set(ranked.slice(0, ranked.length > SLOTS ? SLOTS - 1 : SLOTS))
    const seriesName = (raw: unknown) =>
      keep.has(raw) ? (raw === '' || raw === null || raw === undefined ? 'None' : String(raw)) : OTHER
    let labels = [...new Set(rows.map(xLabel))]
    if (sortX || xKinds.every((kind) => kind === ColumnKind.Date)) labels.sort()
    const matrix = new Map<string, Map<string, number>>()
    for (const row of rows) {
      const name = seriesName(row[seriesColumn])
      const cells = matrix.get(name) ?? new Map<string, number>()
      cells.set(xLabel(row), (cells.get(xLabel(row)) ?? 0) + value(row, metric))
      matrix.set(name, cells)
    }
    const order = [...ranked.filter((key) => keep.has(key)).map(seriesName), ...(matrix.has(OTHER) ? [OTHER] : [])]
    if (hint.kind === ChartForm.HBar && !sortX && !keepOrder) {
      const sum = (x: string) => order.reduce((total, name) => total + (matrix.get(name)?.get(x) ?? 0), 0)
      labels = labels.sort((a, b) => sum(b) - sum(a)).slice(0, RANKED_ROWS)
    }
    return {
      ...base,
      labels,
      series: order.map((name, index) => ({ name, color: name === OTHER ? NEUTRAL : (SERIES[index] ?? NEUTRAL) })),
      data: order.flatMap((name) =>
        labels.map((x) => ({ key: `${name}:${x}`, x, series: name, value: matrix.get(name)?.get(x) ?? 0 })),
      ),
      parts: false,
    }
  }

  const sorted = bySortX(rows)
  const name = label(metric, group)
  return {
    ...base,
    labels: sorted.map(xLabel),
    series: [{ name, color: color ? `var(${color})` : SERIES[0] }],
    data: sorted.map((row, index) => ({ key: String(index), x: xLabel(row), series: name, value: value(row, metric) })),
    parts: false,
  }
}
