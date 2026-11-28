import { formatCompact, formatCount, formatPercentWhole } from '../../gallery/format'

import { baseType, toNumber } from '../../../shared/clickhouse-values'

export { baseType, isNumericType, toNumber } from '../../../shared/clickhouse-values'
export const isTemporalType = (type: string): boolean => /^(?:Date|DateTime)/.test(baseType(type))

/** `Date` or `DateTime` text from ClickHouse ("2026-11-16", "2026-11-16 14:02:11.123"), read as UTC. */
export function parseTemporal(value: unknown): Date | null {
  if (value instanceof Date) return value
  if (typeof value === 'number') return new Date(value)
  if (typeof value !== 'string') return null
  const text = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00Z`
    : /^\d{4}-\d{2}-\d{2} /.test(value)
      ? `${value.replace(' ', 'T')}Z`
      : value
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Text of one result cell. Empty strings and nulls get visible words, so a blank never reads as a missing cell. */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (value === '') return '(empty)'
  if (typeof value === 'number')
    return Number.isInteger(value) ? formatCount(value) : value.toLocaleString('en-US', { maximumFractionDigits: 3 })
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return JSON.stringify(value)
}

/** Text of one cell of a numeric column: quoted 64-bit integers get digit grouping too. */
export function formatNumericCell(value: unknown): string {
  const number = toNumber(value)
  return number === null ? formatCell(value) : formatCell(number)
}

/** A result column as an axis or legend reads it: a name in words with its unit, and the tick format. */
export interface ColumnMeasure {
  /** "Cost (USD)", "Cache read share (%)", "Tokens". */
  label: string
  /** Formats one axis tick. Share columns hold fractions 0..1 and show as percent. */
  format: (value: number) => string
  /** True for a share column of fractions 0..1: exact values show as percent too. */
  percent: boolean
}

/** Known column names whose words or unit the generic rule cannot guess. Keys are lowercase. */
const KNOWN_LABELS: Readonly<Record<string, string>> = {
  cost: 'Cost (USD)',
  cost_usd: 'Cost (USD)',
  usd: 'Cost (USD)',
  tokens: 'Tokens',
  n: 'Count',
  cnt: 'Count',
  count: 'Count',
  calls: 'Calls',
  sessions: 'Sessions',
  requests: 'Requests',
  ms: 'Time (ms)',
  elapsed_ms: 'Elapsed time (ms)',
  duration_ms: 'Duration (ms)',
  duration_s: 'Duration (s)',
}

/** Name endings that carry a unit. The first match wins. */
const UNIT_SUFFIXES: readonly { suffix: RegExp; unit: string }[] = [
  { suffix: /_usd$/, unit: 'USD' },
  { suffix: /_ms$/, unit: 'ms' },
  { suffix: /_(?:s|sec|secs|seconds)$/, unit: 's' },
  { suffix: /_(?:pct|percent)$/, unit: '%' },
]

/** Names that hold a fraction 0..1. */
const SHARE_NAME = /(?:^|_)(?:share|ratio|fraction|rate)$/

const words = (name: string) => {
  const text = name
    .replace(/[_\s]+/g, ' ')
    .trim()
    .toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * The axis label and tick format of a result column (`cache_read_share` reads "Cache read share (%)").
 * - Known names map to fixed labels. Other names become words, with the unit from the name ending.
 * - A share or ratio column shows as percent when its values stay in 0..1, else as a plain number.
 */
export function columnMeasure(name: string, values: readonly number[] = []): ColumnMeasure {
  const key = name.trim().toLowerCase()
  const known = KNOWN_LABELS[key]
  if (known) return { label: known, format: formatCompact, percent: false }
  if (SHARE_NAME.test(key) && values.every((value) => value >= 0 && value <= 1))
    return { label: `${words(key)} (%)`, format: formatPercentWhole, percent: true }
  const unit = UNIT_SUFFIXES.find((entry) => entry.suffix.test(key))
  if (unit)
    return { label: `${words(key.replace(unit.suffix, ''))} (${unit.unit})`, format: formatCompact, percent: false }
  return { label: words(key), format: formatCompact, percent: false }
}
