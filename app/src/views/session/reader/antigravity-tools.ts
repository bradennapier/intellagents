/**
 * @packageDocumentation The tool calls of Antigravity (agy) in the shapes of the reader's existing cards.
 * - agy names its tools and their arguments in its own way (`run_command` with `CommandLine`, `read_file` with `Path`), and each result
 *   starts with `Created At:` and `Completed At:` lines. These functions add the keys that the cards read and give the text to show.
 * - The recorded input and result stay as they are: the Raw view, copy and find use them.
 * <agent>Every caller gates on `row.harness === Harness.antigravity` (`parts.tsx` `ToolCard`). The tool and argument names come from
 * agy 1.5.25 transcripts of 2026-12-06 (spec antigravity-capture, E24). A new agy tool falls back to `AgyCard.Other`.</agent>
 */
import { Harness } from '../../../gallery/format'
import type { TranscriptRow } from './transcript-model'

/** The agy tool names with a card of their own. */
export const AgyTool = {
  RunCommand: 'run_command',
  ReadFile: 'read_file',
  WriteFile: 'write_file',
  EditFile: 'edit_file',
  /** The live step list of a plan, like Claude Code's `TodoWrite`. */
  UpdateSteps: 'update_steps',
  /** Starts a subagent conversation. Its result names the child, and `spawnStepIndex` links the child to this call. */
  InvokeSubagent: 'invoke_subagent',
  /** A message to another conversation, for example a subagent's report to its parent. */
  SendMessage: 'send_message',
  SearchWeb: 'search_web',
  /** Makes an image. The result line names the file in `media`, so the collector stores it (`antigravity-media`). */
  GenerateImage: 'generate_image',
} as const
export type AgyTool = (typeof AgyTool)[keyof typeof AgyTool]

/** The card that shows an agy tool call. */
export const AgyCard = {
  Shell: 'shell',
  Read: 'read',
  Write: 'write',
  Edit: 'edit',
  Steps: 'steps',
  Subagent: 'subagent',
  Message: 'message',
  WebSearch: 'web-search',
  Image: 'image',
  /** A direct MCP call, named `mcp_<server id>_<tool>`. The server ID can hold `_`, so the name is not split. */
  Mcp: 'mcp',
  /** Any other tool: the generic card. */
  Other: 'other',
} as const
export type AgyCard = (typeof AgyCard)[keyof typeof AgyCard]

const CARD_OF: Readonly<Record<string, AgyCard>> = {
  [AgyTool.RunCommand]: AgyCard.Shell,
  [AgyTool.ReadFile]: AgyCard.Read,
  [AgyTool.WriteFile]: AgyCard.Write,
  [AgyTool.EditFile]: AgyCard.Edit,
  [AgyTool.UpdateSteps]: AgyCard.Steps,
  [AgyTool.InvokeSubagent]: AgyCard.Subagent,
  [AgyTool.SendMessage]: AgyCard.Message,
  [AgyTool.SearchWeb]: AgyCard.WebSearch,
  [AgyTool.GenerateImage]: AgyCard.Image,
}

/** The prefix of a direct agy MCP tool name: one underscore, not the two of Claude Code. */
const AGY_MCP_PREFIX = 'mcp_'

export const agyCardOf = (name: string): AgyCard =>
  CARD_OF[name] ?? (name.startsWith(AGY_MCP_PREFIX) ? AgyCard.Mcp : AgyCard.Other)

export const isAgyRow = (row: Pick<TranscriptRow, 'harness'>): boolean => row.harness === Harness.antigravity

/** The step status of `update_steps` and its `TodoCard` status. `failed` and `skipped` have their own labels in `TodoCard`. */
const STEP_STATUS: Readonly<Record<string, string>> = { done: 'completed' }

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/**
 * The decoded input of an agy call plus the keys that its card reads. The recorded keys stay.
 * - `description` is agy's own summary of the call (`toolSummary`), or the subagent role.
 */
export function agyInput(name: string, input: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!input) return input
  const added: Record<string, unknown> = {
    command: text(input.CommandLine),
    description: text(input.toolSummary) ?? text(input.Role),
    file_path: text(input.Path),
    content: text(input.Content),
    old_string: text(input.Target),
    new_string: text(input.Replacement),
    prompt: text(input.Prompt),
    subagent_type: text(input.TypeName),
  }
  if (name === AgyTool.UpdateSteps && Array.isArray(input.steps))
    added.todos = input.steps.map((step: unknown) => {
      const record = step && typeof step === 'object' ? (step as Record<string, unknown>) : {}
      const status = text(record.status) ?? ''
      return { content: text(record.title) ?? '', status: STEP_STATUS[status] ?? status }
    })
  const defined = Object.fromEntries(
    Object.entries(added).filter(([key, value]) => value !== undefined && !(key in input)),
  )
  return { ...input, ...defined }
}

