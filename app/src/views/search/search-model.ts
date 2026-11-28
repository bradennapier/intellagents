import { z } from 'zod'
import { formatNumber } from '../../data/format'
import { SearchKind } from './search'

/** `part_type` values of `idb.parts` that the result line names. */
export const PartType = {
  Text: 'text',
  Thinking: 'thinking',
  ToolCall: 'tool_call',
  ToolResult: 'tool_result',
} as const

/** `role` values of `idb.parts` that the result line names. */
export const PartRole = {
  User: 'user',
  Assistant: 'assistant',
  Developer: 'developer',
} as const

/** The "Part type" select, in the old order (`explorer/public/pages.js:610`). `undefined` = every kind. */
export const KIND_OPTIONS: readonly { value: SearchKind | undefined; text: string }[] = [
  { value: undefined, text: 'All parts' },
  { value: SearchKind.Prompt, text: 'Prompts' },
  { value: SearchKind.Reply, text: 'Replies' },
  { value: SearchKind.Thinking, text: 'Thinking' },
  { value: SearchKind.ToolInput, text: 'Tool input' },
  { value: SearchKind.ToolOutput, text: 'Tool output' },
]

/** What kind of part a match is in: "Prompt", "Tool input: Bash" (the old `partKind`, `explorer/public/pages.js:611`). */
export function partKindText(row: { part_type?: unknown; role?: unknown; tool_name?: unknown }): string {
  if (row.part_type === PartType.ToolCall)
    return typeof row.tool_name === 'string' && row.tool_name ? `Tool input: ${row.tool_name}` : 'Tool input'
  if (row.part_type === PartType.ToolResult) return 'Tool output'
  if (row.part_type === PartType.Thinking) return 'Thinking'
  if (row.role === PartRole.User) return 'Prompt'
  if (row.role === PartRole.Assistant) return 'Reply'
  if (row.role === PartRole.Developer) return 'Developer message'
  return 'Other text'
}

/** One piece of a snippet: plain text, or a match of the search text. */
export interface SnippetPiece {
  text: string
  match: boolean
}

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Splits `text` at every match of `needle`, ignoring case, as `search.sql` matches (`positionCaseInsensitiveUTF8`).
 * - A regular expression with the `iu` flags keeps the original offsets. Lower-casing both strings can change their lengths.
 * - An empty needle gives one plain piece. Matches do not overlap.
 */
export function snippetPieces(text: string, needle: string): SnippetPiece[] {
  if (!needle || !text) return text ? [{ text, match: false }] : []
  const pieces: SnippetPiece[] = []
  let last = 0
  for (const found of text.matchAll(new RegExp(escapeRegExp(needle), 'giu'))) {
    const start = found.index
    if (start > last) pieces.push({ text: text.slice(last, start), match: false })
    pieces.push({ text: found[0], match: true })
    last = start + found[0].length
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false })
  return pieces
}

