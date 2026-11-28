import { formatNumber } from '../../data/format'
import type { SessionLabel } from '../../data/session-label'
import { escapeRegExp, partKindText, type SnippetPiece } from '../../views/search/search-model'

/** Characters of context that a snippet keeps before its first match. About 1 line at 360 px, so a 2-line clamp always shows the match. */
export const SNIPPET_LEAD = 40
/** Snippets in one session result. `command_search.sql` returns at most 2 parts per top-level session (`LIMIT 2 BY`). */
export const SNIPPETS_PER_SESSION = 2
/** Session results in the transcript group. `command_search.sql` pages 16 parts, so at least 8 sessions. */
export const MATCH_SESSION_LIMIT = 8

const spaces = (value: string) => value.replace(/\s+/g, ' ').trim()

const ASCII_ALNUM = /[A-Za-z0-9]/
const ASCII_LETTER = /[A-Za-z]/
const ASCII_UPPER = /[A-Z]/
const ASCII_LOWER_OR_DIGIT = /[a-z0-9]/

/**
 * True when the occurrence of `needle` at `index` of `text` starts a word, by the rule of `queries/command_search.sql`:
 * - at the text start, or after a character that is not an ASCII letter or digit (any case);
 * - at a camelCase boundary: an uppercase first letter after a lowercase letter or a digit ("Order|Refund|Request"). Only for a needle that starts with a letter;
 * - anywhere, for a needle that starts with another character ("-x", "/path").
 *
 * <agent>Keep this in step with the three `format()` templates of `queries/command_search.sql`. `palette-model.test.ts` runs both on the same strings.</agent>
 */
export function isWordStart(text: string, index: number, needle: string): boolean {
  const first = needle[0] ?? ''
  if (!ASCII_ALNUM.test(first) || index === 0) return true
  const before = text[index - 1] ?? ''
  if (!ASCII_ALNUM.test(before)) return true
  return ASCII_LETTER.test(first) && ASCII_LOWER_OR_DIGIT.test(before) && ASCII_UPPER.test(text[index] ?? '')
}

/** The case-insensitive occurrences of `needle` in `text` that start a word ({@link isWordStart}). */
function wordStarts(text: string, needle: string): { index: number; length: number }[] {
  if (!needle || !text) return []
  /** Steps one character after each hit, not past it: an overlapping later occurrence can be the word start ("ana" in "banAna", as the SQL rule finds it). */
  const pattern = new RegExp(escapeRegExp(needle), 'giu')
  const found: { index: number; length: number }[] = []
  for (let hit = pattern.exec(text); hit; hit = pattern.exec(text)) {
    if (isWordStart(text, hit.index, needle)) found.push({ index: hit.index, length: hit[0].length })
    pattern.lastIndex = hit.index + 1
  }
  return found
}

/** Splits `text` so that only the word-start occurrences of `needle` are matches. The palette marks these; the Search page marks every occurrence. */
export function wordStartPieces(text: string, needle: string): SnippetPiece[] {
  const word = spaces(needle)
  const pieces: SnippetPiece[] = []
  let last = 0
  for (const { index, length } of wordStarts(text, word)) {
    if (index < last) continue
    if (index > last) pieces.push({ text: text.slice(last, index), match: false })
    pieces.push({ text: text.slice(index, index + length), match: true })
    last = index + length
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false })
  return pieces
}

/**
 * Cuts a snippet so that its first word-start match of `needle` is at most `lead` characters from the start.
 * - The server snippet starts up to 60 characters before the match, so a 2-line clamp at 360 px can hide it.
 * - Only the text before the match is cut, at a word start. The end stays for the CSS clamp.
 * - Spaces collapse: the palette shows prose, not layout. A leading "…" marks cut text.
 */
export function cutAroundMatch(snippet: string, needle: string, lead = SNIPPET_LEAD): string {
  const flat = spaces(snippet)
  const word = spaces(needle)
  const body = flat.startsWith('…') ? flat.slice(1) : flat
  const index = wordStarts(body, word)[0]?.index
  if (index === undefined || index <= lead) return flat
  let start = index - lead
  const space = body.indexOf(' ', start)
  if (space !== -1 && space < index) start = space + 1
  return `…${body.slice(start)}`
}

/** The fields of a `command_search.sql` row that the palette groups and names. */
export interface MatchRowFields {
  session_id: string
  root_session_id: string
  part_type: string
  role: string
  tool_name: string
}

/** The matches of one top-level session, in the order of the rows. */
export interface SessionMatches<T> {
  rootId: string
  matches: T[]
}

/** Groups rows by top-level session. A session takes the place of its first row. */
export function groupBySession<T extends Pick<MatchRowFields, 'session_id' | 'root_session_id'>>(
  rows: readonly T[],
): SessionMatches<T>[] {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const rootId = row.root_session_id || row.session_id
    const list = groups.get(rootId)
    if (list) list.push(row)
    else groups.set(rootId, [row])
  }
  return [...groups].map(([rootId, matches]) => ({ rootId, matches }))
}

/**
 * The muted lead of a snippet: what the part is, and the subagent it is in.
 * "Tool input: Bash", "Reply in subagent “Review the diff”", "Prompt in a subagent (Explore)".
 */
export function matchKind(row: MatchRowFields, label: SessionLabel | undefined): string {
  const kind = partKindText(row)
  const sub = row.root_session_id !== '' && row.session_id !== row.root_session_id
  if (!sub) return kind
  if (label?.subagent?.description) return `${kind} in subagent “${label.subagent.description}”`
  return label?.subagent?.type ? `${kind} in a subagent (${label.subagent.type})` : `${kind} in a subagent`
}

/**
 * The quiet facts line of a result: at most 1 ticket (with "+N" for the others), the project, and the branch or worktree.
 * - Empty values drop out. The project drops out when it equals the place.
 * - The time follows as a `<time>` (`ResultFacts` `time`), so it is not in this list.
 */
export function factsLine(input: { tickets: readonly string[]; project: string; place: string }): string[] {
  const [ticket, ...others] = input.tickets
  return [
    ticket ? (others.length ? `${ticket} +${others.length}` : ticket) : '',
    input.project === input.place ? '' : input.project,
    input.place,
  ].filter(Boolean)
}

/** The text of the "more" link. `hidden` is undefined when the count is not known. */
export function moreText(hidden: number | undefined): string {
  if (hidden === undefined) return 'More matches in this session or its subagents'
  return `${formatNumber(hidden)} more ${hidden === 1 ? 'match' : 'matches'} in this session or its subagents`
}
