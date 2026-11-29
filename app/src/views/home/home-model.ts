import { formatCompact, formatNumber, formatRate, formatUsd, projectName, toNumber } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { cachedInputShare, sumTokenParts, TOKEN_PARTS, type TokenParts } from '../../data/token-parts'
import { FailureGroup, ShellCause } from '../../gallery/search'
import { FilterOrigin } from '../../shell/filters'
import { SessionOrigin } from '../../shell/tokens/tokens'
import { SessionSort } from '../sessions/sessions-model'

type Row = Readonly<Record<string, unknown>>

const num = (row: Row, key: string) => toNumber(row[key]) ?? 0
const total = (rows: readonly Row[], key: string) => rows.reduce((sum, row) => sum + num(row, key), 0)

/** The Home tiles: `overview_totals` (one row per harness) summed over the range. */
export interface HomeTotals {
  sessions: number
  subagents: number
  prompts: number
  toolCalls: number
  toolErrors: number
  requests: number
  /** All input per request: (uncached input + cache writes + cache reads) ÷ requests. 0 without requests. */
  avgContext: number
  parts: TokenParts
  /** Cache reads ÷ all input, or null without input. */
  cachedShare: number | null
  /** The query's own `fresh_tokens` column, summed. */
  freshTokens: number
}

export function homeTotals(rows: readonly Row[]): HomeTotals {
  const parts = sumTokenParts(rows)
  const requests = total(rows, 'requests')
  const input = parts.input_tokens + parts.cache_write_tokens + parts.cache_read_tokens
  return {
    sessions: total(rows, 'sessions'),
    subagents: total(rows, 'subagents'),
    prompts: total(rows, 'prompts'),
    toolCalls: total(rows, 'tool_calls'),
    toolErrors: total(rows, 'tool_errors'),
    requests,
    avgContext: requests ? input / requests : 0,
    parts,
    cachedShare: cachedInputShare(parts),
    freshTokens: total(rows, 'fresh_tokens'),
  }
}

/** The "Origin filter hides N … sessions" note, or null when the filter hides nothing. */
export interface HiddenSessions {
  count: number
  /** The origin the filter hides. */
  hidden: SessionOrigin
  /** Automated kinds when automated sessions are hidden: "3 scripts, 2 security reviews". Empty otherwise. */
  kinds: string
}

/**
 * How many sessions the origin filter hides, from `session_origins` (which ignores the origin filter). The old logic: `explorer/public/pages.js:76-85`.
 * Returns null for "All sessions", and when nothing is hidden.
 */
export function hiddenSessions(rows: readonly Row[], origin: FilterOrigin): HiddenSessions | null {
  if (origin === FilterOrigin.All) return null
  const automated = rows.filter((row) => row.origin === SessionOrigin.Automated)
  if (origin === FilterOrigin.Automated) {
    const count = total(
      rows.filter((row) => row.origin === SessionOrigin.Interactive),
      'sessions',
    )
    return count ? { count, hidden: SessionOrigin.Interactive, kinds: '' } : null
  }
  const count = total(automated, 'sessions')
  if (!count) return null
  const kinds = automated
    .map(
      (row) =>
        `${formatNumber(num(row, 'sessions'))} ${row.automation === 'security-review' ? 'security reviews' : 'scripts'}`,
    )
    .join(', ')
  return { count, hidden: SessionOrigin.Automated, kinds }
}

/** One line per token part: "Cache reads 1.2B", for the "Ask about this" summary of the totals. */
const partsLine = (parts: TokenParts): string =>
  TOKEN_PARTS.map((part) => `${part.text} ${formatCompact(parts[part.key])}`).join(', ')

/** The "Ask about this" summary of the tiles. Kept short: the whole agent context is capped at 8 KB. */
export function totalsSummary(totals: HomeTotals, cost: number | null = null): string {
  return [
    ...(cost ? [`cost ${formatUsd(cost)} (Claude Code sessions with telemetry only)`] : []),
    `${formatNumber(totals.sessions)} sessions with ${formatNumber(totals.subagents)} subagents`,
    `${formatNumber(totals.prompts)} prompts`,
    `${formatNumber(totals.toolCalls)} tool calls with ${formatNumber(totals.toolErrors)} errors`,
    `${formatNumber(totals.requests)} requests, average context ${formatCompact(totals.avgContext)} tokens`,
    `tokens: ${partsLine(totals.parts)}`,
    `cached input ${totals.cachedShare === null ? 'unknown' : formatRate(totals.cachedShare)}, fresh tokens ${formatCompact(totals.freshTokens)}`,
  ].join('. ')
}

