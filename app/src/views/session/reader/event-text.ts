/**
 * @packageDocumentation
 * Pure parsers for the text of transcript events: tagged developer messages, T3 Code sections, short notes, agent messages, questions and their answers, tool names and JSON.
 * <agent>No DOM and no React here: `event-text.test.ts` runs this file in Node. `parts.tsx` renders the results.</agent>
 */
import { CodeLang, langForPath } from './code-colors'
import { isJsonSource } from './tool-content'
import { parseObject, PartRole, PartType } from './transcript-model'

/* ---------- Tagged text: `<recommended_plugins>…</recommended_plugins>` ---------- */

/** A text that starts with an XML-style tag, as Codex and T3 Code write developer messages. */
export interface LeadingTag {
  /** The tag name as recorded, for example `recommended_plugins` or `permissions`. */
  tag: string
  /** Plain words after the name in the opening tag, for example `instructions` in `<permissions instructions>`. Empty when the tag has attributes such as `version="1"`. */
  words: string
  /** The tag name and its plain words in Title Case: "Recommended Plugins", "Permissions Instructions". */
  title: string
  /**
   * The text inside the outer tag.
   * - A recorded text can be cut before its closing tag. The body is then the rest of the text.
   * - Text after the closing tag follows the inner text after a blank line, so nothing is lost.
   */
  body: string
  /** True when the closing tag is in the recorded text. */
  closed: boolean
}

/** Words that keep a fixed spelling in a title. */
const TITLE_WORDS: Readonly<Record<string, string>> = {
  t3: 'T3',
  mcp: 'MCP',
  ui: 'UI',
  api: 'API',
  id: 'ID',
  url: 'URL',
  cli: 'CLI',
  ai: 'AI',
}

