import { displayTitle, formatCompact, formatNumber, formatSeconds, parseTime, toNumber } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { openIds, setOpen } from '../search/search-model'
import { SessionGrouping, type SessionRangeKey, type SessionsSearch } from './search'
import type { SessionRow } from './SessionResult'

/**
 * Every `@sort` column of `queries/sessions_list.sql`. The sort select (and the sheet on a phone) offers all of them. Only some are stat columns: {@link statColumns}.
 * <agent>`queries/sessions_by_tag.sql` and `queries/sessions_groups.sql` take the same keys. Add a key here when the `@sort` line of any of the three queries changes.</agent>
 */
export const SessionSort = {
  LastTs: 'last_ts',
  FreshTokens: 'fresh_tokens',
  OutputTokens: 'output_tokens',
  CacheReadTokens: 'cache_read_tokens',
  /** The share of the input side read from the cache (Home: Cached input %). */
  CacheHitRate: 'cache_hit_rate',
  AvgContextTokens: 'avg_context_tokens',
  Requests: 'requests',
  Subagents: 'subagents',
  ToolCalls: 'tool_calls',
  ToolErrors: 'tool_errors',
  DurationS: 'duration_s',
  Prompts: 'prompts',
  FirstTs: 'first_ts',
} as const
export type SessionSort = (typeof SessionSort)[keyof typeof SessionSort]

/** The saved queries of the Sessions list. All take the same `@sort` columns, `asc`, `search` and `@paged 100`. */
export const SessionsQuery = {
  /** Every top-level session in the filters, with range params and 95th-percentile flags. */
  List: 'sessions_list',
  /**
   * The sessions with one tag (`?tag=`), for all time and every origin.
   * - No filter params, range params, 95th-percentile columns or flags.
   */
  ByTag: 'sessions_by_tag',
  /**
   * The list of {@link SessionsQuery.List} grouped by parent session: one row per group, with the totals of its sessions and the sessions in `members` ({@link groupTree}).
   * - The same params, range params, flags and `p95_*` columns. `total_rows` counts chains, `total_sessions` their sessions.
   */
  Groups: 'sessions_groups',
} as const

/** The query's default order: newest activity first. */
export const DEFAULT_SORT = SessionSort.LastTs

/** The column name of each sort, for the sort announcement. */
export const SORT_TEXT: Readonly<Record<SessionSort, string>> = {
  [SessionSort.LastTs]: 'Last activity',
  [SessionSort.FreshTokens]: 'Fresh tokens',
  [SessionSort.OutputTokens]: 'Output',
  [SessionSort.CacheReadTokens]: 'Cache reads',
  [SessionSort.CacheHitRate]: 'Cached %',
  [SessionSort.AvgContextTokens]: 'Avg context',
  [SessionSort.Requests]: 'Requests',
  [SessionSort.Subagents]: 'Subagents',
  [SessionSort.ToolCalls]: 'Tool calls',
  [SessionSort.ToolErrors]: 'Errors',
  [SessionSort.DurationS]: 'Duration',
  [SessionSort.Prompts]: 'Prompts',
  [SessionSort.FirstTs]: 'First activity',
}

export const isSessionSort = (value: unknown): value is SessionSort =>
  typeof value === 'string' && Object.hasOwn(SORT_TEXT, value)

/** The direction of a sort in words: "largest first". Time sorts say newest and oldest. */
export function sortOrderText(sort: SessionSort, ascending: boolean): string {
  const time = sort === SessionSort.LastTs || sort === SessionSort.FirstTs
  return `${ascending ? (time ? 'oldest' : 'smallest') : time ? 'newest' : 'largest'} first`
}

/** The announcement after a sort: "Sorted by Output, largest first". */
export const sortAnnouncement = (sort: SessionSort, ascending: boolean): string =>
  `Sorted by ${SORT_TEXT[sort]}, ${sortOrderText(sort, ascending)}`

interface RangeSpec {
  min: SessionRangeKey
  max: SessionRangeKey
  /** The metric in the note: "cache reads". */
  what: string
  format: (value: number) => string
}

