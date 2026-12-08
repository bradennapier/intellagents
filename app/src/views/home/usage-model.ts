import { formatCompact, formatNumber, formatUsd, projectName, toNumber } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { Dimension, Metric } from '../../data/metrics'
import { TOKEN_PARTS, TokenPartKey } from '../../data/token-parts'
import { harnessLabel, Harness, ModelFamily } from '../../gallery/format'
import { modelSeries, OTHER_MODELS } from '../../gallery/charts/models'
import { NEUTRAL, SERIES } from '../../gallery/palette'

type Row = Readonly<Record<string, unknown>>

const num = (row: Row, key: string) => toNumber(row[key]) ?? 0

/** The "Show" choices of Home. Each value is a column of `home_usage` or `home_cost` and a {@link Metric} value. */
export const HomeMetric = {
  /** Uncached input + cache writes + output. The default. */
  FreshTokens: Metric.FreshTokens,
  OutputTokens: Metric.OutputTokens,
  CacheReads: Metric.CacheReadTokens,
  /** Model requests. */
  Requests: Metric.Requests,
  /** Distinct top-level sessions. Per value and per day, so a sum over values counts a session once per value. */
  Sessions: Metric.Sessions,
  ToolCalls: Metric.ToolCalls,
  /**
   * Tool results with the error flag.
   * - Codex results have no error flag, so Codex shows 0. Its tool calls still count in {@link SharePart.calls}.
   */
  ToolErrors: Metric.ToolErrors,
  /** US dollars from Claude Code telemetry (`home_cost`). Offered only when the range has a cost. */
  Cost: Metric.CostUsd,
} as const
export type HomeMetric = (typeof HomeMetric)[keyof typeof HomeMetric]
export const HOME_METRICS = Object.values(HomeMetric) as [HomeMetric, ...HomeMetric[]]

/** The "Split by" choices of "Usage per day". Model, agent and project are `group` values of the queries. */
export const HomeSplit = {
  /** The default. Family colors ({@link modelPlan}). */
  Model: Dimension.Model,
  /** Claude Code or Codex. */
  Agent: Dimension.Harness,
  Project: Dimension.Project,
  /** Uncached input, cache writes and output. Only for {@link HomeMetric.FreshTokens}. */
  TokenType: 'token_type',
} as const
export type HomeSplit = (typeof HomeSplit)[keyof typeof HomeSplit]
export const HOME_SPLITS = Object.values(HomeSplit) as [HomeSplit, ...HomeSplit[]]

/** The grouping sets of `home_usage` and `home_cost` (the `slice` column). */
export const UsageSlice = {
  DayModel: 'day_model',
  DayAgent: 'day_harness',
  DayProject: 'day_project',
  Model: 'model',
  Agent: 'harness',
  Project: 'project',
  /** `dow` 1 = Monday to 7, `hour` 0 to 23, in the browser time zone. */
  WeekHour: 'dow_hour',
  Total: 'total',
} as const
export type UsageSlice = (typeof UsageSlice)[keyof typeof UsageSlice]

export interface MetricInfo {
  label: string
  /** Lower case, after a number: "1.2M fresh tokens". Empty for cost, which formats as dollars. */
  unit: string
  /** The glossary term of the help button. */
  term: (typeof GlossaryTerm)[keyof typeof GlossaryTerm]
}

export const METRIC_INFO: Readonly<Record<HomeMetric, MetricInfo>> = {
  [HomeMetric.FreshTokens]: { label: 'Fresh tokens', unit: 'fresh tokens', term: GlossaryTerm.FreshTokens },
  [HomeMetric.OutputTokens]: { label: 'Output tokens', unit: 'output tokens', term: GlossaryTerm.OutputTokens },
  [HomeMetric.CacheReads]: { label: 'Cache reads', unit: 'cache reads', term: GlossaryTerm.CacheReadTokens },
  [HomeMetric.Requests]: { label: 'Requests', unit: 'requests', term: GlossaryTerm.Requests },
  [HomeMetric.Sessions]: { label: 'Sessions', unit: 'sessions', term: GlossaryTerm.Session },
  [HomeMetric.ToolCalls]: { label: 'Tool calls', unit: 'tool calls', term: GlossaryTerm.ToolCalls },
  [HomeMetric.ToolErrors]: { label: 'Tool errors', unit: 'tool errors', term: GlossaryTerm.ToolCalls },
  [HomeMetric.Cost]: { label: 'Cost', unit: '', term: GlossaryTerm.CostUsd },
}

