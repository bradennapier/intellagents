import type { QueryInfo } from '../../data/catalog'
import { columnKind, isNumericKind, projectName } from '../../data/format'
import { GROUP_LABELS } from '../../data/labels'
import {
  CompareQuery,
  type CompareTop,
  DEFAULT_COMPARE_TOP,
  DEFAULT_METRIC,
  Dimension,
  isDimension,
  METRIC_QUERY,
  type Metric,
  Metric as MetricName,
  NO_SPLIT,
  TIME_DIMENSIONS,
} from '../../data/metrics'
import type { ResultColumn } from '../../shell/table/ResultTable'
import type { CompareSearch } from './search'

export type CompareSplit = Dimension | typeof NO_SPLIT

/** The settings one Compare result runs with: the four pickers after {@link resolveCompare}. */
export interface CompareState {
  metric: Metric
  dim: Dimension
  split: CompareSplit
  top: CompareTop
}

/**
 * The effective settings for the URL keys and the metric's query (the old `sync()`, `explorer/public/pages.js:338-356`).
 * - A "Compare by" value that the query does not accept becomes the query's default dimension.
 * - A split that the query does not accept, or that equals "Compare by", becomes no split.
 * - `allowed` is empty while the query catalog loads. Then the URL values stay as they are.
 */
export function resolveCompare(search: CompareSearch, allowed: ReadonlySet<string>, fallback: string): CompareState {
  const metric = search.metric ?? DEFAULT_METRIC
  const loaded = allowed.size > 0
  const wanted = search.dim ?? Dimension.Project
  const dim = !loaded || allowed.has(wanted) ? wanted : isDimension(fallback) ? fallback : Dimension.Project
  const split = search.split ?? NO_SPLIT
  const splitOk = split !== NO_SPLIT && split !== dim && (!loaded || allowed.has(split))
  return { metric, dim, split: splitOk ? split : NO_SPLIT, top: search.top ?? DEFAULT_COMPARE_TOP }
}

/** The dimensions that a metric's query accepts (`group.options` in `GET /api/queries`), and its default. Empty while the catalog loads. */
export function metricDimensions(
  catalog: ReadonlyMap<string, QueryInfo> | undefined,
  metric: Metric,
): { allowed: ReadonlySet<string>; fallback: string } {
  const query = catalog?.get(METRIC_QUERY[metric].query)
  return { allowed: new Set(query?.group?.options ?? []), fallback: query?.group?.default ?? Dimension.Project }
}

/** The state after one picker change. A new metric checks "Compare by" and the split against that metric's query. */
export function nextCompare(
  state: CompareState,
  patch: CompareSearch,
  catalog: ReadonlyMap<string, QueryInfo> | undefined,
): CompareState {
  const metric = patch.metric ?? state.metric
  const { allowed, fallback } = metricDimensions(catalog, metric)
  return resolveCompare({ ...compareSearch(state), ...patch }, allowed, fallback)
}

/** The URL keys for a state. Defaults stay out of the URL: no split, and top 30 (the old `history.replaceState`, `pages.js:360`). */
export function compareSearch(state: CompareState): CompareSearch {
  return {
    metric: state.metric,
    dim: state.dim,
    split: state.split === NO_SPLIT ? undefined : state.split,
    top: state.top === DEFAULT_COMPARE_TOP ? undefined : state.top,
  }
}

/** Day and week charts keep at least this many buckets, so "Top 30" never cuts a time chart to 30 days. */
export const TIME_TOP_MIN = 400

/** The `top` param of the `compare_*` query (`pages.js:367`). `0` keeps all values. */
export function queryTop(dim: Dimension, top: CompareTop): number {
  const count = Number(top)
  return TIME_DIMENSIONS.has(dim) && count !== 0 ? Math.max(TIME_TOP_MIN, count) : count
}

/** The params of the metric's `compare_*` query. */
export function compareParams(state: CompareState): {
  group: Dimension
  split: CompareSplit
  metric: Metric
  top: number
} {
  return { group: state.dim, split: state.split, metric: state.metric, top: queryTop(state.dim, state.top) }
}

/**
 * The table columns, in order (`pages.js:372-373`): the key, the split key, the metric, then the other numeric columns.
 * `token_parts` is only a sort value of the query, so the table never shows it.
 */
export function tableColumns(columns: readonly ResultColumn[], metric: Metric, split: CompareSplit): string[] {
  const numeric = columns
    .filter((column) => isNumericKind(columnKind(column)) && column.name !== MetricName.TokenParts)
    .map((column) => column.name)
  return [
    'key',
    ...(split === NO_SPLIT ? [] : ['key2']),
    ...(metric === MetricName.TokenParts ? [] : [metric]),
    ...numeric.filter((name) => name !== metric),
  ]
}

/** The dimension name inside a sentence: only the first letter goes lowercase, so "Week (from Monday)" keeps "Monday". */
const dimText = (dim: Dimension) => {
  const text = GROUP_LABELS[dim] ?? dim
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`
}

/** "Tokens, four parts by project, split by model" (`pages.js:363`). */
export function resultTitle(state: Pick<CompareState, 'metric' | 'dim' | 'split'>): string {
  const split = state.split === NO_SPLIT ? '' : `, split by ${dimText(state.split)}`
  return `${METRIC_QUERY[state.metric].text} by ${dimText(state.dim)}${split}`
}

/** The glossary term next to the result title. The four parts point at cache reads, the part that needs the most context. */
export const titleTerm = (metric: Metric): string =>
  metric === MetricName.TokenParts ? MetricName.CacheReadTokens : metric

/** The note under the pickers, by query (`pages.js:349-354`). */
export const QUERY_NOTES: Readonly<Record<CompareQuery, string>> = {
  [CompareQuery.Cost]:
    'Cost comes from Claude Code telemetry (api_request events). Sessions without telemetry have no cost.',
  [CompareQuery.Shell]:
    'Shell commands come from Claude Code Bash calls and Codex shell calls. This query takes a few seconds for long time ranges.',
  [CompareQuery.Tokens]:
    'The four token types have fixed colors on every page. Cache reads grow with the context: compare them with requests and the average context.',
  [CompareQuery.Activity]: 'Counts parts in the time range. Tool results count under the tool of their call.',
}

/**
 * The chart and the table write an empty key as "None", and an empty project as `projectName('')`. The explain panel wants `''` for both.
 * <agent>Keep equal to the empty-key texts of `emptyKeyLabel` in `shell/chart/chart-model.ts` and `emptyCell` in `shell/table/ResultTable.tsx`.</agent>
 */
export const NONE_LABEL = 'None'

export const explainValue = (value: unknown): string =>
  value === null || value === undefined || value === NONE_LABEL || value === projectName('') ? '' : String(value)
