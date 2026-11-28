import { MAX_COMPARE_MS, previousRange } from '../../shell/filters'
import { ColumnKind, formatRate, formatValue, toNumber } from '../../data/format'
import { Metric } from '../../data/metrics'
import { TOKEN_PARTS, type TokenPartKey } from '../../data/token-parts'

/**
 * The pure math of the Trends page: a port of `metricTotal`, the period comparison, `partMovers` and the movers list (`explorer/public/pages.js:455-588`).
 */

type Row = Readonly<Record<string, unknown>>

const num = (row: Row, column: string) => toNumber(row[column]) ?? 0

/**
 * One metric summed over result rows.
 * - `avg_context_tokens` is an average, so it is weighted by `requests`.
 * - `token_parts` sums the four parts: use it only to rank, never as a headline number.
 */
export function metricTotal(rows: readonly Row[], metric: string): number {
  if (metric === Metric.AvgContextTokens) {
    const requests = rows.reduce((total, row) => total + num(row, Metric.Requests), 0)
    return requests
      ? rows.reduce((total, row) => total + num(row, Metric.AvgContextTokens) * num(row, Metric.Requests), 0) / requests
      : 0
  }
  if (metric === Metric.TokenParts)
    return rows.reduce((total, row) => total + TOKEN_PARTS.reduce((sum, part) => sum + num(row, part.key), 0), 0)
  return rows.reduce((total, row) => total + num(row, metric), 0)
}

export interface Period {
  /** UTC ISO. */
  from: string
  /** UTC ISO. Equal to the `from` of the current period. */
  to: string
}

export { MAX_COMPARE_MS }

/** The period of the same length just before `from`–`to`, or null when the range does not compare: {@link previousRange}, which Home uses too. */
export const previousPeriod: (from: string, to: string) => Period | null = previousRange

/** `+12` or `−12` (a real minus sign), with the absolute value formatted. */
export const signed = (value: number, format: (absolute: number) => string): string =>
  `${value >= 0 ? '+' : '−'}${format(Math.abs(value))}`

/** The change from `before` to `current`: "+1.2B (+12.3%)". No percent when `before` is 0. */
export function changeText(current: number, before: number, kind: ColumnKind): string {
  const change = current - before
  const amount = signed(change, (value) => formatValue(value, kind))
  return before ? `${amount} (${signed(change, (value) => formatRate(value / before))})` : amount
}

/** The text of a mover key: `(none)` for the empty value. */
export const keyText = (key: string): string => (key === '' ? 'None' : key)

const keyOf = (row: Row) => {
  const raw = row.key
  return raw === null || raw === undefined ? '' : String(raw)
}

function groupByKey(rows: readonly Row[]): Map<string, Row[]> {
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row])
  return groups
}

/** Movers list and table rows hold this many values. */
export const MOVER_ROWS = 20

export interface Mover {
  key: string
  previous: number
  current: number
  change: number
  /** `change / previous`, or null when `previous` is 0 ("new"). */
  changeShare: number | null
}

/**
 * Biggest movers for one metric: the values with the largest absolute change, this period against the one before.
 * - A value in only one period counts as 0 in the other.
 * - Rows with the same key are combined through {@link metricTotal}, so averages stay weighted.
 */
export function buildMovers(
  current: readonly Row[],
  previous: readonly Row[],
  metric: string,
  limit = MOVER_ROWS,
): Mover[] {
  const now = groupByKey(current)
  const before = groupByKey(previous)
  const keys = new Set([...now.keys(), ...before.keys()])
  return [...keys]
    .map((key) => {
      const currentTotal = metricTotal(now.get(key) ?? [], metric)
      const previousTotal = metricTotal(before.get(key) ?? [], metric)
      const change = currentTotal - previousTotal
      return {
        key,
        previous: previousTotal,
        current: currentTotal,
        change,
        changeShare: previousTotal ? change / previousTotal : null,
      }
    })
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, limit)
}

export type PartValues = Record<TokenPartKey, number>

export interface PartMover {
  key: string
  current: PartValues
  previous: PartValues
  change: PartValues
  /** The largest share this value has of the total change of any one part, 0..1 or more. The rank. */
  share: number
}

const partSums = (rows: readonly Row[]): PartValues => {
  const sums = { input_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, output_tokens: 0 }
  for (const row of rows) for (const part of TOKEN_PARTS) sums[part.key] += num(row, part.key)
  return sums
}

/**
 * Biggest movers for "Tokens, four parts": the change of each part per value, never the sum of the four.
 * - Rank: the largest share the value has of the total change of any one part. A value that caused most of an input spike ranks high even when its cache reads are small.
 * - A part whose total did not change adds 0 to the rank.
 */
export function buildPartMovers(
  current: readonly Row[],
  previous: readonly Row[],
  currentTotal: readonly Row[],
  previousTotal: readonly Row[],
  limit = MOVER_ROWS,
): PartMover[] {
  const totalNow = partSums(currentTotal)
  const totalBefore = partSums(previousTotal)
  const now = groupByKey(current)
  const before = groupByKey(previous)
  const keys = new Set([...now.keys(), ...before.keys()])
  return [...keys]
    .map((key) => {
      const cur = partSums(now.get(key) ?? [])
      const prev = partSums(before.get(key) ?? [])
      const change = partSums([])
      let share = 0
      for (const part of TOKEN_PARTS) {
        change[part.key] = cur[part.key] - prev[part.key]
        const totalChange = totalNow[part.key] - totalBefore[part.key]
        if (totalChange) share = Math.max(share, Math.abs(change[part.key]) / Math.abs(totalChange))
      }
      return { key, current: cur, previous: prev, change, share }
    })
    .sort((a, b) => b.share - a.share)
    .slice(0, limit)
}