export const SPLIT_LABELS: Readonly<Record<HomeSplit, string>> = {
  [HomeSplit.Model]: 'Model',
  [HomeSplit.Agent]: 'Agent',
  [HomeSplit.Project]: 'Project',
  [HomeSplit.TokenType]: 'Token type',
}

/** A short value: "1.2M", "$41.20". For axis ticks, legends and readouts. */
export const formatShort = (metric: HomeMetric, value: number): string =>
  metric === HomeMetric.Cost ? (value >= 1000 ? `$${formatCompact(value)}` : formatUsd(value)) : formatCompact(value)
/** An exact value: "1,234,567", "$41.20". For tables and title tooltips. */
export const formatExact = (metric: HomeMetric, value: number): string =>
  metric === HomeMetric.Cost ? formatUsd(value) : formatNumber(value)
/** A value with its unit: "1.2M fresh tokens", "$41.20". */
export const withUnit = (metric: HomeMetric, value: number): string => {
  const unit = METRIC_INFO[metric].unit
  return unit ? `${formatShort(metric, value)} ${unit}` : formatShort(metric, value)
}

/** A share 0 to 1 as "92.3%", or "<0.1%" for a share above 0 that rounds to 0. */
export const formatShare = (share: number): string =>
  share > 0 && share < 0.001 ? '<0.1%' : `${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%`

/**
 * A tool error count with its tool calls: "15 of 176". Only for {@link HomeMetric.ToolErrors}: the count alone hides the rate.
 */
const ofCalls = (value: string, calls: string) => `${value} of ${calls}`

/**
 * A share value, short: "1.2M". Tool errors: "15 of 176".
 * - For donut legends, the donut center and the project rows.
 */
export const shareShort = (metric: HomeMetric, part: Pick<SharePart, 'value' | 'calls'>): string =>
  metric === HomeMetric.ToolErrors
    ? ofCalls(formatCompact(part.value), formatCompact(part.calls))
    : formatShort(metric, part.value)
/**
 * A share value with its unit: "1.2M fresh tokens". Tool errors: "15 of 176 tool calls".
 * - For accessible names and the "Ask about" summary.
 */
export const shareWithUnit = (metric: HomeMetric, part: Pick<SharePart, 'value' | 'calls'>): string =>
  metric === HomeMetric.ToolErrors
    ? `${shareShort(metric, part)} ${METRIC_INFO[HomeMetric.ToolCalls].unit}`
    : withUnit(metric, part.value)
/**
 * The accessible name of a "Projects" rank row: the visible text first, then the value with its unit and the share, then the action.
 * - "storefront 1.2M 34%: 1.2M fresh tokens, 34% of all fresh tokens. Open its sessions."
 * - The visible text must stay a prefix: Lighthouse `label-content-name-mismatch` (WCAG 2.5.3) compares the name with the text on screen. The row puts a space between its three spans, so the screen text reads with spaces too.
 */
export const rankRowLabel = (
  metric: HomeMetric,
  part: Pick<SharePart, 'label' | 'value' | 'calls' | 'share'>,
): string => {
  const share = formatShare(part.share)
  const unit = METRIC_INFO[metric].unit
  return `${part.label} ${shareShort(metric, part)} ${share}: ${shareWithUnit(metric, part)}, ${share} of ${unit ? `all ${unit}` : 'the cost'}. Open its sessions.`
}
/**
 * A share value, exact: "1,234,567". Tool errors: "1,234 of 5,678 tool calls".
 * - For the table twin.
 */