/** The range params by metric (the old `RANGES`, `explorer/public/pages.js:144`). Distributions bars on Compare link with them. */
export const RANGES: readonly RangeSpec[] = [
  { min: 'min_fresh_tokens', max: 'max_fresh_tokens', what: 'fresh tokens', format: formatCompact },
  { min: 'min_cache_read_tokens', max: 'max_cache_read_tokens', what: 'cache reads', format: formatCompact },
  { min: 'min_subagents', max: 'max_subagents', what: 'subagents', format: formatNumber },
  { min: 'min_tool_calls', max: 'max_tool_calls', what: 'tool calls', format: formatNumber },
  { min: 'min_duration_s', max: 'max_duration_s', what: 'duration', format: formatSeconds },
]

const positive = (value: number | undefined): value is number => value !== undefined && value > 0

/**
 * The range note: "Only session trees with cache reads from 1.2M below 5M." Null when no range is set.
 * A `max_*` of 0 means "no upper limit" in the query, so it does not count as a bound.
 */
export function rangeNote(search: SessionsSearch): string | null {
  const parts = RANGES.flatMap((range) => {
    const min = search[range.min]
    const max = search[range.max]
    if (!positive(min) && !positive(max)) return []
    const from = positive(min) ? ` from ${range.format(min)}` : ''
    const to = positive(max) ? ` below ${range.format(max)}` : ' or more'
    return [`${range.what}${from}${to}`]
  })
  return parts.length ? `Only session trees with ${parts.join(' and ')}.` : null
}

/** The range params that are set, as query params. */
/**
 * The grouping that the list shows.
 * - An absent `group` param groups by parent session, so a reader opts out with "None" (`?group=flat`).
 * - A tag list is always flat: `sessions_by_tag.sql` has no `members`.
 */
export const sessionGrouping = (search: Pick<SessionsSearch, 'group' | 'tag'>): SessionGrouping =>
  !search.tag && search.group !== SessionGrouping.Flat ? SessionGrouping.Parent : SessionGrouping.Flat

export function rangeParams(search: SessionsSearch): Partial<Record<SessionRangeKey, number>> {
  const out: Partial<Record<SessionRangeKey, number>> = {}
  for (const range of RANGES) {
    for (const key of [range.min, range.max]) {
      const value = search[key]
      if (positive(value)) out[key] = value
    }
  }
  return out
}

/**
 * The mark of a grouped session that passes the search or the ranges itself: "Matches the search". `undefined` when neither narrows the list.
 * - `undefined` also means "not narrowed" for {@link autoOpenIds}.
 */
export function matchNote(search: SessionsSearch): string | undefined {
  if (search.search?.trim()) return 'Matches the search'
  return Object.keys(rangeParams(search)).length ? 'Matches the ranges' : undefined
}

/** How a stat column formats its value. */
export const StatFormat = {
  /** A time, as "2 hours ago". */
  Ago: 'ago',
  Seconds: 'seconds',
  Number: 'number',
  /** A token count, as "1.7M". */
  Tokens: 'tokens',
  /** The cached share of the input side ({@link cachedShare}), as "98.9%", or a dash with no input. */
  Rate: 'rate',
} as const
export type StatFormat = (typeof StatFormat)[keyof typeof StatFormat]

/**
 * The share of the input side that a session read from the cache: cache reads / (uncached input + cache reads + cache writes).
 * - `null` with no input: the list shows a dash, not 0%.
 * - The same value as Home's "Cached input %" (`cache_hit_rate`) and the `cache_hit_rate` column of `queries/sessions_list.sql`.
 */
export function cachedShare(input: number, cacheReads: number, cacheWrites: number): number | null {
  const total = input + cacheReads + cacheWrites
  return total > 0 ? cacheReads / total : null
}

/** One stat column of the Sessions list. The row field has the name of the sort key. */
export interface StatColumn {
  key: SessionSort
  /** The header text. */
  text: string
  /** The label before the value in the phone line. */
  short: string
  format: StatFormat
  /** The cell width: the widest header or value plus the cell padding. Every row uses it, so the values line up. */
  width: string
  /**
   * The step at which a narrow list hides the column: 1 (Duration) first, then 2 (Tool calls). The sort column never hides.
   * - `0`: the column stays until the list changes to cards.
   * - {@link listFitSteps} computes the list widths of the steps.
   */
  drop: 0 | 1 | 2
  /** A glossary term for the header's help. */
  term?: string
}

