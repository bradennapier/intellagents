import { formatCompact, formatNumber, toNumber } from '../../data/format'
import type { SessionRangeKey, SessionsSearch } from '../sessions/search'

/** The `metric` values of `queries/distributions.sql`. */
export const DistMetric = {
  FreshTokens: 'fresh_tokens',
  CacheReadTokens: 'cache_read_tokens',
  Subagents: 'subagents',
  ToolCalls: 'tool_calls',
  /** First to last activity of the tree, in seconds. */
  DurationS: 'duration_s',
} as const
export type DistMetric = (typeof DistMetric)[keyof typeof DistMetric]

/** The `sessions_list` range keys of each metric (the old `RANGES`, `explorer/public/pages.js:133-139`). */
export const DIST_RANGES: Readonly<Record<DistMetric, { min: SessionRangeKey; max: SessionRangeKey }>> = {
  [DistMetric.FreshTokens]: { min: 'min_fresh_tokens', max: 'max_fresh_tokens' },
  [DistMetric.CacheReadTokens]: { min: 'min_cache_read_tokens', max: 'max_cache_read_tokens' },
  [DistMetric.Subagents]: { min: 'min_subagents', max: 'max_subagents' },
  [DistMetric.ToolCalls]: { min: 'min_tool_calls', max: 'max_tool_calls' },
  [DistMetric.DurationS]: { min: 'min_duration_s', max: 'max_duration_s' },
}

/** One histogram card: its title and the metrics its "Count by" switch offers, first one shown (`pages.js:378-383`). */
export interface DistCard {
  title: string
  metrics: readonly { metric: DistMetric; text: string }[]
}

export const DIST_CARDS: readonly DistCard[] = [
  {
    title: 'Tokens per tree',
    metrics: [
      { metric: DistMetric.FreshTokens, text: 'Fresh tokens' },
      { metric: DistMetric.CacheReadTokens, text: 'Cache reads' },
    ],
  },
  { title: 'Subagents per tree', metrics: [{ metric: DistMetric.Subagents, text: 'Subagents' }] },
  { title: 'Tool calls per tree', metrics: [{ metric: DistMetric.ToolCalls, text: 'Tool calls' }] },
  { title: 'Duration of each tree', metrics: [{ metric: DistMetric.DurationS, text: 'Duration' }] },
]

function durationText(seconds: number): string {
  if (seconds < 3600) return `${seconds / 60} min`
  if (seconds < 86_400) return `${seconds / 3600} h`
  return `${seconds / 86_400} ${seconds === 86_400 ? 'day' : 'days'}`
}

const unitOf = (text: string) => text.replace(/^[\d.]+ /, '')

/**
 * Readable text for one bucket `[lo, hi)` (the old `bucketLabel`, `pages.js:387`). `hi = 0` means no upper limit.
 * - Durations: "under 1 min", "1 to 5 min", "15 min to 1 h", "7 days or more".
 * - Tokens: "none" for `[0, 1)`, then "1K to 10K".
 * - Counts: "none", "1", "3 to 5", "101 or more".
 */
export function bucketLabel(metric: string, lo: number, hi: number): string {
  if (metric === DistMetric.DurationS) {
    if (lo === 0) return `under ${durationText(hi)}`
    if (!hi) return `${durationText(lo)} or more`
    const [from, to] = [durationText(lo), durationText(hi)]
    const sameUnit = unitOf(from) === unitOf(to) || (unitOf(from) === 'day' && unitOf(to) === 'days')
    return sameUnit ? `${from.replace(/ .*$/, '')} to ${to}` : `${from} to ${to}`
  }
  if (metric.endsWith('_tokens')) {
    if (hi === 1) return '0'
    if (!hi) return `${formatCompact(lo)} or more`
    return `${formatCompact(lo)} to ${formatCompact(hi)}`
  }
  if (hi === lo + 1) return lo === 0 ? '0' : formatNumber(lo)
  if (!hi) return `${formatNumber(lo)} or more`
  return `${formatNumber(lo)} to ${formatNumber(hi - 1)}`
}

export interface DistBar {
  lo: number
  hi: number
  trees: number
  label: string
  /** Share of all trees, 0 to 1. */
  share: number
  /** Bar length against the largest bucket, 0 to 1. */
  length: number
}

/** The bars of one metric, in bucket order, with the tree total. */
export function distBars(
  rows: readonly Readonly<Record<string, unknown>>[],
  metric: DistMetric,
): { bars: DistBar[]; total: number } {
  const picked = rows.filter((row) => row.metric === metric)
  const counts = picked.map((row) => toNumber(row.trees) ?? 0)
  const total = counts.reduce((sum, count) => sum + count, 0)
  const max = Math.max(1, ...counts)
  const bars = picked.map((row, index) => {
    const lo = toNumber(row.lo) ?? 0
    const hi = toNumber(row.hi) ?? 0
    const trees = counts[index] ?? 0
    return { lo, hi, trees, label: bucketLabel(metric, lo, hi), share: total ? trees / total : 0, length: trees / max }
  })
  return { bars, total }
}

/** The `/sessions` keys that list the trees of one bucket, sorted by the metric. A `0` bound is no bound. */
export function bucketSessionsSearch(metric: DistMetric, lo: number, hi: number): SessionsSearch {
  const range = DIST_RANGES[metric]
  return { sort: metric, ...(lo ? { [range.min]: lo } : {}), ...(hi ? { [range.max]: hi } : {}) }
}