export const shareExact = (metric: HomeMetric, part: Pick<SharePart, 'value' | 'calls'>): string =>
  metric === HomeMetric.ToolErrors
    ? `${ofCalls(formatNumber(part.value), formatNumber(part.calls))} ${METRIC_INFO[HomeMetric.ToolCalls].unit}`
    : formatExact(metric, part.value)

/** What the page draws for the URL choices. */
export interface HomeChoice {
  metric: HomeMetric
  split: HomeSplit
  /** False when the metric is not fresh tokens: the "Token type" option is off. */
  tokenTypeAllowed: boolean
}

/**
 * The metric and split that the page draws.
 * - Cost without a cost in the range falls back to fresh tokens. The choice stays in the URL, so a wider range shows cost again.
 * - Token type is only for fresh tokens: another metric splits by model.
 */
export function effectiveChoice(
  metric: HomeMetric | undefined,
  split: HomeSplit | undefined,
  costAvailable: boolean,
): HomeChoice {
  const drawn =
    metric === HomeMetric.Cost && !costAvailable ? HomeMetric.FreshTokens : (metric ?? HomeMetric.FreshTokens)
  const tokenTypeAllowed = drawn === HomeMetric.FreshTokens
  const wanted = split ?? HomeSplit.Model
  return {
    metric: drawn,
    split: wanted === HomeSplit.TokenType && !tokenTypeAllowed ? HomeSplit.Model : wanted,
    tokenTypeAllowed,
  }
}

/**
 * The Trends search of "Open in Trends": the same metric and split.
 */
export interface TrendsChoice {
  metric: Metric
  /**
   * Absent for token type: Trends draws the token parts of `token_parts` with no split.
   */
  split?: Dimension
}

/**
 * The Trends view that shows the Home choice. Token type gives `token_parts` with no split.
 */
export function trendsSearchFor(choice: HomeChoice): TrendsChoice {
  if (choice.split === HomeSplit.TokenType) return { metric: Metric.TokenParts }
  return { metric: choice.metric, split: choice.split }
}

/** The rows of one grouping set. */
export const sliceRows = (rows: readonly Row[], slice: UsageSlice): Row[] => rows.filter((row) => row.slice === slice)

/** One series of a stack or one part of a share card. */
export interface SeriesEntry {
  /** Raw value (model id, harness, project), {@link OTHER_KEY} or a token part key. */
  key: string
  label: string
  /** A CSS paint: `var(--family-opus-1)`, `var(--series-2)`. */
  color: string
}

/** The series key of the values that do not get their own series. */
export const OTHER_KEY = 'other'
const OTHER_ENTRY: SeriesEntry = { key: OTHER_KEY, label: 'Other', color: NEUTRAL }

/**
 * The series of one split, in stack order (bottom to top), and the map from a raw value to its series.
 * - The colors follow the value, never its rank for the drawn metric: a metric change never repaints a series.
 */
export interface SeriesPlan {
  list: readonly SeriesEntry[]
  seriesOf: (raw: string) => string
}

/** Series that get their own color in "Usage per day". The rest is "Other". */
export const STACK_SERIES = 6
/** Slices of a donut before "Other". */
export const DONUT_SLICES = 5
/** A donut slice smaller than this share joins "Other", so every slice that shows is at least 1% of the ring. */
export const MIN_SLICE_SHARE = 0.01

const rankBy = (rows: readonly Row[], metric: HomeMetric): Map<string, number> => {
  const totals = new Map<string, number>()
  for (const row of rows) totals.set(String(row.key ?? ''), (totals.get(String(row.key ?? '')) ?? 0) + num(row, metric))
  return totals
}

/** Keeps the `limit` largest of `candidates` by `values`. A value of 0 is never kept. */
const largest = (candidates: readonly SeriesEntry[], values: ReadonlyMap<string, number>, limit: number): Set<string> =>
  new Set(
    candidates
      .filter((entry) => (values.get(entry.key) ?? 0) > 0)
      .sort((a, b) => (values.get(b.key) ?? 0) - (values.get(a.key) ?? 0))
      .slice(0, limit)
      .map((entry) => entry.key),
  )