const column = (
  key: SessionSort,
  short: string,
  format: StatFormat,
  width: string,
  drop: StatColumn['drop'] = 0,
  term?: string,
): StatColumn => ({
  key,
  text: SORT_TEXT[key],
  short,
  format,
  width,
  drop,
  ...(term ? { term } : {}),
})

/**
 * The fixed stat columns: Last activity, Duration, Tool calls, Errors, Fresh tokens, Cache reads.
 * - Their widths add up to 41rem; with the last column 47.75rem. A list of 75.625rem (1,210 px) or wider keeps the title at {@link TITLE_MIN_REM} next to all 7.
 */
const BASE_COLUMNS: readonly StatColumn[] = [
  column(SessionSort.LastTs, 'Last activity', StatFormat.Ago, '8.5rem'),
  column(SessionSort.DurationS, 'Duration', StatFormat.Seconds, '8rem', 1),
  column(SessionSort.ToolCalls, 'Tools', StatFormat.Number, '5.75rem', 2),
  column(SessionSort.ToolErrors, 'Errors', StatFormat.Number, '4.5rem'),
  column(SessionSort.FreshTokens, 'Fresh', StatFormat.Tokens, '7rem'),
  column(SessionSort.CacheReadTokens, 'Cache reads', StatFormat.Tokens, '7.25rem'),
]

/** The default last column. */
const CACHED_COLUMN = column(
  SessionSort.CacheHitRate,
  'Cached',
  StatFormat.Rate,
  '6.75rem',
  0,
  GlossaryTerm.CacheHitRate,
)

/** The columns that replace Cached % while the list sorts by them: the sort keys with no column of their own. */
const SORT_ONLY: Readonly<Partial<Record<SessionSort, StatColumn>>> = {
  [SessionSort.AvgContextTokens]: column(SessionSort.AvgContextTokens, 'Context', StatFormat.Tokens, '6.25rem'),
  [SessionSort.Requests]: column(SessionSort.Requests, 'Requests', StatFormat.Number, '6.25rem'),
  [SessionSort.Subagents]: column(SessionSort.Subagents, 'Subagents', StatFormat.Number, '6.25rem'),
  [SessionSort.OutputTokens]: column(SessionSort.OutputTokens, 'Output', StatFormat.Tokens, '6.25rem'),
  [SessionSort.Prompts]: column(SessionSort.Prompts, 'Prompts', StatFormat.Number, '6.25rem'),
  [SessionSort.FirstTs]: column(SessionSort.FirstTs, 'First activity', StatFormat.Ago, '8.5rem'),
}

/**
 * The stat columns for a sort: Last activity, Duration, Tool calls, Errors, Fresh tokens, Cache reads, then Cached %.
 * - A sort key with no column of its own (avg context, requests, subagents, output, prompts, first activity) takes the place of Cached %, so the sort value always shows.
 */
export function statColumns(sort: SessionSort): readonly StatColumn[] {
  return [...BASE_COLUMNS, SORT_ONLY[sort] ?? CACHED_COLUMN]
}

/**
 * How the Sessions list fits its width: the value of `--sl-fit` on the table. `sessions.css` reads it with container style queries.
 * <agent>The values are cumulative: `drop-2` also hides the step-1 column. {@link listFitSteps} sets them from the list width.</agent>
 */
export const ListFit = {
  /** Every stat column shows on the title line. */
  All: 'all',
  /** The step-1 column (Duration) is hidden. */
  Drop1: 'drop-1',
  /** The step-1 and step-2 columns (Duration, Tool calls) are hidden. */
  Drop2: 'drop-2',
  /** No stat column: each session is a card with its stats as labeled values under the title. The title can take 2 lines. */
  Card: 'card',
} as const
export type ListFit = (typeof ListFit)[keyof typeof ListFit]

/**
 * The least width of the title cell content, in rem: the agent mark and about 36 characters of a title in the title font (18 px bold Inter, about 10 px per character).
 * - A list that cannot give the title this width hides a column or changes to cards. The title is never cut to a few characters.
 * - At 1,440 px (a list of 1,165 px) the list hides Duration, and the title gets about 29rem.
 * - The flags and the chips stand on their own line under the title (`.sr-tag-line`), so the title has the whole width of its cell.
 */
export const TITLE_MIN_REM = 24

/**
 * The fixed inline space of a row outside the title and the stat cells, in rem (shell/results/results.css):
 * - the item margin and border on both sides: 2 x (12 px + 1 px),
 * - the inline padding of the title cell: 20 px at the start and 16 px at the end.
 */