/** The first `limit` rows as "key (metric value)" items, largest first by `metric`. */
export function topRows(rows: readonly Row[], metric: string, limit = 8, key = 'key'): string {
  return rows
    .slice()
    .sort((a, b) => num(b, metric) - num(a, metric))
    .slice(0, limit)
    .map((row) => `${String(row[key] ?? '') || 'None'} (${formatCompact(num(row, metric))})`)
    .join(', ')
}

/**
 * The order of the Home sessions card: the URL key `sessions` (`search.ts`).
 * - An absent key means {@link HomeSessions.Newest}.
 */
export const HomeSessions = {
  /**
   * The newest activity first: the default sort of `sessions_list`.
   */
  Newest: 'newest',
  /**
   * The most fresh tokens first.
   * - Fresh tokens count Claude Code and Codex. Cost counts Claude Code only, so it does not set this order.
   */
  Largest: 'largest',
} as const
export type HomeSessions = (typeof HomeSessions)[keyof typeof HomeSessions]

const NEWEST_PARAMS = {} as const
const LARGEST_PARAMS = { sort: SessionSort.FreshTokens } as const

/**
 * The `sessions_list` params of a sessions order.
 * - Each order gives one module constant, so the memos of `useSavedQuery` stay stable.
 * - The query, the Ask focus and the "Open Sessions" link use the same object. The `/sessions` URL reads the same `sort` key.
 */
export const sessionsParams = (order: HomeSessions): { readonly sort?: SessionSort } =>
  order === HomeSessions.Largest ? LARGEST_PARAMS : NEWEST_PARAMS

/**
 * The name of the session list in an order: the Ask title and the list label. The card title stays "Sessions".
 */
export const sessionsTitle = (order: HomeSessions): string =>
  order === HomeSessions.Largest ? 'Largest sessions' : 'Recent sessions'

/**
 * The "Ask about this" summary of the sessions card: one item per `sessions_list` row.
 * - {@link HomeSessions.Largest} adds the exact fresh tokens of each tree, the value that sets the order.
 */
export function sessionsSummary(rows: readonly Row[], order: HomeSessions): string {
  return rows
    .map((row) => {
      const facts = [projectName(row.project), String(row.session_id ?? '')]
      if (order === HomeSessions.Largest) facts.push(`${formatNumber(num(row, 'fresh_tokens'))} fresh tokens`)
      return `${String(row.title ?? '') || '(no prompt)'} (${facts.join(', ')})`
    })
    .join('; ')
}

/**
 * The view of the Home "Tool errors" card: the URL key `errors` (`search.ts`).
 * - An absent key means {@link HomeErrors.Tool}.
 */
export const HomeErrors = {
  /**
   * Tool errors by tool, from the `tools` run of "Top tools". No new query.
   * - Codex marks no tool errors, so this view counts Claude Code only.
   */
  Tool: 'tool',
  /**
   * Real shell failures by command head (program and subcommand), from `shell_failures`.
   * - Home runs `shell_failures` only on this choice: it reads every tool result of the history, about 0.5 GiB and 3 to 6 s on a large install.
   */
  Command: 'command',
} as const
export type HomeErrors = (typeof HomeErrors)[keyof typeof HomeErrors]

/** The Home "Shell commands" view of `shell_failures`, from {@link shellErrorRows}. */
export interface ShellErrorView {
  /**
   * One row per command head, most failures first: `key` (the head), `failed`, `commands` (all runs of the head in the filters) and `fail_rate`.
   * - The column names match `shell_programs` and `compare_shell`, so the chart and table labels are the same.
   */
  rows: Row[]
  /** Failures in {@link ShellCause.NoMatch} that the view leaves out. */
  noMatch: number
  /** Failures in {@link ShellCause.NoExitCode} that the view leaves out. */
  noExitCode: number
}

/**
 * Real shell failures per command head from the `shell_failures` rows (one row per group, cause and head).
 * - Leaves out the group {@link FailureGroup.NotErrors} and counts its two causes.
 * - Each row of a head holds the same `runs` (all runs of the head), so the runs come from one row, never a sum.
 */
export function shellErrorRows(rows: readonly Row[]): ShellErrorView {
  const heads = new Map<string, { failed: number; runs: number }>()
  let noMatch = 0
  let noExitCode = 0
  for (const row of rows) {
    const failures = num(row, 'failures')
    if (row.grp === FailureGroup.NotErrors) {
      if (row.cause === ShellCause.NoMatch) noMatch += failures
      if (row.cause === ShellCause.NoExitCode) noExitCode += failures
      continue
    }
    const head = String(row.head ?? '')
    const entry = heads.get(head) ?? { failed: 0, runs: 0 }
    entry.failed += failures
    entry.runs = Math.max(entry.runs, num(row, 'runs'))
    heads.set(head, entry)
  }
  const out = [...heads.entries()]
    .map(([key, { failed, runs }]) => ({ key, failed, commands: runs, fail_rate: runs > 0 ? failed / runs : 0 }))
    .sort((a, b) => b.failed - a.failed || a.key.localeCompare(b.key))
  return { rows: out, noMatch, noExitCode }
}