/** The escapes that some stored text keeps as two characters: a JSON-encoded tool input holds a backslash and an `n` where the text had a line break. */
const ESCAPED = /\\(n|r|t|"|\\)/g
const UNESCAPED: Readonly<Record<string, string>> = { n: '\n', r: '', t: ' ', '"': '"', '\\': '\\' }

/**
 * The snippet as a reader expects it: each escape of the stored text (backslash then `n`, `r`, `t`, `"` or a backslash) becomes the character it stands for.
 * - The Search page shows 2 lines with `white-space: normal`, so a line break reads as a space.
 * - Run it before {@link snippetPieces}: the needle never contains an escape, so a match never spans one.
 */
export const unescapeSnippet = (text: string): string =>
  text.replace(ESCAPED, (_, code: string) => UNESCAPED[code] ?? code)

/** The matches of one results page in one session, in page order. */
export interface SessionGroup<Row> {
  /** The session that holds the matches: a top-level session or a subagent. */
  sessionId: string
  rows: Row[]
}

/**
 * Groups one results page by session, in the order of each session's first (newest) match. The page order stays inside a group.
 * - A group never spans pages: the next page can start with the same session again.
 */
export function groupBySession<Row>(rows: readonly Row[], sessionOf: (row: Row) => string): SessionGroup<Row>[] {
  const groups = new Map<string, SessionGroup<Row>>()
  for (const row of rows) {
    const sessionId = sessionOf(row)
    const group = groups.get(sessionId) ?? { sessionId, rows: [] }
    group.rows.push(row)
    groups.set(sessionId, group)
  }
  return [...groups.values()]
}

/** The counts of one results page, for the meta line and the pager. */
export interface PageInfo {
  /** 1-based number of the first result on this page. 0 when there is no match. */
  first: number
  /** 1-based number of the last result on this page. */
  last: number
  total: number
  /** At least 1. */
  pages: number
}

export function pageInfo(page: number, rowCount: number, total: number, pageSize: number): PageInfo {
  const first = total ? page * pageSize + 1 : 0
  return { first, last: total ? first + rowCount - 1 : 0, total, pages: Math.max(1, Math.ceil(total / pageSize)) }
}

/** The part types that one session row of `search_sessions.sql` counts: the {@link SearchKind} values and every other part. */
export const MatchKind = {
  ...SearchKind,
  /** A matching part of another role or type, for example a developer message. */
  Other: 'other',
} as const
export type MatchKind = (typeof MatchKind)[keyof typeof MatchKind]

/** The count of matches of one part type in one session. */
export interface KindCount {
  kind: MatchKind
  count: number
  /** "3 prompts", "1 tool output". */
  text: string
}

/** The singular and the plural name of each part type in a count. */
const KIND_NAMES: Readonly<Record<MatchKind, readonly [string, string]>> = {
  [MatchKind.Prompt]: ['prompt', 'prompts'],
  [MatchKind.Reply]: ['reply', 'replies'],
  [MatchKind.Thinking]: ['thinking part', 'thinking parts'],
  [MatchKind.ToolInput]: ['tool input', 'tool inputs'],
  [MatchKind.ToolOutput]: ['tool output', 'tool outputs'],
  [MatchKind.Other]: ['other part', 'other parts'],
}

/** "1 prompt", "4 tool inputs". */
export const kindCountText = (kind: MatchKind, count: number): string => {
  const [one, many] = KIND_NAMES[kind]
  return `${formatNumber(count)} ${count === 1 ? one : many}`
}

/** The `search_sessions.sql` column of each part type count, in the order of a row. */
const KIND_COLUMNS: readonly (readonly [MatchKind, string])[] = [
  [MatchKind.Prompt, 'prompts'],
  [MatchKind.Reply, 'replies'],
  [MatchKind.Thinking, 'thinking'],
  [MatchKind.ToolInput, 'tool_inputs'],
  [MatchKind.ToolOutput, 'tool_outputs'],
  [MatchKind.Other, 'other_matches'],
]

/**
 * One of the 2 newest matches of a session row, with the field names of a `search.sql` row, so the page draws it with the same match card.
 * <agent>`search_sessions.sql` `top` gives tuples. ClickHouse writes an unnamed tuple as an array: `[ts, part_uid, role, part_type, tool_name, snippet]`.</agent>
 */
export interface TopMatch {
  session_id: string
  root_session_id: string
  ts: string
  part_uid: string
  role: string
  part_type: string
  tool_name: string
  snippet: string
}

/** One session row of `queries/search_sessions.sql`. */
export interface SessionHit {
  sessionId: string
  /** The top-level session. Equal to {@link SessionHit.sessionId} for a top-level session. */
  rootId: string
  project: string
  host: string
  harness: string
  model: string
  firstTs: string
  /** The newest match. The rows come newest first by this time. */
  lastTs: string
  matches: number
  /** The part types with at least one match, in the order prompt, reply, thinking, tool input, tool output, other. */
  kinds: KindCount[]
  /** Up to 4 tool names with the most matches. */
  tools: string[]
  /** The 2 newest matches, newest first. */
  top: TopMatch[]
  /** Every match and every session of the search, the same on each row. */
  totalMatches: number
  totalSessions: number
}

const str = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const num = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => {
    const parsed = Number(value ?? 0)
    return Number.isFinite(parsed) ? parsed : 0
  })