export const ROW_CHROME_REM = (2 * (12 + 1) + 20 + 16) / 16

/** The rem value of a column width (`'8.5rem'`). */
const remOf = (width: string): number => {
  const value = Number.parseFloat(width)
  return Number.isFinite(value) && width.trim().endsWith('rem') ? value : 0
}

/** One step of {@link listFitSteps}: a list narrower than `below` rem has the fit `fit`. */
export interface ListFitStep {
  below: number
  fit: ListFit
}

/**
 * The widths at which the Sessions list hides columns and then changes to cards, from the real column widths of this sort.
 * - The first step starts where the title would get less than {@link TITLE_MIN_REM} next to every column.
 * - Each hidden column gives its width back to the title. The sort column never hides, so its step is skipped.
 * - The steps come widest first. In CSS a later rule wins, so the narrowest matching step applies.
 */
export function listFitSteps(columns: readonly StatColumn[], sort: SessionSort): ListFitStep[] {
  let width = ROW_CHROME_REM + TITLE_MIN_REM + columns.reduce((sum, column) => sum + remOf(column.width), 0)
  const steps: ListFitStep[] = []
  for (const [drop, fit] of [
    [1, ListFit.Drop1],
    [2, ListFit.Drop2],
  ] as const) {
    const column = columns.find((item) => item.drop === drop)
    if (!column || column.key === sort) continue
    steps.push({ below: width, fit })
    width -= remOf(column.width)
  }
  steps.push({ below: width, fit: ListFit.Card })
  return steps
}

/** Rounds a rem width up to 1/16 rem (1 px), so the CSS stays short and a step never starts late. */
const cssRem = (value: number): string => `${Math.ceil(value * 16) / 16}rem`

/**
 * The container queries that set `--sl-fit` on the table of the list (`.sessions-list > table`). The list (`.results-list`) is the container `results-list`.
 * - The page renders it in a `<style>` element. The style queries in `sessions.css` read the value.
 */
