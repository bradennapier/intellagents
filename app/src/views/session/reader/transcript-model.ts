import { z } from 'zod'

/** Parts per transcript page. The reader asks `queries/session_transcript.sql` for one page at a time ({@link pageRange}). */
export const PAGE_SIZE = 200

/**
 * The `n_from` and `n_to` params of `queries/session_transcript.sql` and `queries/session_requests.sql` for the zero-based page `page`.
 * <agent>The transcript query reads its wide columns (text, tool input) only for this range, so never ask it for a whole node.</agent>
 */
export const pageRange = (page: number): { n_from: number; n_to: number } => ({
  n_from: page * PAGE_SIZE + 1,
  n_to: (page + 1) * PAGE_SIZE,
})

/**
 * The part count to page with after `queries/part_locate.sql` placed a link target.
 * - The located count and the target can be higher than the count the page knows: the session grew while the page was open, or the tree count is old.
 * - The loader refuses a page past the count ({@link pageCount}). A lower count leaves the jump with no page.
 */
export const totalForJump = (known: number, located: number, target: number): number => Math.max(known, located, target)

/** `part_type` values of `idb.parts`. */
export const PartType = {
  Text: 'text',
  Thinking: 'thinking',
  ToolCall: 'tool_call',
  ToolResult: 'tool_result',
  Image: 'image',
  Other: 'other',
  /** A Code Mode event that a `poll_events` attachment delivered (`stack/sql/mv/parts.sql`). The text is one `<event>` envelope. Role `tool`, tool name `Poll`. */
  Event: 'event',
  Hook: 'hook',
  /**
   * A history note (`stack/sql/mv/parts.sql`, docs/specs/app-shots): an edited file, a local command, an API error, a Codex compaction and other lines
   * of `stack/history-types.tsv`. Role `system`. `tool_input` holds the line type or subtype. The text can be empty. `NotePart` renders it.
   */
  Note: 'note',
} as const

/** `role` values of `idb.parts`. */
export const PartRole = {
  User: 'user',
  Assistant: 'assistant',
  Developer: 'developer',
  System: 'system',
  Tool: 'tool',
  Agent: 'agent',
} as const

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const count = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? 0)
const maybe = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? null)
const flag = z
  .unknown()
  .optional()
  .transform((value) => value === 1 || value === true || value === '1')

/** One row of `queries/session_transcript.sql`. A tool call carries its result (`result_*`). */
export const transcriptRowSchema = z.object({
  n: z.coerce.number(),
  total: count,
  ts: text,
  role: text,
  part_type: text,
  model: text,
  harness: text,
  text,
  text_chars: count,
  /** Lines of the full text, counted like {@link lineCount}. `text` can be cut, so count lines with this. */
  text_lines: count,
  thinking_encrypted: flag,
  encrypted_bytes: count,
  tool_call_id: text,
  tool_name: text,
  tool_input: text,
  tool_input_chars: count,
  /** The path of a `Write` call, read from the whole input: `tool_input` can be cut and then does not parse. Empty for other tools. */
  file_path: text,
  is_error: flag,
  part_uid: text,
  /** A tool result: the n of its call in this node, else 0. */
  call_n: count,
  /** A tool call: the n of its result, else 0. */
  result_n: count,
  result_uid: text,
  result_text: text,
  result_chars: count,
  /** Lines of the full result, counted like {@link lineCount}. */
  result_lines: count,
  result_error: flag,
  duration_ms: maybe,
  /** Claude Code telemetry: `'true'`, `'false'` or empty. */
  otel_success: text,
  shell_command: text,
  shell_head: text,
  exit_code: maybe,
  wall_ms: maybe,
})
export type TranscriptRow = z.infer<typeof transcriptRowSchema>

