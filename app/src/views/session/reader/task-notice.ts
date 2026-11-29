/**
 * @packageDocumentation The `<task-notification>` text that Claude Code adds as a user message when a background task ends: a shell command, a Workflow run or an agent.
 * <agent>The reader shows a parsed notice as one card (`parts.tsx` `TaskNoticePart`). The transcript cuts a text at 4,000 characters, so a notice can end inside its `<result>`: {@link parseTaskNotice} keeps the part that it has and sets `resultCut`.</agent>
 */

/** The kind of background task that a notice reports, from its summary sentence. */
export const TaskKind = {
  /** A shell command that ran in the background: "Background command "…" completed (exit code 0)". */
  Command: 'command',
  /** A Workflow run: "Dynamic workflow "…" completed", "Background workflow "…" stopped". */
  Workflow: 'workflow',
  /** A subagent that ran in the background: "Agent "…" finished". */
  Agent: 'agent',
  /** A notice about several tasks, or a summary that names no kind. */
  Other: 'other',
} as const
export type TaskKind = (typeof TaskKind)[keyof typeof TaskKind]

/** The `<status>` values of a notice. Another value shows as it is. */
export const TaskStatus = {
  Completed: 'completed',
  /** The task ended without a completion record, for example a run that the user stopped. */
  Stopped: 'stopped',
  /** The card shows this status in the error tone. */
  Failed: 'failed',
  /** The card shows this status in the error tone. */
  Killed: 'killed',
} as const
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus]

/** The counts of a notice's `<usage>` block in block order, by their recorded key (`tool_uses`, `agent_count`, …). The card shows each one. */
export type TaskUsage = ReadonlyMap<string, number>

/** A tag of a notice that the card has no own place for, with its text. The card lists each one, so the Formatted view hides no recorded text. */
export interface TaskField {
  tag: string
  value: string
}

/** One parsed `<task-notification>`. A tag that the text does not hold is an empty string. */
export interface TaskNotice {
  kind: TaskKind
  /** Every `<task-id>`, without the internal scan markers (`__orphan_summary…`). */
  taskIds: string[]
  /** The tool call that started the task, in the same session. */
  toolUseId: string
  outputFile: string
  status: string
  summary: string
  note: string
  /** The text of `<result>`: the return value of a run or the last reply of an agent. */
  result: string
  /** True when the text ends inside `<result>`: the transcript cut it, so `result` is only its start and `usage` is missing. */
  resultCut: boolean
  diagnostics: string
  usage: TaskUsage | null
  /** Every other tag, in text order (for example `<note>` text of a new kind, or a tag that a newer Claude Code adds). */
  extra: TaskField[]
}

const NOTICE_START = /^\s*<task-notification>/
/** The start of a tag that a cut text ends inside (`</sum`). */
const PARTIAL_TAG = /<\/?[\w-]*$/
/** The task ids that Claude Code adds as internal scan markers, not tasks. */
const MARKER_PREFIX = '__orphan_summary'

/** The tags that have their own place on the card. Other tags go to {@link TaskNotice.extra}. */
const KNOWN_TAGS: ReadonlySet<string> = new Set([
  'task-id',
  'tool-use-id',
  'output-file',
  'status',
  'summary',
  'note',
  'result',
  'diagnostics',
  'usage',
])

/** True for a user text that is a task notification. */
export const isTaskNotice = (text: string): boolean => NOTICE_START.test(text)

/** Every value of `<name>…</name>` in `source`. An open tag with no close at the end of a cut text gives the rest. */
function tagValues(source: string, name: string): string[] {
  const values: string[] = []
  const open = `<${name}>`
  const close = `</${name}>`
  let from = 0
  for (;;) {
    const start = source.indexOf(open, from)
    if (start === -1) return values
    const end = source.indexOf(close, start + open.length)
    const value = source.slice(start + open.length, end === -1 ? undefined : end)
    values.push((end === -1 ? value.replace(PARTIAL_TAG, '') : value).trim())
    if (end === -1) return values
    from = end + close.length
  }
}

const tagValue = (source: string, name: string): string => tagValues(source, name)[0] ?? ''

/** The counts of a `<usage>` block: sub-tags (`<tool_uses>447</tool_uses>`) or `key: value` lines, in block order. */
function parseUsage(block: string): TaskUsage | null {
  const usage = new Map<string, number>()
  for (const match of block.matchAll(/<([a-z_]+)>\s*(\d+)\s*<\/\1>|^\s*([a-z_]+):\s*(\d+)\s*$/gm)) {
    const name = match[1] ?? match[3]
    const count = match[2] ?? match[4]
    if (name && count !== undefined) usage.set(name, Number(count))
  }
  return usage.size ? usage : null
}