const planFrom = (candidates: readonly SeriesEntry[], kept: ReadonlySet<string>): SeriesPlan => {
  const list = candidates.filter((entry) => kept.has(entry.key))
  return { list: [...list, OTHER_ENTRY], seriesOf: (raw) => (kept.has(raw) ? raw : OTHER_KEY) }
}

/** The measures that decide which models get a color. Fixed, so a metric change never changes the colors. */
const COLOR_MEASURES = [HomeMetric.FreshTokens, HomeMetric.Requests, HomeMetric.ToolCalls] as const

/**
 * A model gets a color step only with at least this share of the range in one of {@link COLOR_MEASURES}. Below it, it joins "Other".
 * - Without it, a newer test id with 1 request (`gpt-6.2-astra`) takes the family color, and the busy version moves to the second-version color.
 */
const MIN_COLOR_SHARE = 0.001

/**
 * The paint of the second version of a family on Home, where the family step 2 (same hue, darker) reads as one segment beside step 1 (U20 review F15).
 * - Fable 5.1 next to Fable 5.2: series 4 (yellow), the one token hue far from all five family hues.
 * - GPT second version: series 8 (red). Red is close to the GPT orange, so {@link MODEL_STACK_FIRST} puts it at the bottom of the stack, under Opus, never next to the orange.
 * - Opus, Sonnet and Haiku keep the family step 2: no token hue is left that passes beside their step 1. None of them has a second version above {@link MIN_COLOR_SHARE} today.
 *
 * <agent>
 * - Checked with the dataviz `validate_palette.js` in stack order, light and dark: red, Opus, GPT, Fable, yellow, Sonnet, Haiku passes (worst adjacent CVD ΔE 9.1).
 * - Re-run it before you change a slot or the stack order. The gallery keeps the plain family colors (`gallery/palette.ts`).
 * </agent>
 */
const SECOND_VERSION_COLOR: Partial<Record<ModelFamily, string>> = {
  [ModelFamily.fable]: SERIES[3],
  [ModelFamily.gpt]: SERIES[7],
}

/** Families whose second version goes to the bottom of the stack, so its color never touches the newest version of its family. */
const MODEL_STACK_FIRST: ReadonlySet<ModelFamily> = new Set([ModelFamily.gpt])

/**
 * The model series: family hue for the newest version of a family ({@link modelSeries}, the gallery rule), and a color of another hue for the second version ({@link SECOND_VERSION_COLOR}).
 * - `colorRows`: the `model` slice of `home_usage`. It fixes the colors, also when `valueRows` come from `home_cost`.
 * - Rows go in by fresh tokens, largest first: two ids with the same version (`claude-opus-5-5`, `anthropic/claude-opus-5.5`) then give step 1 to the busy one, because {@link modelSeries} keeps the input order for a tie.
 * - A model without a family color (an unknown vendor, `<synthetic>`, an empty id), or under {@link MIN_COLOR_SHARE}, always joins "Other": its gray would read as "Other".
 * <agent>Keep one call per page render: the donut and the stack read the same colors only when both use this plan's `list`.</agent>
 */
export function modelPlan(
  colorRows: readonly Row[],
  valueRows: readonly Row[],
  metric: HomeMetric,
  limit: number,
): SeriesPlan {
  const series = modelSeries(
    [...colorRows]
      .sort((a, b) => num(b, HomeMetric.FreshTokens) - num(a, HomeMetric.FreshTokens))
      .map((row) => ({
        model: String(row.key ?? ''),
        fresh_tokens: num(row, HomeMetric.FreshTokens),
        requests: num(row, HomeMetric.Requests),
        tool_calls: num(row, HomeMetric.ToolCalls),
      })),
    COLOR_MEASURES,
    MIN_COLOR_SHARE,
  )
  const seen = new Map<ModelFamily, number>()
  const first: SeriesEntry[] = []
  const rest: SeriesEntry[] = []
  for (const entry of series.list) {
    if (entry.key === OTHER_MODELS) continue
    const step = (seen.get(entry.family) ?? 0) + 1
    seen.set(entry.family, step)
    const second = step === 2 ? SECOND_VERSION_COLOR[entry.family] : undefined
    const candidate = { key: entry.key, label: entry.label, color: second ?? entry.color }
    if (second && MODEL_STACK_FIRST.has(entry.family)) first.push(candidate)
    else rest.push(candidate)
  }
  const candidates = [...first, ...rest]
  return planFrom(candidates, largest(candidates, rankBy(valueRows, metric), limit))
}