export function listFitCss(steps: readonly ListFitStep[]): string {
  return steps
    .map(
      (step) =>
        `@container results-list (width < ${cssRem(step.below)}) { .sessions-list > table { --sl-fit: ${step.fit}; } }`,
    )
    .join('\n')
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number => toNumber(value) ?? 0
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The fields that a group adds up over its sessions, as `queries/sessions_groups.sql` does. */
const SUM_KEYS = [
  'duration_s',
  'subagents',
  'prompts',
  'tool_calls',
  'tool_errors',
  'requests',
  'input_tokens',
  'cache_write_tokens',
  'cache_read_tokens',
  'output_tokens',
] as const

/**
 * The totals of some sessions, with the rules of a group row in `queries/sessions_groups.sql`:
 * - `last_ts` is the newest activity and `first_ts` the oldest. `duration_s` and the counts and token parts are sums.
 * - `fresh_tokens` is uncached input + cache writes + output of the sums.
 * - `avg_context_tokens` and `cache_hit_rate` come from the summed token parts and requests ({@link cachedShare}), never from an average of the rates. With no input the rate is 0, as in the query.
 */
export function groupTotals(rows: readonly SessionRow[]): Record<string, number | string> {
  const totals: Record<string, number | string> = {}
  for (const key of SUM_KEYS) totals[key] = rows.reduce((sum, row) => sum + num(row[key]), 0)
  const input = num(totals.input_tokens)
  const reads = num(totals.cache_read_tokens)
  const writes = num(totals.cache_write_tokens)
  const requests = num(totals.requests)
  totals.fresh_tokens = input + writes + num(totals.output_tokens)
  totals.avg_context_tokens = requests > 0 ? Math.round((input + reads + writes) / requests) : 0
  totals.cache_hit_rate = cachedShare(input, reads, writes) ?? 0
  const times = (key: string) => rows.map((row) => text(row[key])).filter((value) => !Number.isNaN(parseTime(value)))
  const byTime = (a: string, b: string) => parseTime(a) - parseTime(b)
  const first = times('first_ts').sort(byTime)[0]
  const last = times('last_ts').sort(byTime).at(-1)
  if (first) totals.first_ts = first
  if (last) totals.last_ts = last
  return totals
}

/** True for a result of {@link SessionsQuery.Groups}: its rows carry `members`. The page keeps the old rows while a new query loads, so it reads the shape of the rows on the screen, not the URL. */
export const isGroupResult = (result: { columns: readonly { name: string }[] }): boolean =>
  result.columns.some((column) => column.name === 'members')

/**
 * The sessions of one group row of `queries/sessions_groups.sql` (`members`), the head too. `[]` for a group of one session.
 * - The data client cleans only the top-level `title` column (`displayTitle`), so each member title gets the same rule here.
 */
export function groupMembers(row: SessionRow): SessionRow[] {
  if (!Array.isArray(row.members)) return []
  return row.members.flatMap((member) =>
    isRecord(member) && text(member.session_id) ? [{ ...member, title: displayTitle(text(member.title)) }] : [],
  )
}

/** One session of a group, with its child sessions: the sessions that it started or that continue it. */
export interface GroupNode {
  /** The row that the node shows: the session's own row, with the totals of its subtree ({@link groupTotals}) when it has child sessions. The head keeps the group row of the query. */
  row: SessionRow
  /** The child sessions of this session, oldest first. */
  children: GroupNode[]
  /** The sessions of this subtree, this one included. */
  size: number
  /**
   * The levels of child sessions under this session: 0 with none, 2 for a child of a child session.
   * - The page sets the indent step of a group from the levels of its head, so a deep chain still fits a narrow list.
   */
  levels: number
  /**
   * True when the session itself passes the time range, the filters, the search and the ranges (`matched` of `sessions_groups.sql`), not only a session of its group.
   * - True when the query gives no `matched` value: a group of one session, or an older query.
   */
  matched: boolean
}

/** True when a member row of `sessions_groups.sql` passes the filters itself. A row without the field counts as a match. */
const isMatch = (row: SessionRow | undefined): boolean => row?.matched === undefined || num(row.matched) === 1

/**
 * The tree of one group: the head row of `sessions_groups.sql`, and each member under its parent session (`parent_id`), several levels deep.
 * - A member whose parent is not in the group (the start of the chain is not recorded) nests under the head. So does a member in a loop of links: every member shows once.
 * - Siblings come oldest first (`first_ts`).
 * - `matched` of the head comes from its own member row: the group row of the query has no such column.
 */
export function groupTree(head: SessionRow, members: readonly SessionRow[]): GroupNode {
  const headId = text(head.session_id)
  const headMatched = isMatch(members.find((member) => text(member.session_id) === headId))
  const others = members.filter((member) => text(member.session_id) !== headId)
  const ids = new Set(others.map((member) => text(member.session_id)))
  const childrenOf = new Map<string, SessionRow[]>()
  const attach = (parent: string, member: SessionRow) =>
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), member])
  for (const member of others) {
    const parent = text(member.parent_id)
    attach(parent !== text(member.session_id) && (parent === headId || ids.has(parent)) ? parent : headId, member)
  }
  const reached = new Set<string>([headId])
  const walk = (id: string) => {
    for (const kid of childrenOf.get(id) ?? []) {
      const kidId = text(kid.session_id)
      if (reached.has(kidId)) continue
      reached.add(kidId)
      walk(kidId)
    }
  }
  walk(headId)
  for (const member of others) {
    const id = text(member.session_id)
    if (reached.has(id)) continue
    for (const [parent, kids] of childrenOf)
      childrenOf.set(
        parent,
        kids.filter((kid) => text(kid.session_id) !== id),
      )
    attach(headId, member)
    reached.add(id)
    walk(id)
  }
  const oldestFirst = (a: SessionRow, b: SessionRow) =>
    parseTime(text(a.first_ts)) - parseTime(text(b.first_ts)) || text(a.session_id).localeCompare(text(b.session_id))
  const placed = new Set<string>([headId])
  const build = (row: SessionRow, isHead: boolean): { node: GroupNode; rows: SessionRow[] } => {
    const kids = (childrenOf.get(text(row.session_id)) ?? [])
      .filter((kid) => !placed.has(text(kid.session_id)))
      .sort(oldestFirst)
    for (const kid of kids) placed.add(text(kid.session_id))
    const built = kids.map((kid) => build(kid, false))
    const rows = [row, ...built.flatMap((item) => item.rows)]
    const shown = isHead || built.length === 0 ? row : { ...row, ...groupTotals(rows) }
    const children = built.map((item) => item.node)
    const levels = children.reduce((most, child) => Math.max(most, child.levels + 1), 0)
    return {
      node: { row: shown, children, size: rows.length, levels, matched: isHead ? headMatched : isMatch(row) },
      rows,
    }
  }
  return build(head, true).node
}