/** The `Created At:` and `Completed At:` lines at the start of every agy tool result. */
const RESULT_HEADER = /^Created At: ([^\n]*)\r?\nCompleted At: ([^\n]*)\r?\n/
const EXIT_LINE = /^Command exited with code (-?\d+)\.[ \t]*(?:\r?\n|$)(?:\r?\nCommand output:[ \t]*(?:\r?\n|$))?/
const SHOWING_LINES = /^Showing lines \d+-\d+ of \d+[ \t]*\r?\n/
const READ_LINE = /^(\d+): /gm

/** The times of the result header, as epoch ms, or null. */
export function agyResultTimes(result: string): { start: number; end: number } | null {
  const match = RESULT_HEADER.exec(result)
  if (!match) return null
  const start = Date.parse(match[1] ?? '')
  const end = Date.parse(match[2] ?? '')
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null
}

/** The exit code of a `run_command` result, or null. */
export function agyExitCode(result: string): number | null {
  const match = EXIT_LINE.exec(result.replace(RESULT_HEADER, ''))
  return match ? Number(match[1]) : null
}

/** What a card shows of a result: the text without the header, and lines that go under "Execution details". */
export interface AgyResultText {
  details: string
  output: string
}

/**
 * The result text that a card shows in its Formatted view.
 * - The header goes. `run_command`: the exit line goes to `details`, and the output follows `Command output:`.
 * - `read_file`: the `Showing lines` line goes, and each `N: ` prefix becomes `N\t`, the prefix that the line number gutter reads.
 */
export function agyResultText(name: string, result: string): AgyResultText {
  const body = result.replace(RESULT_HEADER, '')
  if (name === AgyTool.RunCommand) {
    const exit = EXIT_LINE.exec(body)
    return exit
      ? { details: exit[0].split('\n')[0]?.trim() ?? '', output: body.slice(exit[0].length) }
      : { details: '', output: body }
  }
  if (name === AgyTool.ReadFile && SHOWING_LINES.test(body))
    return { details: '', output: body.replace(SHOWING_LINES, '').replace(READ_LINE, '$1\t') }
  return { details: '', output: body }
}

const displays = new Map<string, (text: string) => AgyResultText>()

/** One stable display function per tool name, so a memo that depends on it does not run again on each render. */
export function agyDisplay(name: string): (text: string) => AgyResultText {
  let display = displays.get(name)
  if (!display) {
    display = (result: string) => agyResultText(name, result)
    displays.set(name, display)
  }
  return display
}

/** The number of file lines in a `read_file` result: the lines after the header and the `Showing lines` line. */
export function agyReadLines(result: { text: string; lines: number }): number {
  const body = result.text.replace(RESULT_HEADER, '')
  const header = result.text.length - body.length > 0 ? 2 : 0
  return Math.max(0, result.lines - header - (SHOWING_LINES.test(body) ? 1 : 0))
}

const PATH_IN_INPUT = /"Path"\s*:\s*"((?:[^"\\]|\\.)*)"/

/**
 * The row of an agy call with the facts that the cards read from query columns: the exit code, the run time and the file path.
 * - The query fills these columns for Claude Code and Codex only (`queries/session_transcript.sql`).
 * - `file_path` also comes from the start of a cut input, so `WriteCard` knows the file before the full input loads.
 */
export function agyRow(row: TranscriptRow): TranscriptRow {
  if (!isAgyRow(row)) return row
  const times = row.result_n ? agyResultTimes(row.result_text) : null
  const exit = row.result_n && row.tool_name === AgyTool.RunCommand ? agyExitCode(row.result_text) : null
  let path = row.file_path
  if (!path) {
    const match = PATH_IN_INPUT.exec(row.tool_input)
    try {
      path = match ? (JSON.parse(`"${match[1]}"`) as string) : ''
    } catch {
      path = ''
    }
  }
  return {
    ...row,
    exit_code: row.exit_code ?? exit,
    wall_ms: row.wall_ms ?? (times ? Math.max(0, times.end - times.start) : null),
    file_path: path,
  }
}