const AGENTS: readonly SeriesEntry[] = [
  { key: Harness.claude_code, label: harnessLabel(Harness.claude_code), color: SERIES[0] },
  { key: Harness.codex, label: harnessLabel(Harness.codex), color: SERIES[1] },
  { key: Harness.antigravity, label: harnessLabel(Harness.antigravity), color: SERIES[2] },
  { key: Harness.pi, label: harnessLabel(Harness.pi), color: SERIES[3] },
]

/** Claude Code in series 1, Codex in series 2, Antigravity in series 3 and Pi in series 4, as the gallery's idle-gap card. Any other harness is "Other". */
export function agentPlan(valueRows: readonly Row[], metric: HomeMetric): SeriesPlan {
  return planFrom(AGENTS, largest(AGENTS, rankBy(valueRows, metric), AGENTS.length))
}

/**
 * The project series: a color slot per project in the order of fresh tokens over the range (requests when no project has tokens), so a metric change keeps the colors.
 * - The stack keeps the `limit` largest projects for the drawn metric among the 8 slotted ones.
 * - `labelOf` gives the series label: the alias of the project (`useProjectSettings().labelFor`). The key stays the project name.
 */
export function projectPlan(
  colorRows: readonly Row[],
  valueRows: readonly Row[],
  metric: HomeMetric,
  limit: number,
  labelOf: (project: string) => string = projectName,
): SeriesPlan {
  const byFresh = rankBy(colorRows, HomeMetric.FreshTokens)
  const order = [...byFresh.keys()].sort(
    (a, b) =>
      (byFresh.get(b) ?? 0) - (byFresh.get(a) ?? 0) ||
      num(colorRows.find((row) => row.key === b) ?? {}, HomeMetric.Requests) -
        num(colorRows.find((row) => row.key === a) ?? {}, HomeMetric.Requests),
  )
  const candidates = order
    .slice(0, SERIES.length)
    .map((key, index) => ({ key, label: labelOf(key), color: SERIES[index] ?? NEUTRAL }))
  return planFrom(candidates, largest(candidates, rankBy(valueRows, metric), limit))
}

/** Fresh tokens include uncached input, cache writes, and output. */
export const TOKEN_TYPE_PLAN: SeriesPlan = {
  list: TOKEN_PARTS.filter((part) => part.key !== TokenPartKey.CacheRead).map((part) => ({
    key: part.key,
    label: part.text,
    color: `var(${part.color})`,
  })),
  seriesOf: (raw) => raw,
}

/** One stacked segment of "Usage per day". */
export interface DaySegment {
  /** `day:series`, a stable mark key. */
  id: string
  day: string
  series: string
  value: number
}

export interface DailyStacks {
  /** Every calendar day from the first to the last day with data, `YYYY-MM-DD`. A day without data has no segments. */
  days: string[]
  segments: DaySegment[]
  /** The sum of the segments of each day. */
  totals: Map<string, number>
  /** The series that have data, in stack order. */
  series: readonly SeriesEntry[]
}