/**
 * The sessions of a group that open by themselves, so that each matching child session shows (owner, REQUEST.md follow-up 14: search inside the list still finds a child).
 * - Each session with a matching session below it, at any level.
 * - Only while a search or a range narrows the list (`narrowed`), or when the head itself does not match, for example when only a child session is in the time range. Else every group starts closed.
 * - The reader can still close such a session: the page keeps it in the `closed` param ({@link groupOpenPatch}).
 */
export function autoOpenIds(tree: GroupNode, narrowed: boolean): string[] {
  if (!narrowed && tree.matched) return []
  const ids: string[] = []
  const visit = (node: GroupNode): boolean => {
    const below = node.children.map(visit).some(Boolean)
    if (below) ids.push(text(node.row.session_id))
    return below || node.matched
  }
  visit(tree)
  return ids
}

/** The place of a child session in its group. The Sessions list indents the row and draws its tree guide from it (sessions.css `tbody.sl-member`). */
export interface GroupNest {
  /** 1 for a child session of a list row, 2 for a child of that child session, and so on. */
  depth: number
  /** True for the last child session of its parent: the guide line of its level ends at its title. */
  last: boolean
  /** One value for each level above the row's own level (levels 1 to `depth - 1`): true when the guide line of that level passes the row, because a later session of that level follows. */
  rails: readonly boolean[]
  /** The levels of the whole group (`levels` of the head {@link GroupNode}). Every row of a group uses the same indent step. */
  levels: number
}

/** The nest of child session `index` of `count` under a session at `parent` (`undefined` for the head of the group). */
export const childNest = (parent: GroupNest | undefined, levels: number, index: number, count: number): GroupNest => ({
  depth: (parent?.depth ?? 0) + 1,
  last: index === count - 1,
  rails: parent ? [...parent.rails, !parent.last] : [],
  levels,
})

/**
 * The background layers of the guide lines that pass a child session row: the value of `--sl-rails` (sessions.css `tbody.sl-member::after`).
 * - A full-height line for each level of `rails` that is true.
 * - The line of the row's own level from its elbow down, when a later sibling follows (`last` is false).
 * - `none` when no line passes.
 * <agent>The layers use only the CSS custom properties `--sl-rail`, `--sl-indent-step` and `--sl-elbow-end` that sessions.css defines. Keep the names in step.</agent>
 */
export function railLayers(nest: GroupNest): string {
  const line = (level: number, top: string) =>
    `var(--sl-rail) calc(${level - 0.5} * var(--sl-indent-step)) ${top} / 1px 100% no-repeat`
  const layers = nest.rails.flatMap((on, index) => (on ? [line(index + 1, '0px')] : []))
  if (!nest.last) layers.push(line(nest.depth, 'var(--sl-elbow-end)'))
  return layers.length ? layers.join(', ') : 'none'
}

/** The open sessions of the grouped list in the URL: `open` (opened by the reader) and `closed` (opened by a match, closed by the reader). Comma-joined ids. */
export interface GroupOpenParams {
  open?: string | undefined
  closed?: string | undefined
}

/** The sessions of the grouped list that show their child sessions: each one that the reader opened, and each one that a match opens ({@link autoOpenIds}) and the reader did not close. */
export function openGroups(params: GroupOpenParams, auto: Iterable<string>): Set<string> {
  const closed = new Set(openIds(params.closed))
  return new Set([...openIds(params.open), ...[...auto].filter((id) => !closed.has(id))])
}

/**
 * The URL params after the reader opens or closes one session of the grouped list.
 * - Open: the id goes to `open` and leaves `closed`.
 * - Close: the id leaves `open`, and goes to `closed` when a match opens it by itself (`auto`, {@link autoOpenIds}), so it stays closed.
 */
export function groupOpenPatch(params: GroupOpenParams, id: string, open: boolean, auto: boolean): GroupOpenParams {
  return { open: setOpen(params.open, id, open), closed: setOpen(params.closed, id, !open && auto) }
}
