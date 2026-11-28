/**
 * The metrics and dimensions of Compare and Trends: a port of the old explorer's `METRIC_GROUPS` and `DIMENSIONS` (`explorer/public/pages.js`).
 * - Trends offers more dimensions than the old Trends page (its 7 split values and its 6 `MOVER_DIMS`).
 *
 * <agent>
 * - U7a (Compare) and U7b (Trends) both read this file, and their `search.ts` files validate URL keys against it. Change a value here only together with both views.
 * - Which dimensions a metric allows comes from the saved query's `group.options` at run time (`GET /api/queries`), not from here: see `GroupSelect` in `shell/metrics/`.
 * - A new `Dimension` value goes into the Trends selects and the Trends URL schema. It shows disabled until a `compare_*` query accepts it. Add its label to `GROUP_LABELS`, and add a time bucket to `TIME_DIMENSIONS` too.
 * </agent>
 */

/** The `metric` identifier values of the `compare_*` saved queries. */
export const Metric = {
  Sessions: 'sessions',
  Prompts: 'prompts',
  ToolCalls: 'tool_calls',
  ToolErrors: 'tool_errors',
  Subagents: 'subagents',
  /** The four token parts together: four small charts, never one summed bar. Not a query column. */
  TokenParts: 'token_parts',
  InputTokens: 'input_tokens',
  CacheWriteTokens: 'cache_write_tokens',
  CacheReadTokens: 'cache_read_tokens',
  OutputTokens: 'output_tokens',
  Requests: 'requests',
  AvgContextTokens: 'avg_context_tokens',
  FreshTokens: 'fresh_tokens',
  /** From Claude Code telemetry (`api_request` events). Sessions without telemetry have no cost. */
  CostUsd: 'cost_usd',
  Commands: 'commands',
  Failed: 'failed',
} as const
export type Metric = (typeof Metric)[keyof typeof Metric]

/** The saved query that computes a metric group. */
export const CompareQuery = {
  Activity: 'compare_activity',
  Tokens: 'compare_tokens',
  Cost: 'compare_cost',
  /** Takes a few seconds for long time ranges. */
  Shell: 'compare_shell',
} as const
export type CompareQuery = (typeof CompareQuery)[keyof typeof CompareQuery]

export interface MetricGroup {
  text: string
  query: CompareQuery
  items: readonly { metric: Metric; text: string }[]
}

/** The metric picker's option groups, in the old order. */
export const METRIC_GROUPS: readonly MetricGroup[] = [
  {
    text: 'Activity',
    query: CompareQuery.Activity,
    items: [
      { metric: Metric.Sessions, text: 'Sessions' },
      { metric: Metric.Prompts, text: 'Prompts' },
      { metric: Metric.ToolCalls, text: 'Tool calls' },
      { metric: Metric.ToolErrors, text: 'Tool errors' },
      { metric: Metric.Subagents, text: 'Subagents' },
    ],
  },
  {
    text: 'Tokens',
    query: CompareQuery.Tokens,
    items: [
      { metric: Metric.TokenParts, text: 'Token types' },
      { metric: Metric.InputTokens, text: 'Uncached input' },
      { metric: Metric.CacheWriteTokens, text: 'Cache writes' },
      { metric: Metric.CacheReadTokens, text: 'Cache reads' },
      { metric: Metric.OutputTokens, text: 'Output' },
      { metric: Metric.Requests, text: 'Requests' },
      { metric: Metric.AvgContextTokens, text: 'Average context' },
      { metric: Metric.FreshTokens, text: 'Fresh tokens' },
    ],
  },
  { text: 'Cost', query: CompareQuery.Cost, items: [{ metric: Metric.CostUsd, text: 'Cost (USD)' }] },
  {
    text: 'Shell',
    query: CompareQuery.Shell,
    items: [
      { metric: Metric.Commands, text: 'Shell commands' },
      { metric: Metric.Failed, text: 'Shell failures' },
    ],
  },
]

/** The saved query and the picker text of each metric. */
export const METRIC_QUERY: Readonly<Record<Metric, { query: CompareQuery; text: string }>> = Object.fromEntries(
  METRIC_GROUPS.flatMap((group) => group.items.map((item) => [item.metric, { query: group.query, text: item.text }])),
) as Record<Metric, { query: CompareQuery; text: string }>

export const DEFAULT_METRIC: Metric = Metric.TokenParts

export const isMetric = (value: unknown): value is Metric =>
  typeof value === 'string' && Object.hasOwn(METRIC_QUERY, value)

/** The `group` and `split` identifier values of the `compare_*` saved queries. */
export const Dimension = {
  Project: 'project',
  Model: 'model',
  Harness: 'harness',
  Host: 'host',
  Client: 'client',
  Origin: 'origin',
  Automation: 'automation',
  AgentType: 'agent_type',
  Tool: 'tool',
  Program: 'program',
  Ticket: 'ticket',
  GitBranch: 'git_branch',
  Worktree: 'worktree',
  Repo: 'repo',
  /** A calendar day: the x axis of a time chart, never ranked. */
  Day: 'day',
  /** A Monday week: the x axis of a time chart, never ranked. */
  Week: 'week',
} as const
export type Dimension = (typeof Dimension)[keyof typeof Dimension]

/** "Compare by" and "Split each bar by" options. Trends offers these without the time buckets. */
export const DIMENSIONS: readonly Dimension[] = Object.values(Dimension)

export const isDimension = (value: unknown): value is Dimension =>
  typeof value === 'string' && (DIMENSIONS as readonly string[]).includes(value)

/** Dimensions that are time buckets: sorted by date and drawn as columns, never as ranked bars. */
export const TIME_DIMENSIONS: ReadonlySet<Dimension> = new Set([Dimension.Day, Dimension.Week])

/** The `split` value for "No split". Absent in the URL. */
export const NO_SPLIT = 'none'

/**
 * "Split by" options of Trends: every dimension that is not a time bucket, in the {@link Dimension} order.
 * - Each `compare_*` query lists the same dimensions in `@group` and `@split`, so each split that a query accepts also works per `day` and `week`.
 * - A metric whose query does not accept a dimension shows it disabled.
 */
export const TREND_SPLIT_DIMENSIONS: readonly Dimension[] = DIMENSIONS.filter(
  (dimension) => !TIME_DIMENSIONS.has(dimension),
)

/**
 * "Largest changes by" options of Trends.
 * @see {@link TREND_SPLIT_DIMENSIONS}
 */
export const MOVER_DIMENSIONS: readonly Dimension[] = TREND_SPLIT_DIMENSIONS

/** The bucket of a Trends chart. */
export const TrendBucket = {
  /** The default. Absent in the URL. */
  Day: 'day',
  Week: 'week',
} as const
export type TrendBucket = (typeof TrendBucket)[keyof typeof TrendBucket]

/** "Values" options of Compare: how many keys the query keeps. `0` keeps all. The default is 30. */
export const COMPARE_TOP_OPTIONS = [
  { value: '10', text: 'Top 10' },
  { value: '20', text: 'Top 20' },
  { value: '30', text: 'Top 30' },
  { value: '50', text: 'Top 50' },
  { value: '100', text: 'Top 100' },
  { value: '0', text: 'All values' },
] as const
export type CompareTop = (typeof COMPARE_TOP_OPTIONS)[number]['value']
export const DEFAULT_COMPARE_TOP: CompareTop = '30'