/** One row of `queries/session_requests.sql`: the tokens of one model request. */
export const requestRowSchema = z.object({
  ts: text,
  request_uid: text,
  request_id: text,
  model: text,
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count,
  cache_write_tokens: count,
  reasoning_tokens: count,
  fresh_tokens: count,
  context_tokens: count,
  cost_usd: maybe,
  first_n: count,
  /** Transcript parts before the request ends: its own parts are `first_n` to `parts_before`. */
  parts_before: count,
})
export type RequestRow = z.infer<typeof requestRowSchema>

/** Parses rows and drops any row that does not fit the schema. */
export function parseRows<T>(rows: readonly unknown[], schema: z.ZodType<T>): T[] {
  const out: T[] = []
  for (const row of rows) {
    const parsed = schema.safeParse(row)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

/** The zero-based page that holds part `n` (n starts at 1). */
export const pageOfN = (n: number): number => Math.max(0, Math.floor((n - 1) / PAGE_SIZE))

/** Pages for `total` parts. Always at least 1. */
export const pageCount = (total: number): number => Math.max(1, Math.ceil(total / PAGE_SIZE))

/** How a loaded page joins the window. */
export const WindowMode = {
  /** The page becomes the whole window (a jump or the pager). */
  Replace: 'replace',
  /** The page after the window. */
  Append: 'append',
  /** The page before the window. */
  Prepend: 'prepend',
} as const
export type WindowMode = (typeof WindowMode)[keyof typeof WindowMode]

/** The loaded, contiguous pages of one transcript node. `first` is -1 before the first load. */
export interface TranscriptWindow {
  first: number
  last: number
  rows: readonly TranscriptRow[]
}

export const EMPTY_WINDOW: TranscriptWindow = { first: -1, last: -1, rows: [] }

/**
 * The mode that brings page `page` on screen: append or prepend next to the window, else replace.
 * Null when the page is already loaded.
 */
export function modeFor(window: TranscriptWindow, page: number): WindowMode | null {
  if (window.first >= 0 && page >= window.first && page <= window.last) return null
  if (window.first >= 0 && page === window.last + 1) return WindowMode.Append
  if (window.first >= 0 && page === window.first - 1) return WindowMode.Prepend
  return WindowMode.Replace
}

/** The window after page `page` with `rows` joins it in `mode`. */
export function mergeWindow(
  window: TranscriptWindow,
  page: number,
  rows: readonly TranscriptRow[],
  mode: WindowMode,
): TranscriptWindow {
  if (mode === WindowMode.Append && window.first >= 0)
    return { first: window.first, last: page, rows: [...window.rows, ...rows] }
  if (mode === WindowMode.Prepend && window.first >= 0)
    return { first: page, last: window.last, rows: [...rows, ...window.rows] }
  return { first: page, last: page, rows }
}

/** The kind of one reader item. */
export const ItemKind = {
  /** A part with its own renderer. A tool call carries its result. */
  Part: 'part',
  /** A tool result whose call is on a page before the window: a short note with a jump to the call. */
  Stub: 'stub',
} as const
export type ItemKind = (typeof ItemKind)[keyof typeof ItemKind]

export interface ReaderItem {
  kind: ItemKind
  row: TranscriptRow
}

/**
 * The items of the loaded rows (the old `renderRows`, `explorer/public/reader.js:324`).
 * - A tool result whose call is loaded is not an item: the call card shows it.
 * - A tool result whose call is before the window is a {@link ItemKind.Stub}. Calls always come before their results, so the call is loaded when `call_n` is at least the first loaded n.
 */
export function buildItems(rows: readonly TranscriptRow[]): ReaderItem[] {
  const firstN = rows[0]?.n ?? 0
  const items: ReaderItem[] = []
  for (const row of rows) {
    if (row.part_type === PartType.ToolResult && row.call_n > 0) {
      if (row.call_n >= firstN) continue
      items.push({ kind: ItemKind.Stub, row })
    } else {
      items.push({ kind: ItemKind.Part, row })
    }
  }
  return items
}

/** Which side of the conversation a turn is on. */
export const TurnSide = {
  /** Prompts and the context text that comes with them. */
  User: 'user',
  /** Everything the agent did: replies, thinking, tool calls and results. */
  Agent: 'agent',
} as const
export type TurnSide = (typeof TurnSide)[keyof typeof TurnSide]

export interface Turn {
  /** The n of the first item in the render where the turn first showed. {@link keepTurnKeys} keeps it when the window grows at either end. */
  key: number
  side: TurnSide
  items: ReaderItem[]
}

/**
 * The sender of a mid-turn message (a Claude Code `queued_command` line, docs/specs/app-shots): `tool_input` of its parts is `queued:<origin>`.
 * - `stack/sql/mv/parts.sql` gives role `user` to {@link QueuedOrigin.Human} and {@link QueuedOrigin.TaskNotification}, else role `agent`.
 * - A newer Claude Code can add an origin. {@link queuedOriginOf} returns it as it is.
 */
export const QueuedOrigin = {
  /** The user typed it while the agent worked. */
  Human: 'human',
  /** A background task (a subagent or a shell command) ended. The text is a `<task-notification>` element. */
  TaskNotification: 'task-notification',
  /** A coordinator agent sent it. Role `agent`. */
  Coordinator: 'coordinator',
  /** Another agent of the team sent it. Role `agent`. */
  Peer: 'peer',
} as const
export type QueuedOrigin = (typeof QueuedOrigin)[keyof typeof QueuedOrigin]

const QUEUED_PREFIX = 'queued:'

/** The origin of a mid-turn message part, else null. A part type other than text, image and other is never one. */
export const queuedOriginOf = (row: Pick<TranscriptRow, 'tool_input' | 'part_type'>): string | null =>
  row.part_type !== PartType.ToolCall && row.tool_input.startsWith(QUEUED_PREFIX)
    ? row.tool_input.slice(QUEUED_PREFIX.length)
    : null

/**
 * The side of one item: a user text or image part is {@link TurnSide.User}, all else is the agent's.
 * - A mid-turn task notification is the agent's: it arrived during the agent's work, and a fixed side for each item keeps the keys of
 *   {@link keepTurnKeys} when "Load earlier" adds rows (docs/specs/app-shots D9). A note has role `system`, so it is the agent's too.
 */
export function sideOf(item: ReaderItem): TurnSide {
  const { row } = item
  if (
    item.kind === ItemKind.Part &&
    row.role === PartRole.User &&
    (row.part_type === PartType.Text || row.part_type === PartType.Image) &&
    queuedOriginOf(row) !== QueuedOrigin.TaskNotification
  )
    return TurnSide.User
  return TurnSide.Agent
}

/** Groups items into turns: a new turn starts where the side changes (agent-inspector `turn-row` layout). */
export function groupTurns(items: readonly ReaderItem[]): Turn[] {
  const turns: Turn[] = []
  for (const item of items) {
    const side = sideOf(item)
    const current = turns.at(-1)
    if (current && current.side === side) current.items.push(item)
    else turns.push({ key: item.row.n, side, items: [item] })
  }
  return turns
}

/**
 * Gives each turn the key that it had in the previous render, so that "Load earlier" never remounts a turn and closes its cards.
 * - "Load earlier" can add parts to the front of the first turn, which changes its first n.
 * - A turn that holds an item of a previous turn takes that turn's key. Other turns keep the n of their first item.
 * - Returns the turn key of each item n. Pass it to the next call.
 */
export function keepTurnKeys(turns: Turn[], previous: ReadonlyMap<number, number>): Map<number, number> {
  const next = new Map<number, number>()
  for (const turn of turns) {
    const kept = turn.items.find((item) => previous.has(item.row.n))
    if (kept) turn.key = previous.get(kept.row.n)!
    for (const item of turn.items) next.set(item.row.n, turn.key)
  }
  return next
}

/**
 * The model request that wrote part `n`, or null (the old `requestFor`).
 * `requests` is sorted by `parts_before`; a request owns parts `first_n` to `parts_before`.
 */
export function requestFor(requests: readonly RequestRow[], n: number): RequestRow | null {
  let lo = 0
  let hi = requests.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (requests[mid]!.parts_before < n) lo = mid + 1
    else hi = mid
  }
  const request = requests[lo]
  return request && request.first_n <= n ? request : null
}

/** Adds new request rows to a sorted list, once each. */
export function mergeRequests(current: readonly RequestRow[], added: readonly RequestRow[]): RequestRow[] {
  const key = (row: RequestRow) => `${row.request_uid}:${row.parts_before}`
  const seen = new Set(current.map(key))
  const out = [...current]
  for (const row of added) {
    if (seen.has(key(row))) continue
    seen.add(key(row))
    out.push(row)
  }
  return out.sort((a, b) => a.parts_before - b.parts_before)
}

/** One row of `queries/session_search.sql`. `target_n` is where the transcript shows the match. */
export interface SearchHit {
  target_n: number
}

/**
 * The next server match outside the loaded window when the loaded matches run out (the old `step`, `reader.js:771`).
 * - `lo` and `hi` are the first and last loaded n. `dir` is 1 (next) or -1 (previous).
 * - It wraps around: past the last match it returns the first one, with `wrapped` true.
 */
export function nextHitOutside(
  hits: readonly SearchHit[],
  lo: number,
  hi: number,
  dir: 1 | -1,
): { hit: SearchHit; wrapped: boolean } | null {
  const forward = dir > 0
  const direct = forward ? hits.find((hit) => hit.target_n > hi) : hits.findLast((hit) => hit.target_n < lo)
  if (direct) return { hit: direct, wrapped: false }
  const wrapped = forward ? hits.find((hit) => hit.target_n < lo) : hits.findLast((hit) => hit.target_n > hi)
  return wrapped ? { hit: wrapped, wrapped: true } : null
}

/** Line count of a text; a final newline does not add a line. */
export const lineCount = (value: string): number => (value ? value.replace(/\n$/, '').split('\n').length : 0)

/** `/home/<user>` and `/Users/<user>` as `~`. */
export const tildePath = (value: unknown): string => String(value ?? '').replace(/^\/(home|Users)\/[^/]+/, '~')

/** Parses a JSON object, or null. */
export function parseObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * What injected a text part that no person typed (reader audit R3). The reader shows each one as one closed line with this label, and keeps the prompt look for typed prompts.
 * <agent>The tests in `reader-logic.test.ts` pin the prefixes. A new harness wrapper goes into {@link injectedKind}, not into the renderer.</agent>
 */
export const InjectedKind = {
  /** The body of a skill that the harness loaded ("Base directory for this skill: …"). Label "Skill text". */
  Skill: 'skill',
  /** The context of a slash command (`<command-message>`, `<local-command-stdout>`, "Caveat: …"). Label "Command context". */
  Command: 'command',
  /** Developer and system parts, and user text that a harness wraps in markup, `# AGENTS.md` or "[Workflow harness …]" (the task that a workflow gives its agent). Label "System message". */
  System: 'system',
} as const
export type InjectedKind = (typeof InjectedKind)[keyof typeof InjectedKind]

const KNOWN_PART_TYPES: ReadonlySet<string> = new Set(Object.values(PartType))

/**
 * The label of a part whose recorded `part_type` the reader has no renderer for, or null for a type of {@link PartType}.
 * - The recorded type stands ahead of the role: a `system_call` part with the role `system` shows as "System call", never as the "System message" of its role.
 * - The label is the type in sentence case with spaces: `system_call` gives "System call".
 * <agent>A new part type shows with its own name here until it gets a renderer in `parts.tsx` `PartView` and a value in {@link PartType}.</agent>
 */
export function recordedTypeLabel(row: Pick<TranscriptRow, 'part_type'>): string | null {
  if (KNOWN_PART_TYPES.has(row.part_type)) return null
  const words = row.part_type
    .replace(/[_\-\s]+/g, ' ')
    .trim()
    .toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null
}

/** The {@link InjectedKind} of a text part, or null for a prompt that a person typed and for every agent part. */
export function injectedKind(row: TranscriptRow): InjectedKind | null {
  if (row.role === PartRole.Developer || row.role === PartRole.System) return InjectedKind.System
  if (row.role !== PartRole.User) return null
  if (/^\s*Base directory for this skill:/.test(row.text)) return InjectedKind.Skill
  if (/^\s*(<command-|<local-command-|Caveat: )/.test(row.text)) return InjectedKind.Command
  if (/^\s*(<|# AGENTS\.md|\[Workflow harness)/.test(row.text)) return InjectedKind.System
  return null
}

const roleLabels = new Map<string, string>([
  [PartRole.User, 'Prompt'],
  [PartRole.Assistant, 'Reply'],
  [PartRole.Developer, 'Developer message'],
  [PartRole.System, 'System message'],
  [PartRole.Tool, 'Tool message'],
  [PartRole.Agent, 'Agent message'],
])

/** Preserve the provider's recorded event type when it has no dedicated renderer. */
export function textEventLabel({ role, part_type }: Pick<TranscriptRow, 'role' | 'part_type'>): string {
  const words = (value: string) =>
    value
      .trim()
      .replace(/[_-]+/g, ' ')
      .replace(/^./u, (letter) => letter.toUpperCase())
  if (part_type === PartType.Other) return role === PartRole.Agent ? 'Agent message' : 'Other event'
  if (part_type && part_type !== PartType.Text) return words(part_type) || 'Transcript event'
  return roleLabels.get(role) ?? (words(role) || 'Transcript event')
}

/** The first prompt after a Claude Code compaction starts with this text. */
const COMPACTION_SUMMARY = /^\s*This session is being continued from a previous conversation/

/** True for the user part that continues a session after a compaction. The reader draws it as a divider between turns. */
export const isCompaction = (row: TranscriptRow): boolean =>
  row.role === PartRole.User && row.part_type === PartType.Text && COMPACTION_SUMMARY.test(row.text)

/** True for a reply or other text part with no text and no encrypted payload. The reader hides it (reader audit R3). */
export const isEmptyText = (row: TranscriptRow): boolean =>
  row.role !== PartRole.User &&
  (row.part_type === PartType.Text || row.part_type === PartType.Other) &&
  row.text_chars === 0 &&
  !row.text &&
  !row.thinking_encrypted

/**
 * The match to make current for a `?part=` link with `q` (trace F3, review B M2): the first match whose part is `target`, else -1.
 * - `parts` holds the part number of each match in page order. Inside a joined thinking row, that is the number of the inner part, not of the row.
 */
export const targetMatchIndex = (parts: readonly number[], target: number): number => parts.indexOf(target)

/**
 * The scroll that brings a match into view, in px, or 0 when it is already in view below the sticky bars.
 * - `covered` is the height of the sticky bars at the top; `viewport` is the window height. A match out of view lands in the top third of the free area.
 */
export function matchScroll(top: number, bottom: number, covered: number, viewport: number): number {
  if (top >= covered && bottom <= viewport) return 0
  return top - covered - (viewport - covered) / 3
}

/** The scroll that brings a target back to its wanted top, in px, or 0 for a drift of 2 px or less (a sub-pixel drift must not shake the page). */
export const settleDrift = (top: number, wanted: number): number => (Math.abs(top - wanted) > 2 ? top - wanted : 0)

/* ---------- Claude Code Code Mode ---------- */

/**
 * Tool names of Claude Code Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`): the model writes JavaScript and Claude Code runs it.
 * <agent>
 * - The record format is in the U18 unit file; {@link codeRuns} groups the parts of one piece of code. The UI says "Code", "Code run" and "Poll", never "REPL", "eval" or "nonce".
 * </agent>
 */
export const CodeTool = {
  /** The model's call that hands over the code. A `toolu_` id; its result is "(dispatched #N)" or the result itself. Also the name of a code error line (id {@link CodeCallId.ErrorPrefix}). */
  Repl: 'REPL',
  /** The model waits for code events. Its result text holds the events. */
  Poll: 'Poll',
  /** A skill load. When the code calls it, the skill body arrives as an injected user text part. */
  Skill: 'Skill',
} as const

/** Tool call id prefixes of the parts that the code makes. */
export const CodeCallId = {
  /** A tool call that the code made (a virtual line). */
  InnerPrefix: 'repl_',
  /** An error of the code (a virtual `REPL` call with input `{}`). */
  ErrorPrefix: 'repl-error-',
} as const

/** One top-level `<event>` element of a Poll result or an `event` part. */
export interface CodeEvent {
  kind: string
  /** The code run number (`eval`), or null when the attribute is missing. */
  run: number | null
  ms: number | null
  status: string
  at: string
  /** The `<result>` body as plain text (entities decoded), or null. */
  result: string | null
  /** The `<error>` body as plain text (entities decoded), or null. */
  error: string | null
  /** False when the text ends before `</event>` (the server cut it). */
  complete: boolean
}

/** Elements at the top level of a delivery that are never events. */
const SKIPPED_ELEMENTS: ReadonlySet<string> = new Set(['system', 'tools-used-before-summary'])

const decodeEntities = (value: string): string =>
  value.replace(
    /&(lt|gt|quot|apos|#39|amp);/g,
    (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", amp: '&' })[name] ?? '',
  )

/** The end of the element whose start tag ends at `from`, counting nested elements with the same name, or null when the text ends first. */
function elementEnd(text: string, name: string, from: number): { bodyEnd: number; end: number } | null {
  const tags = new RegExp(`<(/?)${name}\\b[^>]*>`, 'g')
  tags.lastIndex = from
  let depth = 1
  for (let match = tags.exec(text); match; match = tags.exec(text)) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return { bodyEnd: match.index, end: tags.lastIndex }
  }
  return null
}

const attr = (attrs: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? ''

/**
 * Every top-level `<event>` element of a Poll result or of an `event` part.
 * - Skips the `<system>` line and the `<tools-used-before-summary>` element. An event body can quote event text: only top-level elements count.
 * - The text is data: the caller renders the bodies as text, never as HTML.
 */
export function parseEvents(text: string): CodeEvent[] {
  const events: CodeEvent[] = []
  const starts = /<([a-z][\w-]*)\b([^>]*)>/g
  for (let match = starts.exec(text); match; match = starts.exec(text)) {
    const [, name = '', attrs = ''] = match
    const close = elementEnd(text, name, starts.lastIndex)
    if (name === 'event') {
      const body = text.slice(starts.lastIndex, close ? close.bodyEnd : text.length)
      const inner = /^\s*<(result|error)>([\s\S]*?)(?:<\/\1>\s*)?$/.exec(body)
      const ms = Number.parseFloat(attr(attrs, 'ms'))
      const run = Number.parseInt(attr(attrs, 'eval'), 10)
      events.push({
        kind: attr(attrs, 'kind'),
        run: Number.isFinite(run) ? run : null,
        ms: Number.isFinite(ms) ? ms : null,
        status: attr(attrs, 'status'),
        at: attr(attrs, 'at'),
        result: inner?.[1] === 'result' ? decodeEntities(inner[2] ?? '') : null,
        error: inner?.[1] === 'error' ? decodeEntities(inner[2] ?? '') : null,
        complete: Boolean(close),
      })
    } else if (!SKIPPED_ELEMENTS.has(name) && !close) continue
    if (!close) break
    starts.lastIndex = close.end
  }
  return events
}

/** A text that holds code events, and where its full text loads from (`part_text.sql`). */
export interface EventSource {
  /** The part that holds the text: a Poll call (its result) or an `event` part. */
  n: number
  uid: string
  text: string
  chars: number
}

/** The parts of one piece of code that Code Mode ran. {@link codeRuns} builds it. */
export interface CodeRun {
  /** The model's `REPL` call. Its input is `{code, description}`. */
  call: TranscriptRow
  /** The run number from "(dispatched #N)", or null when the result is not a dispatch text. */
  number: number | null
  /** The call result when it is not a dispatch text: then it is the result of the run. */
  direct: { text: string; error: boolean } | null
  /** Tool calls that the code made, in file order. Each carries its result. */
  calls: TranscriptRow[]
  /** Code error lines (`REPL` calls with a {@link CodeCallId.ErrorPrefix} id). Each carries its error text as its result. */
  errors: TranscriptRow[]
  /** Skill bodies that a `Skill` call of the code loaded. */
  skills: TranscriptRow[]
  /** The event with this run's number, or null when no event is on this page. */
  event: CodeEvent | null
  /** Where {@link CodeRun.event} came from. */
  eventSource: EventSource | null
  /** `event` parts that belong to this run; they show only inside its card. */
  eventParts: TranscriptRow[]
}

/** The code runs of loaded rows. */
export interface CodeRuns {
  /** Each run by the n of its `REPL` call. */
  byCall: ReadonlyMap<number, CodeRun>
  /** The n of each part that shows only inside a code card, with the n of that card's call. */
  owner: ReadonlyMap<number, number>
  /** Inner parts (tool calls of code, code errors, events) whose code call is not in the loaded rows. They show in the main flow with a "from code" chip. */
  orphans: ReadonlySet<number>
}

/**
 * The texts of a run's code error lines that `shown` does not hold yet. The code card lists them under its result.
 * - A run can have a result event and a code error line with another text (run #2 of session b5f0fd70: the event says "The script did not run …", the line says "Nothing ran …"). Each text must be on the page, so find reaches it (review C1).
 */
export const extraCodeErrors = (run: CodeRun, shown: string): string[] =>
  run.errors.map((row) => row.result_text ?? '').filter((text) => text !== '' && !shown.includes(text))

/** True for a tool call that hands code to Code Mode. */
export const isCodeCall = (row: TranscriptRow): boolean =>
  row.part_type === PartType.ToolCall &&
  row.tool_name === CodeTool.Repl &&
  !row.tool_call_id.startsWith(CodeCallId.ErrorPrefix)

/** True for a tool call that code made, or a code error line. */
export const isInnerCall = (row: TranscriptRow): boolean =>
  row.part_type === PartType.ToolCall &&
  (row.tool_call_id.startsWith(CodeCallId.InnerPrefix) || row.tool_call_id.startsWith(CodeCallId.ErrorPrefix))

/** True for a Poll call: the model waits for code events. */
export const isPollCall = (row: TranscriptRow): boolean =>
  row.part_type === PartType.ToolCall && row.tool_name === CodeTool.Poll

const DISPATCH = /^\(dispatched #(\d+)\)\s*$/

/** The events of a Poll call's result, or [] when the call has no result here. */
export const pollEvents = (row: TranscriptRow): CodeEvent[] => (row.result_n ? parseEvents(row.result_text) : [])

/**
 * Groups the parts of each piece of code (U18).
 * - An inner part (a tool call of the code or a code error) belongs to the run of the latest dispatch line before it. Runs that overlap in time (code in the background) can break this rule: accepted.
 * - An event belongs to the run with its number, from a Poll result or an `event` part. The first one in file order wins.
 * - A skill body after a dispatch line and before the next real assistant part belongs to that run when the run has a `Skill` call.
 * - Only the loaded rows count: a run that crosses a page boundary shows what the page has.
 * <agent>
 * - The dispatch line is the `REPL` call's result (`result_n`). session_transcript.sql blanks a result row's text when its call is in the node, so read the dispatch text from the call's `result_text`.
 * - Poll calls stay in the flow (a real action of the model); only their events attach here.
 * </agent>
 */
export function codeRuns(rows: readonly TranscriptRow[]): CodeRuns {
  const byCall = new Map<number, CodeRun>()
  const byNumber = new Map<number, CodeRun>()
  const dispatchAt = new Map<number, CodeRun>()
  const owner = new Map<number, number>()
  const orphans = new Set<number>()
  for (const row of rows) {
    if (!isCodeCall(row)) continue
    const dispatched = row.result_n && !row.result_error ? DISPATCH.exec(row.result_text) : null
    const number = dispatched ? Number(dispatched[1]) : null
    const run: CodeRun = {
      call: row,
      number,
      direct: row.result_n && !dispatched ? { text: row.result_text, error: row.result_error } : null,
      calls: [],
      errors: [],
      skills: [],
      event: null,
      eventSource: null,
      eventParts: [],
    }
    byCall.set(row.n, run)
    if (number !== null) {
      byNumber.set(number, run)
      dispatchAt.set(row.result_n, run)
    }
  }
  const attachEvents = (events: readonly CodeEvent[], source: EventSource): CodeRun[] => {
    const found: CodeRun[] = []
    for (const event of events) {
      const run = event.run === null ? undefined : byNumber.get(event.run)
      if (!run) continue
      found.push(run)
      if (!run.event) {
        run.event = event
        run.eventSource = source
      }
    }
    return found
  }
  let current: CodeRun | null = null
  let skillRun: CodeRun | null = null
  const skillTexts: { row: TranscriptRow; run: CodeRun }[] = []
  for (const row of rows) {
    const dispatch = dispatchAt.get(row.n)
    if (dispatch) {
      current = dispatch
      skillRun = dispatch
      continue
    }
    if (isInnerCall(row)) {
      if (!current) orphans.add(row.n)
      else {
        ;(row.tool_call_id.startsWith(CodeCallId.ErrorPrefix) ? current.errors : current.calls).push(row)
        owner.set(row.n, current.call.n)
      }
      continue
    }
    if (row.part_type === PartType.Event) {
      const runs = attachEvents(parseEvents(row.text), {
        n: row.n,
        uid: row.part_uid,
        text: row.text,
        chars: row.text_chars,
      })
      if (runs[0]) {
        runs[0].eventParts.push(row)
        owner.set(row.n, runs[0].call.n)
      } else orphans.add(row.n)
      continue
    }
    if (isPollCall(row))
      attachEvents(pollEvents(row), { n: row.n, uid: row.result_uid, text: row.result_text, chars: row.result_chars })
    if (skillRun && row.part_type === PartType.Text && injectedKind(row) === InjectedKind.Skill)
      skillTexts.push({ row, run: skillRun })
    else if (row.role === PartRole.Assistant) skillRun = null
  }
  for (const { row, run } of skillTexts) {
    if (!run.calls.some((call) => call.tool_name === CodeTool.Skill)) continue
    run.skills.push(row)
    owner.set(row.n, run.call.n)
  }
  return { byCall, owner, orphans }
}

/** The tool names of a run's calls, once each, in first-call order. */
export const codeToolNames = (run: CodeRun): string[] => [...new Set(run.calls.map((call) => call.tool_name))]

/** True when the run failed: an error event, a code error line, or a call result that is an error. */
export const codeFailed = (run: CodeRun): boolean =>
  (run.event !== null && run.event.error !== null) || run.errors.length > 0 || Boolean(run.direct?.error)

/** True when nothing on the loaded pages tells how the run ended. */
export const codeUnfinished = (run: CodeRun): boolean => !run.event && !run.direct && run.errors.length === 0