/** The top-level tags of `source` that have no own place on the card, in text order. */
function extraFields(source: string): TaskField[] {
  const fields: TaskField[] = []
  for (const match of source.matchAll(/<([a-z][\w-]*)>([\s\S]*?)<\/\1>/g)) {
    const tag = match[1]
    if (tag && !KNOWN_TAGS.has(tag)) fields.push({ tag, value: (match[2] ?? '').trim() })
  }
  return fields
}

/** The kind of task that a summary sentence names. */
function kindOf(summary: string): TaskKind {
  if (/^Background command\b/i.test(summary)) return TaskKind.Command
  if (/\bworkflow\b/i.test(summary.split('"')[0] ?? '')) return TaskKind.Workflow
  if (/^Agent\b/.test(summary)) return TaskKind.Agent
  return TaskKind.Other
}

/**
 * The parts of a `<task-notification>` text, or null for another text.
 * - The head tags come from the text before `<result>`, so a result that holds tag-like text cannot change them.
 * - The result runs to the last `</result>`. Without one (a cut text), it runs to the end and `resultCut` is true.
 * - `<diagnostics>` and `<usage>` come after the result, or anywhere in a notice without a result.
 */
export function parseTaskNotice(text: string): TaskNotice | null {
  if (!isTaskNotice(text)) return null
  const resultStart = text.indexOf('<result>')
  const resultEnd = text.lastIndexOf('</result>')
  const hasResult = resultStart !== -1
  const closed = hasResult && resultEnd > resultStart
  const head = hasResult ? text.slice(0, resultStart) : text
  const tail = !hasResult ? text : closed ? text.slice(resultEnd + '</result>'.length) : ''
  const taskIds = tagValues(head, 'task-id').filter((id) => id && !id.startsWith(MARKER_PREFIX))
  const summary = tagValue(head, 'summary')
  const usageBlock = tagValue(tail, 'usage')
  return {
    kind: kindOf(summary),
    taskIds,
    toolUseId: tagValue(head, 'tool-use-id'),
    outputFile: tagValue(head, 'output-file'),
    status: tagValue(head, 'status'),
    summary,
    note: tagValue(head, 'note') || tagValue(tail, 'note'),
    result: hasResult
      ? (closed
          ? text.slice(resultStart + '<result>'.length, resultEnd)
          : text.slice(resultStart + '<result>'.length).replace(PARTIAL_TAG, '')
        ).trim()
      : '',
    resultCut: hasResult && !closed,
    diagnostics: tagValue(tail, 'diagnostics'),
    usage: usageBlock ? parseUsage(usageBlock) : null,
    extra: extraFields((hasResult ? `${head}\n${tail}` : text).replace(/<\/?task-notification>/g, '')),
  }
}

/** The label of each kind on the card head. */
export const TASK_KIND_LABEL: Readonly<Record<TaskKind, string>> = {
  [TaskKind.Command]: 'Background command',
  [TaskKind.Workflow]: 'Workflow run',
  [TaskKind.Agent]: 'Background agent',
  [TaskKind.Other]: 'Background tasks',
}

/** The words after a usage count on the card, by recorded key. {@link usageLabel} gives the words of another key. */
const USAGE_LABEL: Readonly<Record<string, string>> = {
  agent_count: 'agents',
  agents_done: 'done',
  agents_error: 'failed',
  agents_skipped: 'skipped',
  agents_empty_result: 'empty results',
  subagent_tokens: 'tokens',
  total_tokens: 'total tokens',
  tool_uses: 'tool calls',
  duration_ms: 'duration',
}

/** The usage key that holds a run time in milliseconds: the card shows it as a duration. */
export const USAGE_DURATION_KEY = 'duration_ms'
/** The usage keys whose count the card shows in the error tone when it is above 0. */
export const USAGE_ERROR_KEYS: ReadonlySet<string> = new Set(['agents_error'])

/** "tool calls" for `tool_uses`; a key with no label in words: `agents_retried` gives "agents retried". */
export const usageLabel = (key: string): string => USAGE_LABEL[key] ?? key.replace(/_/g, ' ')

/** True for a status that the card shows in the error tone. */
export const isFailedStatus = (status: string): boolean => status === TaskStatus.Failed || status === TaskStatus.Killed