/** "recommended_plugins" → "Recommended Plugins". Underscores, hyphens, dots and colons separate words. */
export function titleCase(name: string): string {
  return name
    .split(/[_\-\s.:]+/)
    .filter(Boolean)
    .map((word) => TITLE_WORDS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const OPENING_TAG = /^\s*<([A-Za-z][\w.:-]*)((?:\s+[^<>]*)?)>/

/** The outer tag of a text that starts with one, else null. */
export function leadingTag(text: string): LeadingTag | null {
  const opening = OPENING_TAG.exec(text)
  if (!opening) return null
  const tag = opening[1]!
  const rest = (opening[2] ?? '').trim()
  const words = rest && !/[="'/]/.test(rest) ? rest : ''
  const after = text.slice(opening[0].length)
  const closing = `</${tag}>`
  const end = after.indexOf(closing)
  const inner = (end === -1 ? after : after.slice(0, end)).trim()
  const tail = end === -1 ? '' : after.slice(end + closing.length).trim()
  return {
    tag,
    words,
    title: titleCase(words ? `${tag} ${words}` : tag),
    body: tail ? `${inner}\n\n${tail}` : inner,
    closed: end !== -1,
  }
}

/* ---------- T3 Code sections: `<t3_code_orchestration_01>` ---------- */

/** One T3 Code section of the developer instructions. */
export interface T3Section {
  /** The section key without its number: `orchestration`, `runtime`, `tools`. */
  key: string
  /** The section name in Title Case: "Orchestration". */
  name: string
  /** The part number from the tag (`_01` gives 1), or null for a section in one part. */
  index: number | null
}

const T3_TAG = /^t3_code_([a-z][a-z_]*?)(?:_(\d+))?$/

/** The T3 Code section of a tag such as `t3_code_orchestration_02`, else null. */
export function t3Section(tag: string): T3Section | null {
  const match = T3_TAG.exec(tag)
  if (!match) return null
  const key = match[1]!
  return { key, name: titleCase(key), index: match[2] ? Number(match[2]) : null }
}

/** The highest part number of each T3 Code section in `texts`, so a card can say "part 1 of 3". */
export function t3Totals(texts: Iterable<string>): ReadonlyMap<string, number> {
  const totals = new Map<string, number>()
  for (const text of texts) {
    const tag = leadingTag(text)
    const section = tag ? t3Section(tag.tag) : null
    if (section?.index) totals.set(section.key, Math.max(totals.get(section.key) ?? 0, section.index))
  }
  return totals
}

/* ---------- Short notes: one line, not a card ---------- */

/**
 * Tags of short notes that a harness repeats many times in a session.
 * - Measured over 30 days: `current_time_reminder` 10,714 records of at most 77 characters, `context_window` 84 of at most 197, `turn_aborted` 44 of at most 221.
 */
const NOTE_TAGS: ReadonlySet<string> = new Set([
  'current_time_reminder',
  'context_window',
  'turn_aborted',
  'codex_apps_client_time_context',
])

/** The longest one-line body that shows as a note line. */
const NOTE_MAX_CHARS = 160

/** True for a tagged text that reads as one compact line: a known short note, or a one-line body of up to {@link NOTE_MAX_CHARS} characters. */
export function isShortNote(tag: LeadingTag): boolean {
  if (NOTE_TAGS.has(tag.tag)) return true
  return tag.body.length <= NOTE_MAX_CHARS && !tag.body.includes('\n')
}

/* ---------- Agent messages (Codex `agent_message`) ---------- */

/** The `Message Type` values that a Codex agent message records. */
export const AgentMessageType = {
  /** A message during the work of a subagent. Codex encrypts its payload. */
  Message: 'MESSAGE',
  /** The final answer of a subagent. Its payload is plain text. */
  FinalAnswer: 'FINAL_ANSWER',
} as const
export type AgentMessageType = (typeof AgentMessageType)[keyof typeof AgentMessageType]

/** A message between Codex agents: `Message Type`, `Task name`, `Sender`, then `Payload`. */
export interface AgentMessage {
  /** The recorded type, for example `FINAL_ANSWER`. */
  type: string
  /** The type in sentence case: "Final answer". */
  typeLabel: string
  /** The task path of the receiver, for example `/root`. */
  task: string
  /** The task path of the sender, for example `/root/astra_design`. */
  sender: string
  /** The text after `Payload:`. Empty when the record holds only an encrypted payload. */
  payload: string
}

/** "FINAL_ANSWER" → "Final answer". */
const sentenceCase = (value: string): string => {
  const words = value.trim().replace(/[_-]+/g, ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The parts of a Codex agent message, else null when the text has no `Payload:` line and no `Sender:` line. */
export function parseAgentMessage(text: string): AgentMessage | null {
  const lines = text.replace(/^\s+/, '').split(/\r?\n/)
  const fields = new Map<string, string>()
  let payloadAt = -1
  for (const [index, line] of lines.entries()) {
    const field = /^([A-Za-z][A-Za-z ]*):[ \t]*(.*)$/.exec(line)
    if (!field) break
    const key = field[1]!.trim().toLowerCase()
    if (key === 'payload') {
      payloadAt = index
      fields.set(key, field[2] ?? '')
      break
    }
    fields.set(key, field[2]!.trim())
  }
  if (payloadAt === -1 && !fields.has('sender')) return null
  const first = fields.get('payload') ?? ''
  const after = payloadAt === -1 ? '' : lines.slice(payloadAt + 1).join('\n')
  const payload = [first, after].filter(Boolean).join('\n').trim()
  const type = fields.get('message type') ?? ''
  return {
    type,
    typeLabel: type ? sentenceCase(type) : 'Message',
    task: fields.get('task name') ?? '',
    sender: fields.get('sender') ?? '',
    payload,
  }
}

/** The last segment of a task path: `/root/astra_design` → `astra_design`. The root path stays `/root`. */
export function taskName(path: string): string {
  const last = path.split('/').filter(Boolean).at(-1)
  return last && path.split('/').filter(Boolean).length > 1 ? last : path
}

/* ---------- Questions to the user and their answers ---------- */

/** Tool names that ask the user a question with options. */
export const QuestionTool = {
  /** Codex and T3 Code. The answer arrives later as a user message that repeats the question. */
  CodexAsync: 'request_user_input_async',
  /** Codex, the waiting form. */
  Codex: 'request_user_input',
  /** Claude Code. The answer is the tool result. */
  Claude: 'AskUserQuestion',
} as const
export type QuestionTool = (typeof QuestionTool)[keyof typeof QuestionTool]

const QUESTION_TOOLS: ReadonlySet<string> = new Set(Object.values(QuestionTool))

/** True for a tool that asks the user a question. */
export const isQuestionTool = (name: string): boolean => QUESTION_TOOLS.has(name)

/** One option of a question. */
export interface QuestionOption {
  label: string
  /** Empty when the option has no description (Codex options are plain strings). */
  description: string
}

/** One question of a question tool call, in one shape for Codex and Claude Code. */
export interface Question {
  /** The question text: Codex `title`, Claude Code `question`. */
  title: string
  /** The short label of a Claude Code question, else empty. */
  header: string
  options: QuestionOption[]
  /** True when the user can choose more than one option. */
  multi: boolean
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The questions of a question tool input, else an empty list. */
export function parseQuestions(input: Record<string, unknown> | null): Question[] {
  const list = input?.questions
  if (!Array.isArray(list)) return []
  return list.flatMap((item): Question[] => {
    if (typeof item !== 'object' || item === null) return []
    const entry = item as Record<string, unknown>
    const title = text(entry.question) || text(entry.title) || text(entry.prompt)
    if (!title) return []
    const options = Array.isArray(entry.options)
      ? entry.options.flatMap((option): QuestionOption[] => {
          if (typeof option === 'string') return [{ label: option, description: '' }]
          if (typeof option !== 'object' || option === null) return []
          const value = option as Record<string, unknown>
          const label = text(value.label) || text(value.title) || text(value.value)
          return label ? [{ label, description: text(value.description) }] : []
        })
      : []
    return [
      { title, header: text(entry.header), options, multi: entry.multiSelect === true || entry.multi_select === true },
    ]
  })
}

/** The answer to one question. */
export interface Answer {
  /** The answer as recorded. */
  text: string
  /** The labels of the options that the answer names. Empty for a free text answer. */
  chosen: string[]
}

/** The options that an answer names: the whole answer, one line of it, or one comma-separated item. */
function chosenOptions(question: Question, answer: string): string[] {
  const parts = new Set(
    [answer, ...answer.split(/\r?\n/), ...answer.split(/,\s*/)].map((part) => part.trim()).filter(Boolean),
  )
  return question.options.filter((option) => parts.has(option.label.trim())).map((option) => option.label)
}

/**
 * The answers in a user message that repeats each question and then gives its answer (Codex `request_user_input_async`).
 * - Null when the message does not start with the first question.
 */
export function answersFromMessage(questions: readonly Question[], message: string): Answer[] | null {
  const body = message.trim()
  const first = questions[0]
  if (!first || !body.startsWith(first.title.trim())) return null
  return questions.map((question, index) => {
    const start = body.indexOf(question.title.trim())
    if (start === -1) return { text: '', chosen: [] }
    const from = start + question.title.trim().length
    const next = questions[index + 1]
    const end = next ? body.indexOf(next.title.trim(), from) : -1
    const answer = body.slice(from, end === -1 ? undefined : end).trim()
    return { text: answer, chosen: chosenOptions(question, answer) }
  })
}

/**
 * The answers in a Claude Code `AskUserQuestion` result: `… "question"="answer", "question"="answer". You can now continue …`.
 * - Each answer ends where the next question starts, or before the closing sentence.
 * - A question that the result does not name gets an empty answer.
 */
export function answersFromResult(questions: readonly Question[], result: string): Answer[] {
  const marks = questions.map((question) => {
    const marker = `"${question.title}"="`
    const at = result.indexOf(marker)
    return at === -1 ? null : { at, from: at + marker.length }
  })
  return questions.map((question, index) => {
    const mark = marks[index]
    if (!mark) return { text: '', chosen: [] }
    const ends = marks.flatMap((other) => (other && other.at > mark.at ? [other.at] : []))
    const raw = result.slice(mark.from, ends.length ? Math.min(...ends) : undefined)
    const answer = raw.replace(/"(?:,\s*|\.?\s*(?:You can now[\s\S]*)?)$/, '').trim()
    return { text: answer, chosen: chosenOptions(question, answer) }
  })
}

/** The fields of a transcript row that {@link pairQuestions} reads. */
export interface QuestionRow {
  n: number
  role: string
  part_type: string
  tool_name: string
  tool_input: string
  text: string
}

/** The question calls of loaded rows and the user messages that answer them. */
export interface QuestionPairs {
  /** The answering message of each Codex question call, by the call's part number. */
  answerOf: ReadonlyMap<number, { n: number; answers: Answer[] }>
  /** The question call of each answering message, by the message's part number. */
  questionOf: ReadonlyMap<number, number>
}

/** Pairs each Codex question call with the first later user message that repeats its first question. A Claude Code answer is in the call's own result. */
export function pairQuestions(rows: readonly QuestionRow[]): QuestionPairs {
  const answerOf = new Map<number, { n: number; answers: Answer[] }>()
  const questionOf = new Map<number, number>()
  const open: { n: number; questions: Question[] }[] = []
  for (const row of rows) {
    if (
      row.part_type === PartType.ToolCall &&
      (row.tool_name === QuestionTool.CodexAsync || row.tool_name === QuestionTool.Codex)
    ) {
      const questions = parseQuestions(parseObject(row.tool_input))
      if (questions.length) open.push({ n: row.n, questions })
      continue
    }
    if (row.role !== PartRole.User || row.part_type !== PartType.Text || !open.length) continue
    const index = open.findIndex((call) => answersFromMessage(call.questions, row.text) !== null)
    if (index === -1) continue
    const call = open[index]!
    answerOf.set(call.n, { n: row.n, answers: answersFromMessage(call.questions, row.text)! })
    questionOf.set(row.n, call.n)
    open.splice(index, 1)
  }
  return { answerOf, questionOf }
}

/* ---------- Tool names ---------- */

/** The prefix of the name of every Model Context Protocol tool. */
const MCP_TOOL_PREFIX = 'mcp__'

/** The name to show for a tool and the server that provides it. */
export interface ToolIdentity {
  /** `new_page` for `mcp__chrome-devtools__new_page`, else the recorded name. */
  name: string
  /** The MCP server, `chrome-devtools`. Empty for a tool of the harness itself. */
  source: string
}

/** Splits `mcp__<server>__<tool>` into the tool name and its server. Any other name is a harness tool with no source. */
export function toolIdentity(recorded: string): ToolIdentity {
  if (!recorded.startsWith(MCP_TOOL_PREFIX)) return { name: recorded, source: '' }
  const [server = '', ...tool] = recorded.slice(MCP_TOOL_PREFIX.length).split('__')
  const name = tool.join('__')
  return name ? { name, source: server } : { name: recorded, source: '' }
}

/* ---------- JSON and file formats ---------- */

/** The text as indented JSON when the whole text is one JSON object or array, else null. A text over the color limit stays as recorded. */
export function prettyJson(source: string): string | null {
  if (!isJsonSource(source)) return null
  return JSON.stringify(JSON.parse(source), null, 2)
}

/** True for a Markdown file path (`.md`, `.mdx`): its content has a Formatted view. */
export const isMarkdownPath = (path: unknown): boolean => langForPath(path) === CodeLang.Markdown