const DAY_MS = 86_400_000
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`)
const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The days from `first` to `last`, both included. Calendar days, so the math runs in UTC. */
export function dayRange(first: string, last: string): string[] {
  const days: string[] = []
  for (let ms = dayMs(first); ms <= dayMs(last); ms += DAY_MS) days.push(dayText(ms))
  return days
}

/**
 * The stacks of "Usage per day" from the `day_*` slice of the split.
 * - Token type reads the `day_harness` rows: its parts are columns, not rows.
 * - A gap day stays on the axis with no bar, so the bars keep their calendar spacing.
 */
export function dailyStacks(
  rows: readonly Row[],
  plan: SeriesPlan,
  metric: HomeMetric,
  tokenType: boolean,
): DailyStacks {
  const cells = new Map<string, number>()
  const add = (day: string, series: string, value: number) =>
    cells.set(`${day}\u0000${series}`, (cells.get(`${day}\u0000${series}`) ?? 0) + value)
  for (const row of rows) {
    const day = String(row.day ?? '')
    if (!day) continue
    if (tokenType) for (const entry of plan.list) add(day, entry.key, num(row, entry.key))
    else add(day, plan.seriesOf(String(row.key ?? '')), num(row, metric))
  }
  const dataDays = [...new Set([...cells.keys()].map((key) => key.split('\u0000')[0] ?? ''))].sort()
  const first = dataDays[0]
  const last = dataDays.at(-1)
  const days = first && last ? dayRange(first, last) : []
  const present = new Set(
    plan.list
      .filter((entry) => dataDays.some((day) => (cells.get(`${day}\u0000${entry.key}`) ?? 0) > 0))
      .map((entry) => entry.key),
  )
  const series = plan.list.filter((entry) => present.has(entry.key))
  const segments: DaySegment[] = []
  const totals = new Map<string, number>()
  for (const day of days) {
    for (const entry of series) {
      const value = cells.get(`${day}\u0000${entry.key}`) ?? 0
      if (value > 0) segments.push({ id: `${day}:${entry.key}`, day, series: entry.key, value })
      totals.set(day, (totals.get(day) ?? 0) + value)
    }
  }
  return { days, segments, totals, series }
}

/** One part of a share card. */
export interface SharePart extends SeriesEntry {
  value: number
  /**
   * The `tool_calls` of the part. Tool errors show it as "15 of 176" ({@link shareShort}).
   */
  calls: number
  /** 0 to 1 of the card total. */
  share: number
}

export interface Shares {
  /** In plan order, then "Other" last. Parts with 0 are left out. */
  parts: SharePart[]
  total: number
  /**
   * The `tool_calls` of every row, also of the values with no part (Codex for tool errors).
   */
  calls: number
}

/**
 * The parts of a share card from a range slice (`model`, `harness`, `project`).
 * - `minShare`: a planned part below it joins "Other" (donuts: {@link MIN_SLICE_SHARE}).
 * - `ranked`: largest first, "Other" last (the project bars). Else plan order, which is the stack order of "Usage per day".
 */
export function shares(
  rows: readonly Row[],
  plan: SeriesPlan,
  metric: HomeMetric,
  { minShare = 0, ranked = false }: { minShare?: number; ranked?: boolean } = {},
): Shares {
  const values = new Map<string, number>()
  const calls = new Map<string, number>()
  for (const row of rows) {
    const key = plan.seriesOf(String(row.key ?? ''))
    values.set(key, (values.get(key) ?? 0) + num(row, metric))
    calls.set(key, (calls.get(key) ?? 0) + num(row, HomeMetric.ToolCalls))
  }
  const sum = (map: ReadonlyMap<string, number>) => [...map.values()].reduce((all, value) => all + value, 0)
  const total = sum(values)
  let other = values.get(OTHER_KEY) ?? 0
  let otherCalls = calls.get(OTHER_KEY) ?? 0
  const parts: SharePart[] = []
  for (const entry of plan.list) {
    if (entry.key === OTHER_KEY) continue
    const value = values.get(entry.key) ?? 0
    if (value <= 0) continue
    const partCalls = calls.get(entry.key) ?? 0
    if (total > 0 && value / total < minShare) {
      other += value
      otherCalls += partCalls
      continue
    }
    parts.push({ ...entry, value, calls: partCalls, share: total > 0 ? value / total : 0 })
  }
  if (ranked) parts.sort((a, b) => b.value - a.value)
  if (other > 0) parts.push({ ...OTHER_ENTRY, value: other, calls: otherCalls, share: total > 0 ? other / total : 0 })
  return { parts, total, calls: sum(calls) }
}

/**
 * The "Ask about" summary of a share card: "Opus 5.5 82% (1.2M), Fable 5.2 9% (130K)".
 * - Tool errors: "Opus 5.5 87% (20 of 246)".
 */
export const sharesSummary = (title: string, metric: HomeMetric, result: Shares): string =>
  `${title} by ${METRIC_INFO[metric].label.toLowerCase()}, total ${shareWithUnit(metric, { value: result.total, calls: result.calls })}: ${result.parts.map((part) => `${part.label} ${Math.round(part.share * 100)}% (${shareShort(metric, part)})`).join(', ')}.`

/** One cell of the weekday-by-hour heatmap. */
export interface HeatCell {
  /** 1 = Monday to 7 = Sunday. */
  dow: number
  hour: number
  value: number
  /** 0 = no activity, else 1 to {@link HEAT_STEPS} by value ÷ peak. */
  step: number
}

export const HEAT_STEPS = 7

/** The 7 × 24 cells of "When you work" from the `dow_hour` slice. Every cell exists, with 0 where nothing happened. */
export function heatCells(
  rows: readonly Row[],
  metric: HomeMetric,
): { cells: HeatCell[]; peak: number; total: number } {
  const byKey = new Map(rows.map((row) => [`${num(row, 'dow')}:${num(row, 'hour')}`, num(row, metric)]))
  const raw = Array.from({ length: 7 * 24 }, (_, index) => {
    const dow = Math.floor(index / 24) + 1
    const hour = index % 24
    return { dow, hour, value: byKey.get(`${dow}:${hour}`) ?? 0 }
  })
  const peak = Math.max(0, ...raw.map((cell) => cell.value))
  const total = raw.reduce((sum, cell) => sum + cell.value, 0)
  return {
    cells: raw.map((cell) => ({
      ...cell,
      step: cell.value > 0 && peak > 0 ? Math.max(1, Math.ceil((cell.value / peak) * HEAT_STEPS)) : 0,
    })),
    peak,
    total,
  }
}

/** The derived columns of {@link cacheDays}. */
export const CacheColumn = {
  /** Cache reads ÷ all input of the day, 0 to 1. */
  Rate: 'cache_hit_rate',
  /** All input ÷ requests of the day. */
  Context: 'avg_context_tokens',
} as const

/**
 * One row per day with the cached input share and the average context per request, from the `day_harness` rows (the token parts sum exactly over agents).
 * - A day without input or without requests is left out of that line: a line would draw it as 0.
 */
export function cacheDays(rows: readonly Row[]): {
  rate: { columns: { name: string; type: string }[]; rows: Row[] }
  context: { columns: { name: string; type: string }[]; rows: Row[] }
} {
  const days = new Map<string, { input: number; read: number; requests: number }>()
  for (const row of rows) {
    const day = String(row.day ?? '')
    const entry = days.get(day) ?? { input: 0, read: 0, requests: 0 }
    entry.input += num(row, TokenPartKey.Input) + num(row, TokenPartKey.CacheWrite) + num(row, TokenPartKey.CacheRead)
    entry.read += num(row, TokenPartKey.CacheRead)
    entry.requests += num(row, HomeMetric.Requests)
    days.set(day, entry)
  }
  const sorted = [...days].sort(([a], [b]) => a.localeCompare(b))
  return {
    rate: {
      columns: [
        { name: 'day', type: 'Date' },
        { name: CacheColumn.Rate, type: 'Float64' },
      ],
      rows: sorted
        .filter(([, entry]) => entry.input > 0)
        .map(([day, entry]) => ({ day, [CacheColumn.Rate]: entry.read / entry.input })),
    },
    context: {
      columns: [
        { name: 'day', type: 'Date' },
        { name: CacheColumn.Context, type: 'UInt64' },
      ],
      rows: sorted
        .filter(([, entry]) => entry.requests > 0)
        .map(([day, entry]) => ({ day, [CacheColumn.Context]: Math.round(entry.input / entry.requests) })),
    },
  }
}