/** A glossary entry name. */
type GlossaryName = (typeof GlossaryTerm)[keyof typeof GlossaryTerm]

/** How a cell of the Home totals strip formats its value and its change. */
export const TotalKind = {
  /** A count: compact value ("13.5K"), change in percent of the previous value. */
  Count: 'count',
  /** US dollars: "$41.20", change in percent of the previous value. */
  Usd: 'usd',
} as const
export type TotalKind = (typeof TotalKind)[keyof typeof TotalKind]

/** One cell of the Home totals strip. */
export interface TotalCell {
  label: string
  /** The glossary entry that the label opens. */
  term?: GlossaryName
  kind: TotalKind
  value: number | null
  /** The value as the cell shows it. */
  display: string
  /** The exact value, for the tooltip. */
  exact: string
  /** The change against the previous period: "+12%", "No change" or "From 0". The strip heading names the period. Null when the range has no previous period or the previous totals have not loaded. */
  change: string | null
}

const changeLine = (current: number, before: number | null): string | null => {
  if (before === null) return null
  const difference = current - before
  if (Math.abs(difference) < 1e-9) return 'No change'
  if (before === 0) return 'From 0'
  return `${difference > 0 ? '+' : '−'}${Math.round((Math.abs(difference) / before) * 100)}%`
}

/** The cost of the range and of the previous period, from `compare_cost` (Claude Code telemetry only). */
export interface CostTotals {
  now: number
  /** Null when the range has no previous period or it has not loaded. */
  before: number | null
}

/**
 * The cells of the Home totals strip, each with its change against the previous period of the same length (audit S10).
 * - The order answers "how much": sessions, the token amounts, then the activity counts, then cost.
 * - Cost shows only when the range has a cost (`cost.now > 0`): only Claude Code sessions with telemetry have one.
 * - Cached input and average context are in the "Cache and context" card, prompts and subagents in the exact-value tooltip of Sessions.
 * @param before the totals of the previous period (`QueryPeriod.Previous`), or null.
 * @param period "previous 30 days" (`previousRangeText`), or null when the range has no previous period: then no cell has a change.
 */
export function totalCells(
  totals: HomeTotals,
  before: HomeTotals | null,
  period: string | null,
  cost: CostTotals | null = null,
): TotalCell[] {
  const count = (label: string, pick: (entry: HomeTotals) => number, term?: GlossaryName, extra = ''): TotalCell => {
    const value = pick(totals)
    return {
      label,
      kind: TotalKind.Count,
      value,
      display: formatCompact(value),
      exact: `${formatNumber(value)}${extra}`,
      change: period && before ? changeLine(value, pick(before)) : null,
      ...(term ? { term } : {}),
    }
  }
  const cells = [
    count(
      'Sessions',
      (entry) => entry.sessions,
      GlossaryTerm.Session,
      ` sessions, ${formatNumber(totals.subagents)} subagents, ${formatNumber(totals.prompts)} prompts`,
    ),
    count('Fresh tokens', (entry) => entry.freshTokens, GlossaryTerm.FreshTokens),
    count('Output tokens', (entry) => entry.parts.output_tokens, GlossaryTerm.OutputTokens),
    count('Cache reads', (entry) => entry.parts.cache_read_tokens, GlossaryTerm.CacheReadTokens),
    count('Requests', (entry) => entry.requests, GlossaryTerm.Requests),
    count('Tool calls', (entry) => entry.toolCalls, GlossaryTerm.ToolCalls),
    count(
      'Tool errors',
      (entry) => entry.toolErrors,
      GlossaryTerm.ToolCalls,
      ` of ${formatNumber(totals.toolCalls)} tool calls`,
    ),
  ]
  if (cost && cost.now > 0) {
    cells.push({
      label: 'Cost',
      term: GlossaryTerm.CostUsd,
      kind: TotalKind.Usd,
      value: cost.now,
      display: cost.now >= 10_000 ? `$${formatCompact(cost.now)}` : formatUsd(cost.now),
      exact: `${formatUsd(cost.now)}, Claude Code sessions with telemetry only`,
      change: period ? (cost.before === 0 ? 'None before' : changeLine(cost.now, cost.before)) : null,
    })
  }
  return cells
}