const topTuple = z.union([
  z.tuple([str, str, str, str, str, str]).transform(([ts, part_uid, role, part_type, tool_name, snippet]) => ({
    ts,
    part_uid,
    role,
    part_type,
    tool_name,
    snippet,
  })),
  z.object({ ts: str, part_uid: str, role: str, part_type: str, tool_name: str, snippet: str }),
])
const sessionHitSchema = z.object({
  session_id: z.string().min(1),
  root_session_id: str,
  project: str,
  host: str,
  harness: str,
  model: str,
  first_ts: str,
  last_ts: str,
  matches: num,
  tools: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? []),
  top: z
    .array(topTuple)
    .nullish()
    .transform((value) => value ?? []),
  total_matches: num,
  total_sessions: num,
})

/** Reads one `search_sessions.sql` row. `null` for a row without a session id. */
export function parseSessionHit(row: Readonly<Record<string, unknown>>): SessionHit | null {
  const parsed = sessionHitSchema.safeParse(row)
  if (!parsed.success) return null
  const hit = parsed.data
  const rootId = hit.root_session_id || hit.session_id
  const kinds: KindCount[] = []
  for (const [kind, column] of KIND_COLUMNS) {
    const count = num.parse(row[column])
    if (count > 0) kinds.push({ kind, count, text: kindCountText(kind, count) })
  }
  return {
    sessionId: hit.session_id,
    rootId,
    project: hit.project,
    host: hit.host,
    harness: hit.harness,
    model: hit.model,
    firstTs: hit.first_ts,
    lastTs: hit.last_ts,
    matches: hit.matches,
    kinds,
    tools: hit.tools.filter(Boolean),
    top: hit.top.map((match) => ({ ...match, session_id: hit.session_id, root_session_id: rootId })),
    totalMatches: hit.total_matches,
    totalSessions: hit.total_sessions,
  }
}

/** The session ids of the `open` param, in URL order, without repeats. */
export function openIds(open: string | undefined): string[] {
  return open ? [...new Set(open.split(',').filter(Boolean))] : []
}

/**
 * The `open` param after one row opens or closes. `undefined` when no row is open, so the key leaves the URL.
 * - An opened row goes to the end, so the URL keeps the order in which the reader opened the rows.
 */
export function setOpen(open: string | undefined, sessionId: string, isOpen: boolean): string | undefined {
  const ids = openIds(open).filter((id) => id !== sessionId)
  if (isOpen) ids.push(sessionId)
  return ids.length ? ids.join(',') : undefined
}

/** A queue that lets a fixed number of keys run at once, in the order they asked. {@link createLoadGate} */
export interface LoadGate {
  /** Calls `listener` after each change of the running keys. Returns the function that stops it. */
  subscribe: (listener: () => void) => () => void
  /** Puts `key` in the queue. Nothing happens when it runs or waits already. */
  request: (key: string) => void
  /** Takes `key` out: it finished, failed or left the page. The next key in the queue starts. */
  release: (key: string) => void
  /** True while `key` may run. */
  allows: (key: string) => boolean
}

/**
 * A gate for heavy requests that start together, for example the open session rows after "Open all" (25 rows, each one `search.sql` call).
 * - At most `max` keys run. The other keys wait in the order of their request and start when a running key is released.
 * - The page releases a key when its request settles or when its row closes, so a slow row never holds the queue after it leaves.
 */
export function createLoadGate(max: number): LoadGate {
  const running = new Set<string>()
  const waiting: string[] = []
  const listeners = new Set<() => void>()
  const changed = () => {
    while (running.size < max && waiting.length > 0) running.add(waiting.shift() as string)
    for (const listener of listeners) listener()
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    request: (key) => {
      if (running.has(key) || waiting.includes(key)) return
      waiting.push(key)
      changed()
    },
    release: (key) => {
      const index = waiting.indexOf(key)
      if (index >= 0) waiting.splice(index, 1)
      if (running.delete(key) || index >= 0) changed()
    },
    allows: (key) => running.has(key),
  }
}
