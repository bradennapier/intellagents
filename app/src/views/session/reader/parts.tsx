import { Link } from '@tanstack/react-router'
import {
  BellIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  PlugIcon,
  RefreshCwIcon,
  TerminalIcon,
  UserIcon,
  WorkflowIcon,
} from 'lucide-react'
import {
  createContext,
  type CSSProperties,
  memo,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { useSavedQuery } from '../../../data/client'
import { formatCompact, formatMs, formatNumber, formatSeconds, formatTime, oneLine } from '../../../data/format'
import { HarnessMark, WorkflowMark } from '../../../shell/agents/AgentMarks'
import { HoverExcerpt, type HoverStat, HoverStats } from '../../../shell/hovercard/HoverCard'
import { fetchSessionQuery, SessionQuery } from '../data'
import { countOf } from '../plural'
import { spawnCallSchema } from '../LineageLine'
import { quickLookHead } from '../QuickLook'
import {
  BadgeTone,
  durationSeconds,
  isWorkflow,
  nodeName,
  nodeSearch,
  previewSchema,
  type TreeNode,
  workflowRunSchema,
} from '../tree-model'
import { TreeNodePreview } from '../TreeNodePreview'
import { WorkflowGanttPreview } from '../WorkflowGantt'
import { WorkflowTotals } from '../WorkflowView'
import { PartTime, partSearch, ReaderContext, type ReaderContextValue, useReader } from './context'
import { CodeLang, langForPath, READ_LINE_PREFIX } from './code-colors'
import { parseCodexPatch, type PatchFile, recordedPatchText } from './codex-patch'
import { DiffKind, type DiffRow, diffStats, lineDiff } from './diff'
import { EmptyPromptView, emptyPromptView } from './history-kinds'
import { hookDetails } from './hook-event'
import {
  buildItems,
  CodeCallId,
  extraCodeErrors,
  type CodeEvent,
  codeFailed,
  type CodeRun,
  type CodeRuns,
  codeRuns,
  CodeTool,
  codeToolNames,
  codeUnfinished,
  type EventSource,
  groupTurns,
  InjectedKind,
  injectedKind,
  recordedTypeLabel,
  isCompaction,
  isEmptyText,
  ItemKind,
  keepTurnKeys,
  lineCount,
  PAGE_SIZE,
  parseEvents,
  parseObject,
  parseRows,
  pageRange,
  PartRole,
  PartType,
  pollEvents,
  QueuedOrigin,
  queuedOriginOf,
  isPollCall,
  type ReaderItem,
  type RequestRow,
  textEventLabel,
  tildePath,
  type TranscriptRow,
  transcriptRowSchema,
  type Turn,
  TurnSide,
} from './transcript-model'
import {
  AgyCard,
  type AgyResultText,
  agyCardOf,
  agyDisplay,
  agyInput,
  agyReadLines,
  agyRow,
  isAgyRow,
} from './antigravity-tools'
import { EventLook, MCP_PREFIX, SHELL_TOOLS, ToolLook, ToolName } from './event-look'
import {
  answersFromResult,
  isMarkdownPath,
  isQuestionTool,
  isShortNote,
  leadingTag,
  pairQuestions,
  parseAgentMessage,
  parseQuestions,
  prettyJson,
  QuestionTool,
  type QuestionPairs,
  t3Section,
  t3Totals,
  taskName,
  titleCase,
  toolIdentity,
} from './event-text'
import { FormatSwitch, TextView, useTextView } from './FormatSwitch'
import { NotePart } from './NotePart'
import {
  DocumentPartMedia,
  groupMessageMedia,
  hasPromptMedia,
  ImagePartGallery,
  MediaGroupingContext,
  PromptAttachments,
  promptBodyOf,
  ToolResultMedia,
  useMediaGrouping,
} from './media'
import {
  isFailedStatus,
  parseTaskNotice,
  TASK_KIND_LABEL,
  TaskKind,
  type TaskNotice,
  USAGE_DURATION_KEY,
  USAGE_ERROR_KEYS,
  usageLabel,
} from './task-notice'
import {
  childThreadOf,
  linkTitle,
  parseSender,
  T3Group,
  type T3Tool,
  t3Failed,
  t3Json,
  t3Status,
  t3Summary,
  t3Tool,
  targetThreadOf,
} from './t3-tools'
import { commandForTool, fencedSource, shellResult, terminalText } from './tool-content'
import { parseUnifiedDiff } from './unified-diff'
import {
  ClampedMarkdown,
  type CodeColors,
  CopyButton,
  FoldedCode,
  FullTextButton,
  fullTextLoader,
  Markdown,
  PartField,
  Section,
  UNTIL_FOUND,
  useCodeColors,
  useDisclosureLabel,
  useFullText,
  useLoadForFind,
  useLoadRest,
  useUntilFound,
  whenSeen,
} from './widgets'
import './hook-event.css'
import './reader-events.css'

/* ---------- Tools ---------- */

/** The look of the text of a role. A prompt and a reply have their own branches in {@link TextPart}. */
const ROLE_LOOK: Readonly<Record<string, EventLook>> = {
  [PartRole.User]: EventLook.Prompt,
  [PartRole.Assistant]: EventLook.Reply,
  [PartRole.Developer]: EventLook.Developer,
  [PartRole.System]: EventLook.System,
  [PartRole.Tool]: EventLook.Tool,
  [PartRole.Agent]: EventLook.Agent,
}

/** The look of each kind of injected text. */
const INJECTED_LOOK: Readonly<Record<InjectedKind, EventLook>> = {
  [InjectedKind.Skill]: EventLook.Skill,
  [InjectedKind.Command]: EventLook.Command,
  [InjectedKind.System]: EventLook.System,
}

/** A tool result, as the call row carries it (`result_*`), or a lonely result row. */
interface ToolResult {
  text: string
  chars: number
  /** Lines of the full text (`session_transcript.sql` `*_lines`): `text` can be cut. */
  lines: number
  uid: string
  error: boolean
}

const JSON_COLORS: CodeColors = { lang: CodeLang.Json }
const JS_COLORS: CodeColors = { lang: CodeLang.JavaScript }

const resultOf = (row: TranscriptRow): ToolResult | null =>
  row.result_n
    ? {
        text: row.result_text,
        chars: row.result_chars,
        lines: row.result_lines,
        uid: row.result_uid,
        error: row.result_error,
      }
    : null

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * Exit code badge: "exit 0" in the good color, any other code in the error color.
 * - `chip-exit`: a phone hides "exit 0" in a card head and keeps a failed code (`reader-phone.css`).
 */
function ExitBadge({ code }: { code: number | null }) {
  if (code === null) return null
  return (
    <span className="badge chip-exit" data-tone={code === 0 ? 'good' : 'error'}>
      exit {code}
    </span>
  )
}

/**
 * A badge of a card head.
 * - `className`: `chip-duration` marks a time taken, which a phone hides in a card head (`reader-phone.css`, REQUEST.md follow-up 20).
 */
function Chip({ children, mono = false, className }: { children: ReactNode; mono?: boolean; className?: string }) {
  return <span className={['badge', mono ? 'mono' : '', className ?? ''].filter(Boolean).join(' ')}>{children}</span>
}

/**
 * The shared tool card (agent-inspector's disclosure card): chevron, icon, name, a one-line preview and badges, then the body.
 * - A `<details>`, so browser find opens it (modern-web-guidance "search-hidden-content": prefer `<details>`). It opens to its natural height (`details.disclose` in `shell/motion.css`).
 * - The permalink time sits outside the summary, so the summary never holds a link.
 * - `mark`: an agent mark (`.agent-mark`) or an icon with the `tcard-icon` class in place of the tool family icon.
 * - `previewLanguage`: the one-line preview is code in this language, colored as the code below it.
 * - `className`: `agent-card` gives a subagent or workflow card the strong form (`shell/events/events.css`).
 */
function ToolShell({
  row,
  look,
  name,
  mark,
  preview,
  previewLanguage,
  badges,
  open,
  onOpen,
  error = false,
  className,
  children,
}: {
  row: TranscriptRow
  look: ToolLook
  name: ReactNode
  mark?: ReactNode
  preview?: ReactNode
  previewLanguage?: CodeLang | null
  badges?: ReactNode
  open: boolean
  /** Runs each time the card opens, also when it renders open: for content that loads only when a reader asks for it. */
  onOpen?: (() => void) | undefined
  error?: boolean | undefined
  className?: string
  children: ReactNode
}) {
  const Icon = look.icon
  const nested = useContext(InnerCards)
  const previewRef = useRef<HTMLSpanElement>(null)
  useCodeColors(previewRef, previewLanguage ? { lang: previewLanguage } : null, 'code', preview)
  return (
    <article
      className={className ? `tcard ${className}` : 'tcard'}
      data-tone={error ? 'error' : undefined}
      style={{ '--tool-color': `var(${look.color})` } as CSSProperties}
    >
      <details
        className="disclose tcard-details"
        open={open && !nested}
        onToggle={onOpen ? (event) => event.currentTarget.open && onOpen() : undefined}
      >
        <summary className="tcard-head">
          <ChevronRightIcon aria-hidden className="tcard-chevron" />
          {mark ?? <Icon aria-hidden className="tcard-icon" />}
          <span className="tcard-name">{name}</span>
          {preview ? (
            <span ref={previewRef} className="tcard-preview">
              {previewLanguage ? <code data-language={previewLanguage}>{preview}</code> : preview}
            </span>
          ) : null}
          {badges ? <span className="tcard-badges">{badges}</span> : null}
        </summary>
        <div className="tcard-body">{children}</div>
      </details>
      <PartTime row={row} className="tcard-time" />
    </article>
  )
}

/**
 * A Read result split into its line numbers and its code: the numbers go to the gutter of {@link FoldedCode} (reader audit R11). A line without the prefix (a `<system-reminder>` after the file) gets an empty label.
 */
function splitReadLines(text: string): { numbers: string[]; body: string } {
  const numbers: string[] = []
  const body = text
    .split('\n')
    .map((line) => {
      const match = READ_LINE_PREFIX.exec(line)
      numbers.push(match ? match[0].replace(/[^\d]/g, '') : '')
      return match ? line.slice(match[0].length) : line
    })
    .join('\n')
  return { numbers, body }
}

/** A result that is JSON: it wraps like an error, so a long value shows whole (reader audit R11). */
const looksLikeJson = (text: string): boolean => /^\s*[[{]/.test(text)

/**
 * The result block of a tool card: label, line count, the Formatted and Raw switch, copy, and the result.
 * - Formatted (the default): a diff as a table, a fenced or JSON result with colors (JSON indented), shell output with Bash colors, a Read result with its line numbers in a gutter, Markdown through Streamdown.
 * - Raw: the result as recorded, plain, with the shell's execution details and the line prefixes. The switch shows only when the Formatted view differs from it.
 * - `markdownFile`: a Read result of a Markdown file. Formatted is the file as Markdown, without the line numbers.
 * - `switchable`: false hides the switch. A Read result of a code file keeps its colors with no switch (REQUEST.md follow-up 2).
 * - A cut result (`loadRest`) keeps its recorded form until it loads whole: a diff or JSON of part of a text would mislead.
 */
function ToolOutput({
  result,
  label = 'Output',
  markdown = false,
  colors,
  numbered = false,
  terminal = false,
  terminalLanguage,
  markdownFile = false,
  switchable = true,
  display,
}: {
  result: ToolResult | null
  label?: string
  markdown?: boolean
  colors?: CodeColors | null
  numbered?: boolean
  terminal?: boolean
  terminalLanguage?: CodeLang | null
  markdownFile?: boolean
  switchable?: boolean
  /**
   * The text to show in the Formatted view, from the recorded text: an Antigravity result without its time header (`antigravity-tools.ts` {@link agyDisplay}).
   * - It replaces {@link shellResult}. The recorded text stays for the cut check, copy, find, the Raw view and the line count.
   */
  display?: ((text: string) => AgyResultText) | undefined
}) {
  const context = useReader()
  const [text, setFull] = useFullText(result?.text ?? '')
  const [view, setView] = useTextView()
  const source = {
    chars: result?.chars ?? 0,
    shown: text,
    nodeId: context.nodeId,
    uid: result?.uid ?? '',
    onFull: setFull,
  }
  const loadRest = result ? fullTextLoader(source) : undefined
  useLoadForFind(result?.uid ?? '', loadRest)
  const partial = Boolean(loadRest)
  const presentation = useMemo(() => {
    const { details, output } = display ? display(text) : terminal ? shellResult(text) : { details: '', output: text }
    const visible = terminal ? terminalText(output) : output
    const fence = !partial && !markdown && !numbered ? fencedSource(visible) : null
    const body = fence?.text ?? visible
    const diff =
      !partial && !markdown && !numbered && (!fence || fence.lang === CodeLang.Diff)
        ? (parseUnifiedDiff(body) ?? parseCodexPatch(body)?.files)
        : null
    const json = !partial && !markdown && !numbered && !diff ? prettyJson(body) : null
    const lang =
      fence?.lang ??
      (!result?.error ? colors?.lang : undefined) ??
      (json !== null ? CodeLang.Json : null) ??
      (terminal ? (terminalLanguage ?? CodeLang.Bash) : null)
    const read = numbered && !result?.error ? splitReadLines(body) : null
    const shown = json ?? read?.body ?? body
    const page = markdownFile && !result?.error && !partial ? (read?.body ?? body) : null
    /** True when the Formatted view differs from the recorded text, so the switch has a purpose. */
    const formatted =
      markdown || page !== null || Boolean(diff) || Boolean(lang) || Boolean(details) || Boolean(read) || shown !== text
    return { body: shown, details, diff, lang, numbers: read?.numbers, page, formatted, json: json !== null }
  }, [
    colors?.lang,
    display,
    markdown,
    markdownFile,
    numbered,
    partial,
    result?.error,
    terminal,
    terminalLanguage,
    text,
  ])
  if (!result) return <p className="t-muted">No result for this call in the transcript.</p>
  const cut = loadRest ? `, cut at ${formatNumber([...text].length)} characters` : ''
  const wrap = result.error || presentation.json || looksLikeJson(presentation.body)
  const raw = view === TextView.Raw && presentation.formatted && switchable
  return (
    <Section
      label={`${label}${result.error ? ' (error)' : ''}, ${countOf(result.lines, 'line', 'lines')}${cut}`}
      tools={
        presentation.formatted && switchable && text ? (
          <FormatSwitch view={view} onChange={setView} subject={`the ${label.toLowerCase()}`} />
        ) : null
      }
      copy={{ text, label: `Copy the ${label.toLowerCase()}`, load: loadRest }}
    >
      {presentation.details && !raw ? (
        <details className="disclose t-fold">
          <summary>Execution details</summary>
          <pre className="code wrap">
            <code>{presentation.details}</code>
          </pre>
        </details>
      ) : null}
      {!text ? (
        <p className="t-muted">(empty)</p>
      ) : raw ? (
        <RawText text={text} loadRest={loadRest} />
      ) : markdown ? (
        <>
          <Markdown text={display ? display(text).output : text} />
          <FullTextButton {...source} />
        </>
      ) : presentation.page !== null ? (
        <LazyMarkdown text={presentation.page} />
      ) : presentation.diff ? (
        presentation.diff.map((file, index) => <PatchFileSection key={index} file={file} />)
      ) : (
        <FoldedCode
          text={presentation.body}
          numbers={presentation.numbers}
          keep={60}
          className={`code${result.error ? ' err' : ''}${wrap ? ' wrap' : ''}`}
          colors={presentation.lang ? { lang: presentation.lang } : null}
          loadRest={loadRest}
        />
      )}
    </Section>
  )
}

/**
 * The head label of a tool call: "Use tool: <name>" (`event-text.ts` {@link toolIdentity}). An MCP tool shows its own name, `new_page` for `mcp__chrome-devtools__new_page`.
 * <agent>The server of an MCP tool goes in the badges as {@link SourceChip}. Subagent, workflow, code and task list cards keep their own names.</agent>
 */
function UseTool({ name }: { name: string }) {
  const identity = toolIdentity(name)
  return (
    <>
      <span className="tcard-verb">Use tool:</span> {identity.name || 'Tool call'}
    </>
  )
}

/** The MCP server of a tool call as a chip, for example `chrome-devtools`. Nothing for a tool of the harness. */
function SourceChip({ name }: { name: string }) {
  const { source } = toolIdentity(name)
  if (!source) return null
  return (
    <span className="badge mono tool-source" title={`The MCP server ${source} provides this tool`}>
      <PlugIcon aria-hidden />
      {source}
    </span>
  )
}

/** "The input is cut at 20,000 of N characters." */
function InputCut({ row }: { row: TranscriptRow }) {
  if (row.tool_input_chars <= row.tool_input.length) return null
  return (
    <p className="t-muted">
      The input is cut at {formatNumber(row.tool_input.length)} of {formatNumber(row.tool_input_chars)} characters.
    </p>
  )
}

/** The decoded input of a call. An Antigravity call also gets the keys that its card reads (`antigravity-tools.ts` {@link agyInput}). */
const decodeInput = (row: TranscriptRow, text: string): Record<string, unknown> | null =>
  isAgyRow(row) ? agyInput(row.tool_name, parseObject(text)) : parseObject(text)

/** The Formatted text of a result of an Antigravity call, else undefined: other cards show the recorded text. */
const agyDisplayOf = (row: TranscriptRow): ((text: string) => AgyResultText) | undefined =>
  isAgyRow(row) ? agyDisplay(row.tool_name) : undefined

/** Tool inputs can be cut before JSON decoding. Re-read them when opened or found. */
function useRecordedInput(row: TranscriptRow, input: CardProps['input']) {
  const { nodeId } = useReader()
  const [text, setFull] = useFullText(row.tool_input)
  const decoded = useMemo(() => (text === row.tool_input ? input : decodeInput(row, text)), [input, row, text])
  const loadInput = fullTextLoader({
    chars: row.tool_input_chars,
    shown: text,
    nodeId,
    uid: row.part_uid,
    field: PartField.ToolInput,
    onFull: setFull,
  })
  useLoadForFind(row.part_uid, loadInput)
  return { text, decoded, loadInput }
}

function ShellCard({ row, input, result, error, chips }: CardProps) {
  const { text, decoded, loadInput } = useRecordedInput(row, input)
  const exec = row.tool_name === ToolName.Exec
  const { text: command, lang } = commandForTool(exec ? null : decoded, row.shell_command || text)
  const loadCommand = loadInput
    ? async () => {
        const full = await loadInput()
        return commandForTool(exec ? null : decodeInput(row, full), row.shell_command || full).text
      }
    : undefined
  const lines = result?.lines ?? 0
  return (
    <ToolShell
      row={row}
      look={ToolLook.Shell}
      name={<UseTool name={row.tool_name} />}
      preview={oneLine(command, 120)}
      previewLanguage={lang}
      error={error}
      open={error && lines <= 40}
      badges={
        <>
          {row.shell_head ? <Chip mono>{row.shell_head}</Chip> : null}
          <ExitBadge code={row.exit_code} />
          {chips}
          {decoded?.run_in_background ? <Chip>background</Chip> : null}
        </>
      }
    >
      {str(decoded?.description) ? <p className="tcard-desc">{str(decoded?.description)}</p> : null}
      <Section
        label={exec ? 'Script' : 'Command'}
        copy={{ text: command, label: exec ? 'Copy the script' : 'Copy the command', load: loadCommand }}
      >
        <FoldedCode
          text={command}
          keep={24}
          className="code cmd"
          colors={lang ? { lang } : null}
          loadRest={loadCommand}
        />
      </Section>
      <ToolOutput result={result} terminal terminalLanguage={lang} display={agyDisplayOf(row)} />
      {isAgyRow(row) ? <ToolResultMedia row={row} /> : null}
    </ToolShell>
  )
}

const DIFF_KEEP = 80

function DiffRows({ rows }: { rows: readonly DiffRow[] }) {
  return (
    <table>
      <tbody>
        {rows.map(([kind, text], index) => (
          <tr
            key={index}
            data-kind={
              kind === DiffKind.Added
                ? 'add'
                : kind === DiffKind.Removed
                  ? 'del'
                  : kind === DiffKind.Skipped
                    ? 'skip'
                    : 'same'
            }
          >
            <td className="diff-mark" aria-hidden="true">
              {kind === DiffKind.Skipped ? '' : kind === DiffKind.Same ? ' ' : kind === DiffKind.Added ? '+' : '−'}
            </td>
            <td className="diff-line">
              {kind === DiffKind.Added ? (
                <span className="visually-hidden">Added: </span>
              ) : kind === DiffKind.Removed ? (
                <span className="visually-hidden">Removed: </span>
              ) : null}
              {text}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The diff cells that {@link DiffTable} colors: every line cell except the "N unchanged lines" rows. */
const DIFF_CODE_CELLS = 'tr:not([data-kind="skip"]) > td.diff-line'

/**
 * A diff as a table with a +/− gutter (agent-inspector `edit-renderer`).
 * - Past 80 rows the rest folds into a second table, `hidden="until-found"`, so browser find and the reader's find still reach it.
 * - With `colors`, the old and new lines are tokenized together as one text, in row order. A construct that spans a removed and an added line can color a little wrong.
 */
function DiffTable({ rows, colors }: { rows: readonly DiffRow[]; colors: CodeColors | null }) {
  const folded = rows.length > DIFF_KEEP
  const { restRef, restId, open, toggle } = useUntilFound(folded)
  const boxRef = useRef<HTMLDivElement>(null)
  useCodeColors(boxRef, colors, DIFF_CODE_CELLS, rows)
  return (
    <div ref={boxRef} className="diff">
      <DiffRows rows={folded ? rows.slice(0, DIFF_KEEP) : rows} />
      {folded ? (
        <div ref={restRef} id={restId} className="fold-rest">
          <DiffRows rows={rows.slice(DIFF_KEEP)} />
        </div>
      ) : null}
      {folded && UNTIL_FOUND ? (
        <button
          type="button"
          className="link-button fold-toggle"
          aria-controls={restId}
          aria-expanded={open}
          onClick={(event) => toggle(event.currentTarget)}
        >
          {open ? 'Show fewer diff lines' : `Show ${formatNumber(rows.length - DIFF_KEEP)} more diff lines`}
        </button>
      ) : null}
    </div>
  )
}

const unifiedText = (rows: readonly DiffRow[]): string =>
  rows.map(([kind, text]) => (kind === DiffKind.Skipped ? `… ${text}` : `${kind}${text}`)).join('\n')

function EditCard({ row, input, result, error, chips }: CardProps) {
  const { text, decoded, loadInput } = useRecordedInput(row, input)
  const edits = useMemo(() => {
    if (!decoded || loadInput) return null
    const list: readonly unknown[] = Array.isArray(decoded.edits) ? decoded.edits : [decoded]
    const recorded = []
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null || !('old_string' in entry) || !('new_string' in entry))
        return null
      if (typeof entry.old_string !== 'string' || typeof entry.new_string !== 'string') return null
      recorded.push({
        diff: lineDiff(entry.old_string, entry.new_string),
        every: 'replace_all' in entry && entry.replace_all === true,
      })
    }
    return recorded.length ? recorded : null
  }, [decoded, loadInput])
  const path = decoded?.file_path ?? decoded?.path
  const lang = langForPath(path)
  const stats = edits?.reduce(
    (total, edit) => {
      const one = diffStats(edit.diff)
      return { added: total.added + one.added, removed: total.removed + one.removed }
    },
    { added: 0, removed: 0 },
  )
  return (
    <ToolShell
      row={row}
      look={ToolLook.Edit}
      name={<UseTool name={row.tool_name} />}
      preview={tildePath(path) || oneLine(text, 120)}
      error={error}
      open={error}
      badges={
        <>
          {stats ? (
            <span className="badge mono" data-tone="del">
              −{formatNumber(stats.removed)}
            </span>
          ) : null}
          {stats ? (
            <span className="badge mono" data-tone="add">
              +{formatNumber(stats.added)}
            </span>
          ) : null}
          {decoded?.replace_all === true ? <Chip>every match</Chip> : null}
          {chips}
        </>
      }
    >
      {edits?.map((edit, index) => (
        <Section
          key={index}
          label={
            edits.length > 1 ? `Change ${index + 1} of ${edits.length}${edit.every ? ', every match' : ''}` : 'Changes'
          }
          copy={{ text: unifiedText(edit.diff), label: 'Copy the diff' }}
        >
          <DiffTable rows={edit.diff} colors={lang ? { lang } : null} />
        </Section>
      ))}
      {!edits || row.tool_input_chars > [...row.tool_input].length ? (
        <Section label="Recorded input" copy={{ text, label: 'Copy the input', load: loadInput }}>
          <FoldedCode
            text={text}
            keep={60}
            className="code"
            colors={decoded ? JSON_COLORS : null}
            loadRest={loadInput}
          />
        </Section>
      ) : null}
      {result?.error ? <ToolOutput result={result} label="Result" display={agyDisplayOf(row)} /> : null}
    </ToolShell>
  )
}

function PatchFileSection({ file }: { file: PatchFile }) {
  const lang = langForPath(file.destination ?? file.path)
  const colors = useMemo(() => (lang ? { lang } : null), [lang])
  const label = file.destination ? `Move ${file.path} → ${file.destination}` : `${file.action} ${file.path}`
  return (
    <Section label={<span style={{ overflowWrap: 'anywhere' }}>{label}</span>}>
      {file.rows.length ? <DiffTable rows={file.rows} colors={colors} /> : null}
    </Section>
  )
}

function PatchCard({ row, result, error, chips }: CardProps) {
  const { nodeId } = useReader()
  const [text, setFull] = useFullText(row.tool_input)
  const truncated = row.tool_input_chars > [...text].length
  const initiallyTruncated = row.tool_input_chars > [...row.tool_input].length
  const patchSource = useMemo(() => (truncated ? text : recordedPatchText(text)), [text, truncated])
  const patch = useMemo(() => {
    if (truncated) return null
    const source = patchSource
    const codex = parseCodexPatch(source)
    if (codex) return codex
    const files = parseUnifiedDiff(source)
    return files ? { environment: '', files } : null
  }, [patchSource, truncated])
  const loadRest = fullTextLoader({
    chars: row.tool_input_chars,
    shown: text,
    nodeId,
    uid: row.part_uid,
    field: PartField.ToolInput,
    onFull: setFull,
  })
  useLoadForFind(row.part_uid, loadRest)
  const stats = useMemo(
    () =>
      patch
        ? patch.files.reduce(
            (total, file) => {
              const count = diffStats(file.rows)
              return { added: total.added + count.added, removed: total.removed + count.removed }
            },
            { added: 0, removed: 0 },
          )
        : null,
    [patch],
  )
  const first = patch?.files[0]
  const preview =
    patch && patch.files.length > 1
      ? `${formatNumber(patch.files.length)} files`
      : first
        ? tildePath(first.destination ?? first.path)
        : oneLine(text, 120)
  const originalLabel = patch ? null : loadRest ? 'Original patch, partial text' : 'Original patch'
  const original = (
    <Section label={originalLabel} copy={{ text, label: 'Copy the original patch', load: loadRest }}>
      <FoldedCode
        text={text}
        keep={60}
        className="code"
        colors={patchSource !== text ? JSON_COLORS : patch ? { lang: CodeLang.Diff } : null}
        loadRest={loadRest}
      />
    </Section>
  )
  return (
    <ToolShell
      row={row}
      look={ToolLook.Edit}
      name={<UseTool name={row.tool_name} />}
      preview={preview}
      error={error}
      open={error && (result?.lines ?? 0) <= 40}
      badges={
        <>
          {stats?.removed ? (
            <span className="badge mono" data-tone="del">
              −{formatNumber(stats.removed)}
            </span>
          ) : null}
          {stats?.added ? (
            <span className="badge mono" data-tone="add">
              +{formatNumber(stats.added)}
            </span>
          ) : null}
          {chips}
        </>
      }
    >
      {patch?.environment ? (
        <p className="t-muted" style={{ overflowWrap: 'anywhere' }}>
          Environment {patch.environment}
        </p>
      ) : null}
      {patch?.files.map((file, index) => (
        <PatchFileSection key={index} file={file} />
      ))}
      {patch || initiallyTruncated ? (
        <details className="disclose t-fold" open={initiallyTruncated}>
          <summary>Original patch</summary>
          {original}
        </details>
      ) : (
        original
      )}
      <ToolOutput result={result} />
    </ToolShell>
  )
}

/**
 * A Write call: the file path and its content, colored by the file extension ({@link langForPath}).
 * - A Markdown file (`.md`, `.mdx`) has the Formatted and Raw switch: Formatted is the page through Streamdown, Raw is the Markdown source with Markdown colors (REQUEST.md follow-up 2).
 * - An input longer than the transcript cut is not valid JSON, so the content is unknown until the full input loads. The card loads it the first time it opens. Until then it shows the path (`file_path` of the query) and a loading line, never the cut JSON.
 */
function WriteCard({ row, input, result, error, chips }: CardProps) {
  const { text, decoded, loadInput } = useRecordedInput(row, input)
  const { loading, loadError, ensureWhole } = useLoadRest(loadInput)
  const [view, setView] = useTextView()
  const content = typeof decoded?.content === 'string' ? decoded.content : null
  const path = decoded?.file_path ?? decoded?.path ?? (row.file_path || undefined)
  /** The input is cut and does not parse: the content shows after the full input loads. */
  const waiting = content === null && Boolean(loadInput) && Boolean(row.file_path)
  const lines = lineCount(content ?? '')
  const lang = langForPath(path)
  const page = content !== null && !loadInput && isMarkdownPath(path)
  const loadContent = loadInput
    ? async () => {
        const raw = await loadInput()
        const loaded = decodeInput(row, raw)?.content
        return typeof loaded === 'string' ? loaded : raw
      }
    : undefined
  return (
    <ToolShell
      row={row}
      look={ToolLook.Write}
      name={<UseTool name={row.tool_name} />}
      preview={tildePath(path) || oneLine(text, 120)}
      error={error}
      open={error}
      onOpen={waiting ? () => void ensureWhole() : undefined}
      badges={
        <>
          {content !== null ? <Chip>{countOf(lines, 'line', 'lines')}</Chip> : null}
          {chips}
        </>
      }
    >
      {waiting ? (
        <Section label="Content" copy={{ text: '', label: 'Copy the file content', load: loadContent }}>
          {loadError ? (
            <p className="full-text" role="alert">
              The file content did not load: {loadError}{' '}
              <button type="button" className="link-button" onClick={() => void ensureWhole()}>
                Try again
              </button>
            </p>
          ) : (
            <p className="full-text t-muted" aria-busy={loading || undefined}>
              Loading the file content…
            </p>
          )}
        </Section>
      ) : (
        <Section
          label={content === null ? 'Recorded input' : `Content, ${countOf(lines, 'line', 'lines')}`}
          tools={page ? <FormatSwitch view={view} onChange={setView} subject="the file" /> : null}
          copy={{
            text: content ?? text,
            label: content === null ? 'Copy the input' : 'Copy the file content',
            load: loadContent,
          }}
        >
          {page && view === TextView.Formatted ? (
            <div className="file-page">
              <LazyMarkdown text={content} />
            </div>
          ) : (
            <FoldedCode
              text={content ?? text}
              keep={60}
              className="code"
              colors={content !== null ? (lang ? { lang } : null) : decoded ? JSON_COLORS : null}
              loadRest={loadContent}
            />
          )}
        </Section>
      )}
      {result?.error ? <ToolOutput result={result} label="Result" display={agyDisplayOf(row)} /> : null}
    </ToolShell>
  )
}

function ReadCard({ row, input, result, chips }: CardProps) {
  const offset = typeof input?.offset === 'number' ? input.offset : 0
  const limit = typeof input?.limit === 'number' ? input.limit : 0
  const range =
    offset || limit
      ? `lines ${formatNumber(offset || 1)} to ${limit ? formatNumber((offset || 1) + limit - 1) : 'end'}`
      : null
  const path = input?.file_path ?? input?.path
  const lang = langForPath(path)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Read}
      name={<UseTool name={row.tool_name} />}
      preview={tildePath(path)}
      error={result?.error}
      open={Boolean(result?.error)}
      badges={
        <>
          {range ? <Chip>{range}</Chip> : null}
          {result && !result.error ? (
            <Chip>{formatNumber(isAgyRow(row) ? agyReadLines(result) : result.lines)} lines</Chip>
          ) : null}
          {chips}
        </>
      }
    >
      <ToolOutput
        result={result}
        colors={lang ? { lang } : null}
        numbered={row.tool_name === ToolName.Read || isAgyRow(row)}
        display={agyDisplayOf(row)}
        markdownFile={isMarkdownPath(path)}
        switchable={isMarkdownPath(path)}
      />
      <ToolResultMedia row={row} />
    </ToolShell>
  )
}

function SearchCard({ row, input, result, chips }: CardProps) {
  const where = [
    input?.path ? tildePath(input.path) : null,
    str(input?.glob) ? `files ${str(input?.glob)}` : null,
    str(input?.type) ? `type ${str(input?.type)}` : null,
  ]
    .filter(Boolean)
    .join(', ')
  const found = /^Found (\d+)/.exec(result?.text ?? '')
  const count = found
    ? `${formatNumber(Number(found[1]))} found`
    : result
      ? /^No (files|matches) found/.test(result.text)
        ? 'none found'
        : `${formatNumber(result.lines)} lines`
      : null
  return (
    <ToolShell
      row={row}
      look={row.tool_name === ToolName.Grep ? ToolLook.Grep : ToolLook.Glob}
      name={<UseTool name={row.tool_name} />}
      preview={
        <>
          <code>{str(input?.pattern)}</code>
          {where ? ` in ${where}` : null}
        </>
      }
      error={result?.error}
      open={Boolean(result?.error)}
      badges={
        <>
          {count ? <Chip>{count}</Chip> : null}
          {chips}
        </>
      }
    >
      <ToolOutput result={result} />
    </ToolShell>
  )
}

/** `status` values of a TodoWrite task. */
const TodoStatus = {
  Pending: 'pending',
  InProgress: 'in_progress',
  Completed: 'completed',
  /** An Antigravity `update_steps` step that failed. */
  Failed: 'failed',
  /** An Antigravity `update_steps` step that the agent skipped. */
  Skipped: 'skipped',
} as const

const TODO_TEXT: Readonly<Record<string, string>> = {
  [TodoStatus.Pending]: 'To do',
  [TodoStatus.InProgress]: 'In progress',
  [TodoStatus.Completed]: 'Done',
  [TodoStatus.Failed]: 'Failed',
  [TodoStatus.Skipped]: 'Skipped',
}

function TodoCard({ row, input }: CardProps) {
  const todos = Array.isArray(input?.todos) ? (input.todos as Record<string, unknown>[]) : []
  const done = todos.filter((todo) => todo.status === TodoStatus.Completed).length
  return (
    <ToolShell
      row={row}
      look={ToolLook.Todo}
      name={isAgyRow(row) ? 'Steps' : 'Task list'}
      open
      badges={<Chip>{`${formatNumber(done)} of ${formatNumber(todos.length)} done`}</Chip>}
    >
      <ul className="todos">
        {todos.map((todo, index) => (
          <li key={index} className="todo" data-status={str(todo.status)}>
            <span className="todo-status">{TODO_TEXT[str(todo.status)] ?? str(todo.status)}</span>
            <span>{str(todo.content) || str(todo.activeForm)}</span>
          </li>
        ))}
      </ul>
    </ToolShell>
  )
}

function inputPreview(input: Record<string, unknown>): string {
  for (const key of [
    'url',
    'query',
    'skill',
    'pattern',
    'file_path',
    'description',
    'command',
    'cmd',
    'prompt',
    'message',
    'path',
    'name',
    'id',
  ]) {
    const value = input[key]
    if (typeof value === 'string' && value) return value
  }
  return Object.values(input).find((value): value is string => typeof value === 'string' && value !== '') ?? ''
}

/** The head of a {@link GenericCard} that another card sets: its name, its one-line preview and its own badges, in place of the tool name and the MCP source chip. */
interface GenericHead {
  name: ReactNode
  preview: string
  badges: ReactNode
}

function GenericCard({ row, input, result, error, chips, head }: CardProps & { head?: GenericHead }) {
  const mcp = row.tool_name.startsWith(MCP_PREFIX) || (isAgyRow(row) && agyCardOf(row.tool_name) === AgyCard.Mcp)
  const look = mcp
    ? ToolLook.Mcp
    : row.tool_name === ToolName.WebFetch
      ? ToolLook.Web
      : row.tool_name === ToolName.WebSearch
        ? ToolLook.Search
        : ToolLook.Other
  const pretty = input ? JSON.stringify(input, null, 2) : row.tool_input
  const lines = lineCount(pretty)
  return (
    <ToolShell
      row={row}
      look={look}
      name={head ? head.name : <UseTool name={row.tool_name} />}
      preview={oneLine(head ? head.preview : input ? inputPreview(input) : row.tool_input, 120)}
      error={error}
      open={error && (result?.lines ?? 0) <= 40}
      badges={
        <>
          {head ? head.badges : <SourceChip name={row.tool_name} />}
          {chips}
          {error ? (
            <span className="badge" data-tone="error">
              error
            </span>
          ) : null}
        </>
      }
    >
      <Section label={`Input, ${countOf(lines, 'line', 'lines')}`} copy={{ text: pretty, label: 'Copy the input' }}>
        <FoldedCode text={pretty} keep={60} className="code" colors={input ? JSON_COLORS : null} />
      </Section>
      <InputCut row={row} />
      <ToolOutput result={result} terminal={row.tool_name === ToolName.WriteStdin} display={agyDisplayOf(row)} />
      <ToolResultMedia row={row} />
    </ToolShell>
  )
}

/**
 * A question to the user with options (`request_user_input_async`, `AskUserQuestion`): each question, its options, and the chosen ones.
 * - Claude Code: the answer is the call's own result ({@link answersFromResult}).
 * - Codex: the answer is a later user message that repeats the question ({@link pairQuestions}). The card links to it, and that message links back.
 * - Open by default: a question and its answer explain the turn that follows.
 */
function QuestionCard({ row, input, result, error, chips }: CardProps) {
  const context = useReader()
  const pairs = useContext(QuestionPairsContext)
  const questions = useMemo(() => parseQuestions(input), [input])
  const paired = pairs.answerOf.get(row.n)
  const answers = useMemo(
    () =>
      row.tool_name === QuestionTool.Claude
        ? result && !result.error
          ? answersFromResult(questions, result.text)
          : null
        : (paired?.answers ?? null),
    [paired, questions, result, row.tool_name],
  )
  const answered = Boolean(answers?.some((answer) => answer.text))
  const pretty = input ? JSON.stringify(input, null, 2) : row.tool_input
  return (
    <ToolShell
      row={row}
      look={ToolLook.Question}
      name={<UseTool name={row.tool_name} />}
      preview={questions[0]?.title}
      error={error}
      className="question-card"
      open
      badges={
        <>
          {questions.length > 1 ? <Chip>{countOf(questions.length, 'question', 'questions')}</Chip> : null}
          {answered ? (
            <span className="badge" data-tone="good">
              Answered
            </span>
          ) : (
            <Chip>No answer on the loaded pages</Chip>
          )}
          {chips}
        </>
      }
    >
      {questions.length ? (
        <ol className="questions">
          {questions.map((question, index) => {
            const answer = answers?.[index]
            return (
              <li key={index} className="question">
                <p className="question-title">
                  {question.header ? <span className="badge question-header">{question.header}</span> : null}
                  {question.title}
                </p>
                <ul
                  className="question-options"
                  aria-label={question.multi ? 'Options. The user can choose more than one.' : 'Options'}
                >
                  {question.options.map((option) => {
                    const chosen = Boolean(answer?.chosen.includes(option.label))
                    return (
                      <li key={option.label} className="question-option" data-chosen={chosen || undefined}>
                        {chosen ? (
                          <CheckIcon aria-hidden className="option-mark" />
                        ) : (
                          <span className="option-mark" aria-hidden="true" />
                        )}
                        <span className="option-label">
                          {option.label}
                          {chosen ? <span className="visually-hidden"> (chosen)</span> : null}
                        </span>
                        {option.description ? <span className="option-description">{option.description}</span> : null}
                      </li>
                    )
                  })}
                </ul>
                {answer?.text && !answer.chosen.length ? (
                  <p className="question-answer">
                    <span className="question-answer-label">Answer in the user's own words:</span> {answer.text}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : (
        <Section label="Input" copy={{ text: pretty, label: 'Copy the input' }}>
          <FoldedCode text={pretty} keep={40} className="code" colors={input ? JSON_COLORS : null} />
        </Section>
      )}
      {paired ? (
        <p className="question-link">
          <button type="button" className="link-button" onClick={() => context.goToN(paired.n)}>
            Go to the answer, part {formatNumber(paired.n)}
          </button>
        </p>
      ) : null}
      <details className="disclose t-fold">
        <summary>Recorded input and result</summary>
        {questions.length ? (
          <Section label="Input" copy={{ text: pretty, label: 'Copy the input' }}>
            <FoldedCode text={pretty} keep={40} className="code" colors={input ? JSON_COLORS : null} />
          </Section>
        ) : null}
        <ToolOutput result={result} label="Result" />
      </details>
    </ToolShell>
  )
}

/** "Read the subagent here": its first page in place, with a link to its full transcript (the old `subagentControls`). */
function SubagentInline({ child }: { child: TreeNode }) {
  const parent = useReader()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<TranscriptRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const { labelRef, updateLabel } = useDisclosureLabel()
  const boxId = `nested-${child.session_id}`
  useEffect(() => {
    if (!open || rows) return
    let live = true
    fetchSessionQuery(SessionQuery.Transcript, { node: child.session_id, ...pageRange(0) })
      .then((result) => {
        if (!live) return
        const parsed = parseRows(result.rows, transcriptRowSchema)
        const applyRows = () => {
          setError(null)
          setRows(parsed)
        }
        const box = boxRef.current
        if (
          !box ||
          box.hidden ||
          matchMedia('(prefers-reduced-motion: reduce)').matches ||
          !CSS.supports('interpolate-size: allow-keywords')
        ) {
          applyRows()
          return
        }
        // Keep the rendered height while the transcript replaces its loading message.
        // Clearing the override lets the existing live sizing transition reach the new height.
        box.style.blockSize = `${box.getBoundingClientRect().height}px`
        flushSync(applyRows)
        void box.offsetHeight
        box.style.removeProperty('block-size')
      })
      .catch((failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)))
    return () => {
      live = false
    }
  }, [open, rows, child.session_id])
  useEffect(() => {
    if (rows) parent.onContentChange()
  }, [rows, parent])
  const nested: ReaderContextValue = useMemo(
    () => ({
      ...parent,
      nodeId: child.session_id,
      total: rows?.[0]?.total ?? child.parts,
      children: new Map(),
      requestFor: () => null,
      goToN: () => {},
      nested: true,
    }),
    [parent, child, rows],
  )
  const total = rows?.[0]?.total ?? child.parts
  return (
    <div className="agent-controls">
      <div className="agent-actions">
        <button
          type="button"
          className="text-button"
          aria-expanded={open}
          aria-controls={boxId}
          onClick={() => updateLabel(() => setOpen((previous) => !previous))}
        >
          <span ref={labelRef} className="reader-fold-label">
            {open ? 'Hide the subagent' : 'Read the subagent here'}
          </span>
        </button>
        <TreeNodePreview node={child}>
          <Link to="/session/$id" params={{ id: parent.routeId }} search={{ node: child.session_id }}>
            <HarnessMark harness={child.harness} model={child.model} title /> Open the subagent transcript (
            {formatNumber(child.parts)} parts)
          </Link>
        </TreeNodePreview>
      </div>
      <div ref={boxRef} id={boxId} className="nested" hidden={!open} inert={!open}>
        {error ? (
          <p role="alert">{error}</p>
        ) : !rows ? (
          <p className="t-muted">Loading the subagent transcript.</p>
        ) : (
          <ReaderContext value={nested}>
            <TurnList rows={rows} />
            {total > PAGE_SIZE ? (
              <p>
                <TreeNodePreview node={child}>
                  <Link to="/session/$id" params={{ id: parent.routeId }} search={{ node: child.session_id, page: 1 }}>
                    <HarnessMark harness={child.harness} model={child.model} title /> Open the subagent transcript to
                    read all {formatNumber(total)} parts
                  </Link>
                </TreeNodePreview>
              </p>
            ) : null}
          </ReaderContext>
        )}
      </div>
    </div>
  )
}

/**
 * True once `ref`'s element is open and near the viewport ({@link whenSeen}): a card loads its data only then.
 * - `skip`: never seen (a card inside a subagent read in place loads nothing).
 */
function useSeen(ref: RefObject<HTMLElement | null>, skip = false): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element || seen || skip) return
    return whenSeen(element, () => setSeen(true))
  }, [ref, seen, skip])
  return seen
}

/** Lines of the reply excerpt on a subagent card. */
const REPLY_EXCERPT_LINES = 6

/**
 * The preview of a subagent on its card: the stats of the tree drawer's quick look ({@link quickLookHead}) and the start of its last reply.
 * - The reply comes from `session_previews.sql` with the drawer's params (`{ session: <tree top> }`), so the drawer, the rail and every card share one fetch. It starts when the first card is seen.
 * - The "Reply" label is a paragraph, not the hover card's `<h4>`: in the transcript a heading would skip levels.
 * - The excerpt is read-only Markdown (no links or controls in the tab order) and clips at {@link REPLY_EXCERPT_LINES} lines. Find skips it (`.agent-reply` in `find.ts`): the subagent's transcript holds the full reply.
 */
function SubagentPreview({ child }: { child: TreeNode }) {
  const context = useReader()
  const boxRef = useRef<HTMLDivElement>(null)
  const seen = useSeen(boxRef)
  const params = useMemo(() => ({ session: context.treeTop }), [context.treeTop])
  const query = useSavedQuery(SessionQuery.Previews, { params, enabled: seen && Boolean(context.treeTop) })
  const rows = query.isPlaceholderData ? undefined : query.data?.rows
  const preview = useMemo(
    () => parseRows(rows ?? [], previewSchema).find((item) => item.session_id === child.session_id),
    [rows, child.session_id],
  )
  const head = quickLookHead(child, undefined)
  return (
    <div ref={boxRef} className="agent-preview">
      <HoverStats stats={head.stats} />
      <section className="hc-section">
        <p className="hc-label">Reply</p>
        {preview?.response ? (
          <div className="agent-reply">
            <HoverExcerpt lines={REPLY_EXCERPT_LINES}>
              <Markdown text={preview.response} readOnly />
            </HoverExcerpt>
          </div>
        ) : (
          <p className="hc-note">
            {query.isError ? 'The reply did not load.' : rows ? 'This subagent has no reply.' : 'Loading the reply.'}
          </p>
        )}
      </section>
    </div>
  )
}

/**
 * A subagent's Agent or Task call. With its tree node, the card opens by default (not inside a subagent read in place) and shows the model, the {@link SubagentPreview}, the prompt, the "read here" panel with the transcript link, and the report.
 * - The node comes from `spawnMap`: a named agent (an agent team member) has one only through the spawn-result lookup of `session_tree.sql`.
 */
function AgentCard({ row, input, result, error, chips }: CardProps) {
  const context = useReader()
  const child = context.children.get(row.tool_call_id)
  const type = str(input?.subagent_type) || child?.agent_type || 'subagent'
  const description = str(input?.description) || child?.agent_description
  const prompt = str(input?.prompt)
  const rich = Boolean(child) && !context.nested
  return (
    <ToolShell
      row={row}
      look={ToolLook.Agent}
      name={row.tool_name === ToolName.Agent || row.tool_name === ToolName.Task ? 'Subagent' : row.tool_name}
      mark={child ? <HarnessMark harness={child.harness} model={child.model} title /> : undefined}
      preview={description}
      error={error}
      open={error || rich}
      className="agent-card"
      badges={
        <>
          <Chip mono>{type}</Chip>
          {child?.model ? <Chip mono>{child.model}</Chip> : null}
          {chips}
        </>
      }
    >
      {description ? <p className="tcard-desc">{description}</p> : null}
      {child && rich ? <SubagentPreview child={child} /> : null}
      {prompt ? (
        <details className="disclose t-fold">
          <summary>Prompt to the subagent, {countOf(lineCount(prompt), 'line', 'lines')}</summary>
          <p className="plain">{prompt}</p>
        </details>
      ) : null}
      {child && rich ? <SubagentInline child={child} /> : null}
      <details className="disclose t-fold">
        <summary>Report from the subagent{result ? `, ${countOf(result.lines, 'line', 'lines')}` : ''}</summary>
        <ToolOutput result={result} label="Report" markdown display={agyDisplayOf(row)} />
        {isAgyRow(row) ? <ToolResultMedia row={row} /> : null}
      </details>
    </ToolShell>
  )
}

/**
 * A Workflow call whose run is in the tree: a small, view-only form of the workflow view, and a link to the full view.
 * - The head: the run's name, its agent count, its completion status and its run time. The body: the summary, the totals line ({@link WorkflowTotals}) and the chart ({@link WorkflowGanttPreview}).
 * - The card opens by default (not inside a subagent read in place). It loads `workflow_runs.sql` when it is seen. Until rows arrive, the phases show as one line, so find still matches them.
 * - The run has no transcript of its own, so it has no "read here" panel; its agents are in its view.
 */
function WorkflowCard({ row, result, error, run }: CardProps & { run: TreeNode }) {
  const context = useReader()
  const boxRef = useRef<HTMLDivElement>(null)
  const seen = useSeen(boxRef, context.nested)
  const params = useMemo(() => ({ node: run.session_id }), [run.session_id])
  const query = useSavedQuery(SessionQuery.WorkflowRuns, { params, enabled: seen })
  const runs = useMemo(
    () => (query.isPlaceholderData ? [] : parseRows(query.data?.rows ?? [], workflowRunSchema)),
    [query.data, query.isPlaceholderData],
  )
  const ran = durationSeconds(run)
  const ms = row.duration_ms ?? row.wall_ms
  return (
    <ToolShell
      row={row}
      look={ToolLook.Agent}
      name="Workflow run"
      mark={<WorkflowIcon aria-hidden className="tcard-icon" />}
      preview={nodeName(run)}
      error={error}
      open={error || !context.nested}
      className="agent-card"
      badges={
        <>
          <Chip>{countOf(run.agents, 'agent', 'agents')}</Chip>
          {run.workflow_status ? <Chip>{run.workflow_status}</Chip> : null}
          {ran !== null ? (
            <Chip className="chip-duration">Ran {formatSeconds(ran)}</Chip>
          ) : ms !== null ? (
            <Chip className="chip-duration">Started in {formatMs(ms)}</Chip>
          ) : null}
        </>
      }
    >
      <div ref={boxRef} className="workflow-card">
        {run.agent_description ? <p className="tcard-desc">{run.agent_description}</p> : null}
        <WorkflowTotals workflow={run} />
        {runs.length > 0 ? (
          <WorkflowGanttPreview workflow={run} runs={runs} />
        ) : run.phases.length > 0 ? (
          <p className="t-muted">Phases in start order: {run.phases.join(', ')}.</p>
        ) : null}
      </div>
      {!context.nested ? (
        <div className="agent-actions">
          <TreeNodePreview node={run}>
            <Link
              to="/session/$id"
              params={{ id: context.routeId }}
              search={nodeSearch(run.session_id, context.defaultNode)}
            >
              <WorkflowMark /> Open the workflow run ({countOf(run.agents, 'agent', 'agents')})
            </Link>
          </TreeNodePreview>
        </div>
      ) : null}
      <details className="disclose t-fold">
        <summary>Launch result{result ? `, ${countOf(result.lines, 'line', 'lines')}` : ''}</summary>
        <ToolOutput result={result} label="Launch result" />
      </details>
    </ToolShell>
  )
}

/* ---------- T3 Code tools (docs/specs/t3-tools-reader) ---------- */

/** The props of a T3 Code card: the call's tool and group, and the JSON of its result (null for a cut or plain result). */
type T3CardProps = CardProps & { call: T3Tool; json: Record<string, unknown> | null }

/** The "T3 Code" chip of a T3 Code card head. It replaces the MCP source chip, which names the server with a native tooltip. */
function T3Chip() {
  return <Chip mono>T3 Code</Chip>
}

/** A link to another node of this tree, with its harness mark and the tree drawer's preview card. */
function NodeLink({ node, children }: { node: TreeNode; children: ReactNode }) {
  const context = useReader()
  return (
    <TreeNodePreview node={node}>
      <Link
        to="/session/$id"
        params={{ id: context.routeId }}
        search={nodeSearch(node.session_id, context.defaultNode)}
      >
        <HarnessMark harness={node.harness} model={node.model} title /> {children}
      </Link>
    </TreeNodePreview>
  )
}

/** The name of a T3 Code thread's node: its title first, because {@link nodeName} calls the tree's top "Main session". */
const threadName = (node: TreeNode): string => node.title || nodeName(node)

/** "Thread <id> is not in this session tree.": a thread that a call names but the tree does not hold. */
function OtherThread({ thread }: { thread: string }) {
  return (
    <p className="t-muted">
      Thread <code>{thread}</code> is not in this session tree.
    </p>
  )
}

/** The recorded result of a T3 Code call in a closed fold. */
function T3ResultFold({ result }: { result: ToolResult | null }) {
  return (
    <details className="disclose t-fold">
      <summary>Result{result ? `, ${countOf(result.lines, 'line', 'lines')}` : ''}</summary>
      <ToolOutput result={result} label="Result" />
    </details>
  )
}

/**
 * `delegate_task`, `t3_thread_launch`, `create_threads`: the agent card of the session that the call started.
 * - The result names the new thread (`childThreadId` or `threadId`). With its node in the tree, the card opens and shows the node's mark, model, preview and "read here" panel, as {@link AgentCard} does.
 * - Inside a subagent read in place, or without a node, it shows the title, the task and the thread id.
 */
function T3ChildCard({ row, input, result, error, chips, call, json }: T3CardProps) {
  const context = useReader()
  const thread = childThreadOf(json)
  const child = thread ? context.threads.get(thread) : undefined
  const rich = Boolean(child) && !context.nested
  const summary = t3Summary(call, input, json)
  const title = str(input?.title) || linkTitle(json) || (child ? threadName(child) : '')
  const task = str(input?.task) || str(input?.message)
  const status = t3Status(json)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Agent}
      name={summary.action}
      mark={child ? <HarnessMark harness={child.harness} model={child.model} title /> : undefined}
      preview={title}
      error={error}
      open={error || rich}
      className="agent-card"
      badges={
        <>
          <T3Chip />
          {status ? <Chip>{status}</Chip> : null}
          {child?.model ? <Chip mono>{child.model}</Chip> : null}
          {chips}
        </>
      }
    >
      {title ? <p className="tcard-desc">{title}</p> : null}
      {child && rich ? <SubagentPreview child={child} /> : null}
      {task ? (
        <details className="disclose t-fold">
          <summary>
            {input?.task ? 'Task' : 'First message'}, {countOf(lineCount(task), 'line', 'lines')}
          </summary>
          <p className="plain">{task}</p>
        </details>
      ) : null}
      {child && rich ? <SubagentInline child={child} /> : thread && !child ? <OtherThread thread={thread} /> : null}
      <T3ResultFold result={result} />
    </ToolShell>
  )
}

/** `t3_thread_send`: the message, its mode and delivery, and a link to the receiving session when the tree holds its thread. */
function T3MessageCard({ row, input, result, error, chips, call, json }: T3CardProps) {
  const context = useReader()
  const thread = targetThreadOf(input, json)
  const target = thread ? context.threads.get(thread) : undefined
  const title = (target ? threadName(target) : '') || linkTitle(json) || thread
  const message = str(input?.message)
  const mode = str(input?.mode)
  const delivery = str(json?.delivery)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Agent}
      name={t3Summary(call, input, json).action}
      preview={title}
      error={error}
      open={error}
      badges={
        <>
          <T3Chip />
          {mode ? <Chip>{mode}</Chip> : null}
          {delivery ? <Chip>{delivery}</Chip> : null}
          {chips}
        </>
      }
    >
      {message ? <ClampedMarkdown text={message} lines={TEXT_CLAMP_LINES} breaks subject="of the message" /> : null}
      {target && !context.nested ? (
        <div className="agent-actions">
          <NodeLink node={target}>Open the receiving session</NodeLink>
        </div>
      ) : thread && !target ? (
        <OtherThread thread={thread} />
      ) : null}
      <T3ResultFold result={result} />
    </ToolShell>
  )
}

/** `request_secret`: the label, the reason, the delivery and the status. It never shows the recorded input or result, which can hold the secret. */
function T3SecretCard({ row, input, error, chips, call, json }: T3CardProps) {
  const summary = t3Summary(call, input, json)
  const reason = str(input?.reason)
  const delivery = str(input?.delivery)
  const status = t3Status(json)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Mcp}
      name={summary.action}
      preview={summary.subject}
      error={error}
      open={false}
      badges={
        <>
          <T3Chip />
          {delivery ? <Chip>{delivery}</Chip> : null}
          {status ? <Chip>{status}</Chip> : null}
          {chips}
        </>
      }
    >
      {reason ? <p className="tcard-desc">{reason}</p> : null}
      <p className="t-muted">This card does not show the secret, the recorded input or the result.</p>
    </ToolShell>
  )
}

/** `send_to_user`: the message as the user saw it, as Markdown with the reader's plugins, which show raw HTML as text. Open by default. */
function T3UserMessageCard({ row, input, result, error, chips, call, json }: T3CardProps) {
  const message = str(input?.message)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Mcp}
      name={t3Summary(call, input, json).action}
      preview={oneLine(message, 120)}
      error={error}
      open
      badges={
        <>
          <T3Chip />
          {chips}
        </>
      }
    >
      {message ? <ClampedMarkdown text={message} lines={TEXT_CLAMP_LINES} subject="of the message" /> : null}
      <T3ResultFold result={result} />
    </ToolShell>
  )
}

/** `html_preview`, `html_render`: the title or path, the size, the HTML source as folded code (never rendered), the result and its images. */
function T3PageCard({ row, input, result, error, chips, call, json }: T3CardProps) {
  /** A long page can pass the transcript's input cut: the recorded input loads the rest when the card opens or find reaches it. */
  const { decoded, loadInput } = useRecordedInput(row, input)
  const summary = t3Summary(call, decoded, json)
  const html = str(decoded?.html)
  const path = str(decoded?.path)
  const width = typeof decoded?.width === 'number' ? decoded.width : null
  const height = typeof decoded?.height === 'number' ? decoded.height : null
  return (
    <ToolShell
      row={row}
      look={ToolLook.Mcp}
      name={summary.action}
      preview={summary.subject || oneLine(html, 120)}
      error={error}
      open={error}
      onOpen={loadInput ? () => void loadInput() : undefined}
      badges={
        <>
          <T3Chip />
          {width !== null && height !== null ? <Chip>{`${formatNumber(width)} × ${formatNumber(height)}`}</Chip> : null}
          {chips}
        </>
      }
    >
      {html ? (
        <Section
          label={`HTML source, ${countOf(lineCount(html), 'line', 'lines')}`}
          copy={{ text: html, label: 'Copy the HTML source' }}
        >
          <FoldedCode text={html} keep={24} className="code" colors={{ lang: CodeLang.Html }} />
        </Section>
      ) : path ? (
        <p>
          File <code>{path}</code>
        </p>
      ) : null}
      <InputCut row={row} />
      <ToolOutput result={result} />
      <ToolResultMedia row={row} />
    </ToolShell>
  )
}

/** Every other T3 Code call: the action and subject in the head, a status chip, and the input and result of {@link GenericCard}. */
function T3ToolCard({ call, json, ...props }: T3CardProps) {
  const context = useReader()
  const summary = t3Summary(call, props.input, json)
  const status = t3Status(json)
  /** A thread action on a thread of this tree names the thread by its node, not by its long id. */
  const thread = call.group === T3Group.ThreadActions ? targetThreadOf(props.input, json) : ''
  const node = thread ? context.threads.get(thread) : undefined
  return (
    <GenericCard
      {...props}
      head={{
        name: summary.action,
        preview: node ? threadName(node) : summary.subject,
        badges: (
          <>
            <T3Chip />
            {status ? <Chip>{status}</Chip> : null}
          </>
        ),
      }}
    />
  )
}

/**
 * A T3 Code tool call (`mcp__t3-code__<tool>`), in a Claude Code or a Codex transcript: the card of its group ({@link T3Group}).
 * - A result with `_tag` marks the card as failed: a Codex direct call has no error flag of its own.
 */
function T3Card(props: CardProps & { call: T3Tool }) {
  const json = useMemo(() => (props.result ? t3Json(props.result.text) : null), [props.result])
  const shared: T3CardProps = { ...props, json, error: props.error || t3Failed(json) }
  switch (props.call.group) {
    case T3Group.ChildAgents:
      return <T3ChildCard {...shared} />
    case T3Group.ThreadMessages:
      return <T3MessageCard {...shared} />
    case T3Group.Secrets:
      return <T3SecretCard {...shared} />
    case T3Group.MessageToUser:
      return <T3UserMessageCard {...shared} />
    case T3Group.RenderedPages:
      return <T3PageCard {...shared} />
    default:
      return <T3ToolCard {...shared} />
  }
}

interface CardProps {
  row: TranscriptRow
  input: Record<string, unknown> | null
  result: ToolResult | null
  error: boolean
  /** The chips at the end of the card head: the duration, and "from code" for a tool call of code whose code card is on another page. */
  chips: ReactNode
}

function ToolCard({ row: recorded }: { row: TranscriptRow }) {
  const context = useReader()
  const runs = useContext(CodeRunsContext)
  /** An Antigravity call gets the exit code, the run time and the path that the cards read (`antigravity-tools.ts`). Other rows stay as they are. */
  const row = useMemo(() => agyRow(recorded), [recorded])
  const input = useMemo(() => decodeInput(row, row.tool_input), [row])
  const run = runs.byCall.get(row.n)
  if (run) return <CodeCard run={run} />
  if (isPollCall(row)) return <PollRow row={row} />
  const result = resultOf(row)
  const error =
    Boolean(result?.error) || row.otel_success === 'false' || (row.exit_code !== null && row.exit_code !== 0)
  const ms = row.duration_ms ?? row.wall_ms
  const chips = (
    <>
      {ms !== null ? <Chip className="chip-duration">{formatMs(ms)}</Chip> : null}
      {runs.orphans.has(row.n) ? <Chip>from code</Chip> : null}
    </>
  )
  const props: CardProps = { row, input, result, error, chips }
  const name = row.tool_name
  if (isAgyRow(row)) return <AgyToolCard props={props} />
  if (name === CodeTool.Repl && row.tool_call_id.startsWith(CodeCallId.ErrorPrefix)) return <CodeErrorCard {...props} />
  if (SHELL_TOOLS.has(name)) return <ShellCard {...props} />
  if (name === ToolName.ApplyPatch) return <PatchCard {...props} />
  if (name === ToolName.Edit || name === ToolName.MultiEdit) return <EditCard {...props} />
  if (name === ToolName.Write) return <WriteCard {...props} />
  if ((name === ToolName.Read || name === ToolName.ReadFile) && input) return <ReadCard {...props} />
  if ((name === ToolName.Grep || name === ToolName.Glob) && input) return <SearchCard {...props} />
  const t3 = t3Tool(name)
  if (t3) return <T3Card {...props} call={t3} />
  const child = context.children.get(row.tool_call_id)
  if (child && isWorkflow(child)) return <WorkflowCard {...props} run={child} />
  if (name === ToolName.Agent || name === ToolName.Task || child) return <AgentCard {...props} />
  if (name === ToolName.TodoWrite && Array.isArray(input?.todos)) return <TodoCard {...props} />
  if (isQuestionTool(name)) return <QuestionCard {...props} />
  return <GenericCard {...props} />
}

/* ---------- Antigravity (agy) tools ---------- */

/**
 * The card of an Antigravity call: the card of the matching Claude Code tool for a shell command, a file read, write or edit, the
 * step list and a subagent, and a card of its own for a message, a web search and an image.
 * <agent>`antigravity-tools.ts` maps the names and keys. A new agy tool shows in {@link GenericCard}.</agent>
 */
function AgyToolCard({ props }: { props: CardProps }) {
  const { input } = props
  switch (agyCardOf(props.row.tool_name)) {
    case AgyCard.Shell:
      return <ShellCard {...props} />
    case AgyCard.Read:
      return input ? <ReadCard {...props} /> : <GenericCard {...props} />
    case AgyCard.Write:
      return <WriteCard {...props} />
    case AgyCard.Edit:
      return <EditCard {...props} />
    case AgyCard.Steps:
      return Array.isArray(input?.todos) ? <TodoCard {...props} /> : <GenericCard {...props} />
    case AgyCard.Subagent:
      return <AgentCard {...props} />
    case AgyCard.Message:
      return <AgyMessageCard {...props} />
    case AgyCard.WebSearch:
      return <AgyWebSearchCard {...props} />
    case AgyCard.Image:
      return <AgyImageCard {...props} />
    default:
      return <GenericCard {...props} />
  }
}

/** `send_message`: a message to another conversation, for example a subagent's report to its parent. The message shows as Markdown. */
function AgyMessageCard({ row, input, result, error, chips }: CardProps) {
  const recipient = str(input?.Recipient)
  const message = str(input?.Message)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Agent}
      name={<UseTool name={row.tool_name} />}
      preview={oneLine(message, 120)}
      error={error}
      open={error}
      badges={
        <>
          {recipient ? <Chip mono>{`to ${recipient.slice(0, 8)}`}</Chip> : null}
          {chips}
        </>
      }
    >
      <Section
        label={`Message, ${countOf(lineCount(message), 'line', 'lines')}`}
        copy={{ text: message, label: 'Copy the message' }}
      >
        <Markdown text={message} />
      </Section>
      <ToolOutput result={result} label="Result" display={agyDisplayOf(row)} />
      <ToolResultMedia row={row} />
    </ToolShell>
  )
}

/** `search_web`: the query, the site filter and the answer as Markdown with its links. */
function AgyWebSearchCard({ row, input, result, error, chips }: CardProps) {
  const query = str(input?.query)
  const domain = str(input?.domain)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Search}
      name={<UseTool name={row.tool_name} />}
      preview={oneLine(query, 120)}
      error={error}
      open={error}
      badges={
        <>
          {domain ? <Chip mono>{domain}</Chip> : null}
          {chips}
        </>
      }
    >
      <ToolOutput result={result} label="Results" markdown display={agyDisplayOf(row)} />
      <ToolResultMedia row={row} />
    </ToolShell>
  )
}

/** `generate_image`: the prompt, the image name and the aspect ratio, and the image that the collector stored (`antigravity-media`). */
function AgyImageCard({ row, input, result, error, chips }: CardProps) {
  const prompt = str(input?.Prompt)
  const ratio = str(input?.AspectRatio)
  return (
    <ToolShell
      row={row}
      look={ToolLook.Image}
      name={<UseTool name={row.tool_name} />}
      preview={str(input?.ImageName) || oneLine(prompt, 120)}
      error={error}
      open
      badges={
        <>
          {ratio ? <Chip mono>{ratio}</Chip> : null}
          {chips}
        </>
      }
    >
      {prompt ? <p className="tcard-desc">{prompt}</p> : null}
      <ToolResultMedia row={row} />
      <ToolOutput result={result} label="Result" display={agyDisplayOf(row)} />
    </ToolShell>
  )
}

/* ---------- Code Mode (U18) ---------- */

/** The code runs of the rows that the nearest {@link TurnList} renders. */
const CodeRunsContext = createContext<CodeRuns>({ byCall: new Map(), owner: new Map(), orphans: new Set() })

/** True inside a code card: its inner tool cards start closed, also a failed one. */
const InnerCards = createContext(false)

/** "Code #3: failed, 1.2 s" for one event of a Poll. */
function eventLine(event: CodeEvent): string {
  const how = event.error !== null ? 'failed' : event.result !== null ? 'finished' : event.status || 'no status'
  return `Code ${event.run === null ? '' : `#${event.run}`}: ${how}${event.ms === null ? '' : `, ${formatMs(event.ms)}`}`
}

/**
 * The result or the error of one code run, as text in a code block, never as HTML.
 * - The event text can be cut ({@link EventSource}): the fold's "Show the rest" loads the full delivery and reads the event again.
 * - Without an event, the run's direct result or its first code error shows.
 * - Each code error line with a text that this block does not hold shows below it ({@link extraCodeErrors}), so no part vanishes.
 * - `anchors`: parts that show here (code errors, event parts). Each gets a `.code-part` mark, so a `?part=` link and `j`/`k` targets land here.
 */
function CodeResult({
  run,
  source,
  event,
  anchors,
}: {
  run: CodeRun | null
  source: EventSource | null
  event: CodeEvent | null
  anchors: readonly TranscriptRow[]
}) {
  const context = useReader()
  const [text, setFull] = useFullText(source?.text ?? '')
  const full = useMemo(
    () => (source && event ? (parseEvents(text).find((item) => item.run === event.run) ?? event) : event),
    [source, text, event],
  )
  const loadRest =
    source && full && !full.complete
      ? fullTextLoader({ chars: source.chars, shown: text, nodeId: context.nodeId, uid: source.uid, onFull: setFull })
      : undefined
  useLoadForFind(source?.uid ?? '', loadRest)
  const marks = anchors.map((row) => <span key={row.n} className="code-part" data-n={row.n} data-uid={row.part_uid} />)
  const body = full
    ? (full.error ?? full.result ?? '')
    : run?.direct
      ? run.direct.text
      : (run?.errors[0]?.result_text ?? null)
  const error = full ? full.error !== null : run?.direct ? run.direct.error : Boolean(run?.errors.length)
  if (body === null) {
    return (
      <div className="code-result">
        {marks}
        <p className="t-muted">No result for this code run on this page.</p>
      </div>
    )
  }
  const label = error ? 'Error' : 'Result'
  const moreErrors = run ? extraCodeErrors(run, body) : []
  return (
    <div className="code-result">
      {marks}
      <Section
        label={`${label}, ${countOf(lineCount(body), 'line', 'lines')}`}
        copy={{ text: body, label: `Copy the ${label.toLowerCase()}` }}
      >
        {body ? (
          <FoldedCode text={body} keep={40} className={`code wrap${error ? ' err' : ''}`} loadRest={loadRest} />
        ) : (
          <p className="t-muted">(empty)</p>
        )}
      </Section>
      {moreErrors.map((item) => (
        <Section
          key={item}
          label={`Code error, ${countOf(lineCount(item), 'line', 'lines')}`}
          copy={{ text: item, label: 'Copy the code error' }}
        >
          <FoldedCode text={item} keep={40} className="code wrap err" />
        </Section>
      ))}
    </div>
  )
}

/**
 * One piece of code that Code Mode ran, in place of the "REPL" card: the code, the tool calls that it made, and its result.
 * - Open by default only when the run failed. The inner tool cards start closed ({@link InnerCards}).
 * - Each inner part is a `.code-part` with its own `data-n`: `Reader.tsx` `showN` opens the card for a `?part=` link to it.
 */
function CodeCard({ run }: { run: CodeRun }) {
  const { call } = run
  const input = useMemo(() => parseObject(call.tool_input), [call.tool_input])
  const { text, decoded, loadInput } = useRecordedInput(call, input)
  const code = str(decoded?.code) || text
  const description = str(decoded?.description)
  const loadCode = loadInput
    ? async () => {
        const raw = await loadInput()
        return str(parseObject(raw)?.code) || raw
      }
    : undefined
  const failed = codeFailed(run)
  const names = codeToolNames(run)
  const inner = [...run.calls, ...run.skills].sort((a, b) => a.n - b.n)
  const ms = run.event?.ms ?? null
  return (
    <ToolShell
      row={call}
      look={ToolLook.Code}
      name="Code"
      preview={description || oneLine(code, 120)}
      previewLanguage={!description && decoded ? CodeLang.JavaScript : null}
      error={failed}
      open={failed}
      badges={
        <>
          {run.number !== null ? <Chip mono>#{run.number}</Chip> : null}
          {run.calls.length ? (
            <Chip>{`${countOf(run.calls.length, 'tool', 'tools')}: ${names.join(', ')}`}</Chip>
          ) : null}
          {ms !== null ? <Chip className="chip-duration">{formatMs(ms)}</Chip> : null}
          {failed ? (
            <span className="badge" data-tone="error">
              Failed
            </span>
          ) : codeUnfinished(run) ? (
            <Chip>No result on this page</Chip>
          ) : null}
        </>
      }
    >
      <Section
        label={`Code, ${countOf(lineCount(code), 'line', 'lines')}`}
        copy={{ text: code, label: 'Copy the code', load: loadCode }}
      >
        <FoldedCode text={code} keep={40} className="code" colors={decoded ? JS_COLORS : null} loadRest={loadCode} />
      </Section>
      {inner.length ? (
        <Section label="Tool calls from this code">
          <InnerCards value>
            <div className="code-calls">
              {inner.map((row) => (
                <div key={row.n} className="code-part" data-n={row.n} data-uid={row.part_uid}>
                  {row.part_type === PartType.ToolCall ? <ToolCard row={row} /> : <TextPart row={row} />}
                </div>
              ))}
            </div>
          </InnerCards>
        </Section>
      ) : null}
      <CodeResult run={run} source={run.eventSource} event={run.event} anchors={[...run.errors, ...run.eventParts]} />
    </ToolShell>
  )
}

/** A code error line whose code card is on another page: a normal card with the "from code" chip. */
function CodeErrorCard({ row, result, chips }: CardProps) {
  return (
    <ToolShell
      row={row}
      look={ToolLook.Code}
      name="Code error"
      preview={oneLine(result?.text ?? '', 120)}
      error
      open={(result?.lines ?? 0) <= 40}
      badges={chips}
    >
      <ToolOutput result={result} label="Error" />
    </ToolShell>
  )
}

/** An event part whose code card is on another page. */
function EventPart({ row }: { row: TranscriptRow }) {
  const event = useMemo(() => parseEvents(row.text)[0] ?? null, [row.text])
  const error = event?.error != null
  return (
    <ToolShell
      row={row}
      look={ToolLook.Code}
      name="Code result"
      preview={event?.run != null ? `#${event.run}` : undefined}
      error={error}
      open={error}
      badges={
        <>
          {event?.ms != null ? <Chip className="chip-duration">{formatMs(event.ms)}</Chip> : null}
          <Chip>from code</Chip>
        </>
      }
    >
      <CodeResult
        run={null}
        source={{ n: row.n, uid: row.part_uid, text: row.text, chars: row.text_chars }}
        event={event}
        anchors={[]}
      />
    </ToolShell>
  )
}

/**
 * A Poll call as one quiet row, like the thinking row: "Poll: result of code #3". Open, it lists the events. The `<system>` line never shows.
 * - The events attach to their code cards ({@link codeRuns}); this row only names them.
 */
function PollRow({ row }: { row: TranscriptRow }) {
  const events = useMemo(() => pollEvents(row), [row])
  const numbers = events.flatMap((event) => (event.run === null ? [] : [`#${event.run}`]))
  if (!events.length) {
    return (
      <div className="thinking" data-kind={EventLook.Poll.kind}>
        <p className="thinking-head static">
          <RefreshCwIcon aria-hidden className="row-icon" />
          Poll: no event
        </p>
        <PartTime row={row} className="thinking-time" />
      </div>
    )
  }
  return (
    <div className="thinking" data-kind={EventLook.Poll.kind}>
      <details className="disclose thinking-details">
        <summary className="thinking-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          <RefreshCwIcon aria-hidden className="row-icon" />
          {numbers.length
            ? `Poll: ${numbers.length > 1 ? 'results' : 'result'} of code ${numbers.join(', ')}`
            : `Poll: ${countOf(events.length, 'event', 'events')}`}
        </summary>
        <ul className="thinking-body poll-events">
          {events.map((event, index) => (
            <li key={index}>{eventLine(event)}</li>
          ))}
        </ul>
      </details>
      <PartTime row={row} className="thinking-time" />
    </div>
  )
}

/* ---------- Text, thinking, results ---------- */

/** The label of each injected text kind (reader audit R3). */
const INJECTED_TEXT: Readonly<Record<InjectedKind, string>> = {
  [InjectedKind.Skill]: 'Skill text',
  [InjectedKind.Command]: 'Command context',
  [InjectedKind.System]: 'System message',
}

/** Prompts and replies clip after about this many lines behind "Read more" (spec U11: the user asked for 10 to 15). */
const TEXT_CLAMP_LINES = 12

/** Codex question calls and the user messages that answer them, for the rows of the nearest {@link TurnList} (`event-text.ts` `pairQuestions`). */
const QuestionPairsContext = createContext<QuestionPairs>({ answerOf: new Map(), questionOf: new Map() })

/** The highest part number of each T3 Code section in the rows of the nearest {@link TurnList}, so a card can say "part 1 of 3" (`event-text.ts` `t3Totals`). */
const T3TotalsContext = createContext<ReadonlyMap<string, number>>(new Map())

function EncryptedBadge({ row }: { row: TranscriptRow }) {
  return row.thinking_encrypted ? (
    <span className="badge">encrypted, {formatNumber(row.encrypted_bytes)} bytes</span>
  ) : null
}

/**
 * A text card head: the icon chip of its event type and the label on the left, the permalink time on the right.
 * - `tools`: controls before the time, for example the Formatted and Raw switch.
 */
function CardHead({
  row,
  label,
  extra,
  look,
  tools,
}: {
  row: TranscriptRow
  label: ReactNode
  extra?: ReactNode
  look: EventLook
  tools?: ReactNode
}) {
  return (
    <header className="tbox-head">
      <look.icon aria-hidden className="row-icon" />
      <span className="tbox-label">{label}</span>
      {extra}
      <span className="spacer" />
      {tools}
      <PartTime row={row} />
    </header>
  )
}

/**
 * Markdown that renders as plain text until its block is open and near the viewport ({@link whenSeen}).
 * - Thinking rows and injected text start closed, and a page can hold many of them, so the Markdown parse waits for the first open.
 * - The plain text is in the page from the start, so browser find and the reader's find reach a closed block.
 */
function LazyMarkdown({ text, className }: { text: string; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = boxRef.current
    if (!element || seen) return
    return whenSeen(element, () => setSeen(true))
  }, [seen])
  return (
    <div ref={boxRef}>{seen ? <Markdown text={text} className={className} /> : <p className="plain">{text}</p>}</div>
  )
}

/** A text as recorded (the Raw view): plain text in a code well that wraps, folded after 40 lines, with the load of a cut rest. */
function RawText({
  text,
  loadRest,
  colors,
}: {
  text: string
  loadRest?: (() => Promise<unknown>) | undefined
  colors?: CodeColors | null
}) {
  return <FoldedCode text={text} keep={40} className="code wrap raw-text" colors={colors ?? null} loadRest={loadRest} />
}

/** The first row of an open text card: the Formatted and Raw switch, then the copy action for the recorded text. */
function BodyTools({
  view,
  onView,
  text,
  load,
  subject,
}: {
  view: TextView
  onView: (view: TextView) => void
  text: string
  load?: (() => Promise<string>) | undefined
  subject: string
}) {
  return (
    <div className="t-body-tools">
      <FormatSwitch view={view} onChange={onView} subject={subject} />
      <CopyButton text={text} label={`Copy ${subject}`} load={load} />
    </div>
  )
}

/** The mark of T3 Code in the icon column: its monogram on the chip of the event. */
function T3Mark() {
  return (
    <span className="row-icon t3-mark" aria-hidden="true">
      T3
    </span>
  )
}

/** A short note of the harness as one quiet line (`event-text.ts` `isShortNote`): its name and its text, with no card body. */
function NoteLine({ row, look, label, text }: { row: TranscriptRow; look: EventLook; label: string; text: string }) {
  return (
    <div className="thinking note-line" data-kind={look.kind}>
      <p className="thinking-head static">
        <look.icon aria-hidden className="row-icon" />
        <span className="injected-label">{label}</span>
        <span className="injected-preview note-text" title={text}>
          {text}
        </span>
      </p>
      <PartTime row={row} className="thinking-time" />
    </div>
  )
}

/**
 * Text that a tool or the harness injected (reader audit R3): a closed card with its label and a one-line preview.
 * - A text that starts with a tag (`<recommended_plugins>`) is named by it: "Developer message: Recommended Plugins". The Formatted view shows the text inside the tag as Markdown ({@link leadingTag}).
 * - A T3 Code section (`<t3_code_orchestration_01>`) shows the T3 mark and "Orchestration, part 1 of 3" ({@link t3Section}).
 * - A short note (`<current_time_reminder>`) is one quiet line ({@link NoteLine}).
 * - Open, the body has the Formatted and Raw switch. Raw is the recorded text, with the tag.
 * - The one-line preview hides while the block is open (R22). The T3 part number stays.
 */
function InjectedPart({
  row,
  label,
  look,
  text,
  full,
  loadRest,
}: {
  row: TranscriptRow
  label: string
  look: EventLook
  text: string
  full: ReactNode
  loadRest: (() => Promise<string>) | undefined
}) {
  const [view, setView] = useTextView()
  const totals = useContext(T3TotalsContext)
  const tag = useMemo(() => leadingTag(text), [text])
  const t3 = tag ? t3Section(tag.tag) : null
  if (tag && !t3 && isShortNote(tag)) return <NoteLine row={row} look={look} label={tag.title} text={tag.body} />
  const tagged = tag?.body ?? text
  const userMedia = row.role === PartRole.User && hasPromptMedia(tagged)
  const body = userMedia ? promptBodyOf(tagged) : tagged
  const total = t3 ? totals.get(t3.key) : undefined
  const cardLook = t3 ? EventLook.T3 : look
  const title = t3 ? 'T3 Code' : tag ? `${label}: ${tag.title}` : label
  return (
    <div className="injected" data-kind={cardLook.kind}>
      <details className="disclose injected-details">
        <summary className="injected-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          {t3 ? <T3Mark /> : <look.icon aria-hidden className="row-icon" />}
          <span className="injected-label" title={title}>
            {title}
          </span>
          {t3 ? (
            <span className="injected-detail">
              {t3.name}
              {t3.index ? `, part ${t3.index}${total && total >= t3.index ? ` of ${total}` : ''}` : ''}
            </span>
          ) : null}
          <span className="injected-preview">{oneLine(body, 160)}</span>
          <EncryptedBadge row={row} />
        </summary>
        <div className="injected-body">
          <BodyTools view={view} onView={setView} text={text} load={loadRest} subject="the text" />
          {view === TextView.Formatted ? (
            <>
              <LazyMarkdown text={body} />
              {full}
            </>
          ) : (
            <RawText text={text} loadRest={loadRest} />
          )}
          {row.role === PartRole.User ? <PromptAttachments row={row} text={text} /> : null}
        </div>
      </details>
      <PartTime row={row} className="injected-time" />
    </div>
  )
}

/** The icon of each notice kind on the card head. */
const TASK_KIND_ICON: Readonly<Record<TaskKind, typeof WorkflowIcon>> = {
  [TaskKind.Command]: TerminalIcon,
  [TaskKind.Workflow]: WorkflowIcon,
  [TaskKind.Agent]: BotIcon,
  [TaskKind.Other]: BellIcon,
}

/** A usage count in words: a run time as a duration, a token count compact, other counts in full. */
function usageStat(key: string, value: number): HoverStat {
  const shown =
    key === USAGE_DURATION_KEY ? formatMs(value) : /tokens/.test(key) ? formatCompact(value) : formatNumber(value)
  return { value: shown, label: usageLabel(key), alert: USAGE_ERROR_KEYS.has(key) && value > 0 }
}

/**
 * A `<task-notification>` that Claude Code adds when a background task ends ({@link parseTaskNotice}): a closed card, as other injected text.
 * - The head: "Task notification", the kind, the status (red for failed or killed) and a one-line summary that find skips.
 * - The body (Formatted): the full summary, the ids and the output file, the note, the links, every usage count, every other tag, the result (Markdown) and the diagnostics. Raw keeps the recorded text.
 * - Links: the run or the subagent of the call (`children`), and "Go to the call", found by `spawn_call.sql` when the card opens.
 * - The transcript cuts a long notice. The card parses the text that it has, and the full-text button loads the rest.
 */
function TaskNoticePart({
  row,
  text,
  notice,
  full,
  loadRest,
}: {
  row: TranscriptRow
  text: string
  notice: TaskNotice
  full: ReactNode
  loadRest: (() => Promise<string>) | undefined
}) {
  const context = useReader()
  const [view, setView] = useTextView()
  const [opened, setOpened] = useState(false)
  const child = notice.toolUseId ? context.children.get(notice.toolUseId) : undefined
  const callParams = useMemo(
    () => ({ node: context.nodeId, call: notice.toolUseId }),
    [context.nodeId, notice.toolUseId],
  )
  const callQuery = useSavedQuery(SessionQuery.SpawnCall, {
    params: callParams,
    enabled: opened && Boolean(notice.toolUseId),
  })
  const callUid = callQuery.isPlaceholderData
    ? ''
    : (parseRows(callQuery.data?.rows ?? [], spawnCallSchema)[0]?.part_uid ?? '')
  const failed = isFailedStatus(notice.status)
  const KindIcon = TASK_KIND_ICON[notice.kind]
  const facts = [
    ...notice.taskIds.map((id) => ({ label: notice.taskIds.length > 1 ? 'Task' : 'Task ID', value: id })),
    ...(notice.toolUseId ? [{ label: 'Tool call', value: notice.toolUseId }] : []),
    ...(notice.outputFile ? [{ label: 'Output file', value: notice.outputFile }] : []),
    ...notice.extra.map((field) => ({ label: titleCase(field.tag), value: field.value })),
  ]
  const stats = notice.usage ? [...notice.usage].map(([key, value]) => usageStat(key, value)) : []
  return (
    <div className="injected task-notice" data-kind={EventLook.System.kind}>
      <details className="disclose injected-details" onToggle={(event) => event.currentTarget.open && setOpened(true)}>
        <summary className="injected-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          <KindIcon aria-hidden className="row-icon" />
          <span className="injected-label">Task notification</span>
          <span className="injected-detail">{TASK_KIND_LABEL[notice.kind]}</span>
          {notice.status ? (
            <span className="badge" data-tone={failed ? BadgeTone.Error : undefined}>
              {notice.status}
            </span>
          ) : null}
          {notice.summary ? <span className="injected-preview">{oneLine(notice.summary, 160)}</span> : null}
        </summary>
        <div className="injected-body">
          <BodyTools view={view} onView={setView} text={text} load={loadRest} subject="the notice" />
          {view === TextView.Formatted ? (
            <>
              {notice.summary ? <p className="task-notice-summary">{notice.summary}</p> : null}
              {facts.length ? (
                <dl className="tree-facts task-notice-facts">
                  {facts.map((fact, index) => (
                    <div key={`${fact.label}-${index}`}>
                      <dt>{fact.label}</dt>
                      <dd>{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {notice.note ? <p className="t-muted">{notice.note}</p> : null}
              {child || callUid ? (
                <div className="agent-actions">
                  {child ? (
                    <TreeNodePreview node={child}>
                      <Link
                        to="/session/$id"
                        params={{ id: context.routeId }}
                        search={nodeSearch(child.session_id, context.defaultNode)}
                      >
                        {isWorkflow(child) ? (
                          <>
                            <WorkflowMark /> Open the workflow run
                          </>
                        ) : (
                          <>
                            <HarnessMark harness={child.harness} model={child.model} title /> Open the subagent
                            transcript
                          </>
                        )}
                      </Link>
                    </TreeNodePreview>
                  ) : null}
                  {callUid ? (
                    <Link to="/session/$id" params={{ id: context.routeId }} search={partSearch(context, callUid)}>
                      Go to the call
                    </Link>
                  ) : null}
                </div>
              ) : null}
              {stats.length ? <HoverStats stats={stats} limit={stats.length} /> : null}
              {notice.result ? (
                <details className="disclose t-fold">
                  <summary>
                    Result, {countOf(lineCount(notice.result), 'line', 'lines')}
                    {notice.resultCut ? ', cut' : ''}
                  </summary>
                  <LazyMarkdown text={notice.result} />
                </details>
              ) : null}
              {notice.diagnostics ? (
                <details className="disclose t-fold">
                  <summary>Diagnostics</summary>
                  <p className="plain">{notice.diagnostics}</p>
                </details>
              ) : null}
              {full}
            </>
          ) : (
            <RawText text={text} loadRest={loadRest} />
          )}
        </div>
      </details>
      <PartTime row={row} className="injected-time" />
    </div>
  )
}

/**
 * A message between Codex agents (`agent_message`, role `agent`): who sent it, its type, and the payload as Markdown ({@link parseAgentMessage}).
 * - Codex encrypts the payload of a `MESSAGE` record. The card then says so and starts closed.
 * - A readable payload starts open, clipped behind "Read more" as a reply is.
 */
function AgentMessagePart({
  row,
  text,
  full,
  loadRest,
}: {
  row: TranscriptRow
  text: string
  full: ReactNode
  loadRest: (() => Promise<string>) | undefined
}) {
  const [view, setView] = useTextView()
  const message = useMemo(() => parseAgentMessage(text), [text])
  const payload = message ? message.payload : text
  const look = EventLook.Agent
  return (
    <div className="injected agent-message" data-kind={look.kind}>
      <details className="disclose injected-details" open={Boolean(payload)}>
        <summary className="injected-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          <look.icon aria-hidden className="row-icon" />
          <span className="injected-label">Agent message</span>
          {message?.type ? <Chip>{message.typeLabel}</Chip> : null}
          {message?.sender ? (
            <span className="badge mono" title={`Sender ${message.sender}`}>
              from {taskName(message.sender)}
            </span>
          ) : null}
          {message?.task ? (
            <span className="badge mono" title={`Task ${message.task}`}>
              to {taskName(message.task)}
            </span>
          ) : null}
          {payload ? <span className="injected-preview">{oneLine(payload, 160)}</span> : null}
          <EncryptedBadge row={row} />
        </summary>
        <div className="injected-body">
          {payload ? (
            <>
              <BodyTools view={view} onView={setView} text={text} load={loadRest} subject="the message" />
              {view === TextView.Formatted ? (
                <ClampedMarkdown text={payload} lines={TEXT_CLAMP_LINES} subject="of the message" loadRest={loadRest} />
              ) : (
                <RawText text={text} loadRest={loadRest} />
              )}
            </>
          ) : (
            <>
              <p className="t-muted">
                The payload is encrypted in the record. Codex keeps the text of a message between its agents in
                encrypted form only.
              </p>
              {full}
            </>
          )}
        </div>
      </details>
      <PartTime row={row} className="injected-time" />
    </div>
  )
}

/** The compaction divider between turns (reader audit R18): a full-width line with the label and the time, and the summary behind a disclosure. */
function CompactionPart({ row }: { row: TranscriptRow }) {
  const context = useReader()
  const [text, setFull] = useFullText(row.text)
  const source = {
    chars: row.text_chars,
    shown: text,
    nodeId: context.nodeId,
    uid: row.part_uid,
    field: PartField.Text,
    onFull: setFull,
  }
  useLoadForFind(row.part_uid, fullTextLoader(source))
  return (
    <div className="tbox compaction" data-kind={EventLook.Compaction.kind}>
      <CardHead row={row} label="The context was compacted" look={EventLook.Compaction} />
      <details className="disclose t-fold compaction-fold">
        <summary>The summary that continues the session, {countOf(row.text_lines, 'line', 'lines')}</summary>
        <p className="plain">{text}</p>
        <FullTextButton {...source} />
      </details>
    </div>
  )
}

/**
 * One text part as the card of its event type.
 * - A prompt is the blue card with the "Prompt" label. A reply is the bright card with the "Reply" label: it is what the agent tells the user, so it never gets lost among the tool rows.
 * - A prompt that answers a Codex question is labelled "Answer", with a link to the question ({@link QuestionPairsContext}).
 * - Prompts and replies have the Formatted and Raw switch in their head. Formatted is Markdown, Raw is the recorded text.
 * - Injected text is a closed card ({@link InjectedPart}). A Codex agent message has its own card ({@link AgentMessagePart}).
 * - Text of any other role is a quiet box with the role as its label. A JSON text shows indented with JSON colors, with the switch.
 * <agent>`shell/events/events.css` gives each kind its tint through `--tint`. Keep one {@link CardHead} per card, so every time stands in the time column. The media of a prompt (WS8) attach in the prompt branch.</agent>
 */
function TextPart({ row }: { row: TranscriptRow }) {
  const context = useReader()
  const pairs = useContext(QuestionPairsContext)
  const [text, setFull] = useFullText(row.text)
  const [view, setView] = useTextView()
  const grouping = useMediaGrouping()
  const source = {
    chars: row.text_chars,
    shown: text,
    nodeId: context.nodeId,
    uid: row.part_uid,
    field: PartField.Text,
    onFull: setFull,
  }
  /** For the blocks without a clamp (injected text and other roles). Prompts and replies load the rest through their "Read more". */
  const full = <FullTextButton {...source} />
  const loadRest = fullTextLoader(source)
  useLoadForFind(row.part_uid, loadRest)
  /** A recorded type that the reader does not know stands ahead of the role: "System call", not "System message" ({@link textEventLabel}). */
  const recorded = recordedTypeLabel(row)
  const label = textEventLabel(row)
  const look = recorded ? EventLook.Recorded : (ROLE_LOOK[row.role] ?? EventLook.Other)
  /** Only a plain text part can be a prompt, a reply or injected text. A part with another recorded type keeps its own name. */
  const standardText = !row.part_type || row.part_type === PartType.Text
  /** A user text with T3 Code attachment markup (`<t3_context>`, `[Attached image …]`) is a prompt, also when it starts with the markup. */
  const userMedia = row.role === PartRole.User && hasPromptMedia(text)
  const kind = standardText && text ? injectedKind(row) : null
  const injected = kind === InjectedKind.System && userMedia ? null : kind
  const prompt = standardText && row.role === PartRole.User && !injected
  /** An empty prompt part that anchors the images of its message: the prompt card shows them, with no text (`emptyPromptView`). */
  const imagesOnly = prompt && emptyPromptView(row, grouping) === EmptyPromptView.Card
  /** A mid-turn message (`queued:<origin>` in `tool_input`): the marker is not input, and a message from the user gets a chip. */
  const queued = queuedOriginOf(row)
  const reply = standardText && row.role === PartRole.Assistant
  /** A message from another agent (Codex `agent_message`, recorded as `other`). */
  const agentMessage = row.role === PartRole.Agent && (standardText || row.part_type === PartType.Other)
  const json = useMemo(
    () => (!prompt && !reply && !agentMessage && !injected ? prettyJson(text) : null),
    [agentMessage, injected, prompt, reply, text],
  )
  /** A background task's notice gets its own card ({@link TaskNoticePart}); `injectedKind` still calls it System text. */
  const notice = useMemo(
    () => (standardText && row.role === PartRole.User && text ? parseTaskNotice(text) : null),
    [standardText, row.role, text],
  )
  if (notice) return <TaskNoticePart row={row} text={text} notice={notice} full={full} loadRest={loadRest} />
  if (injected) {
    /** A developer message keeps its own name and icon: {@link injectedKind} groups it with the system text only for the closed-row form. */
    const named = row.role === PartRole.Developer
    return (
      <InjectedPart
        row={row}
        label={named ? label : INJECTED_TEXT[injected]}
        look={named ? look : INJECTED_LOOK[injected]}
        text={text}
        full={full}
        loadRest={loadRest}
      />
    )
  }
  if (agentMessage && text) return <AgentMessagePart row={row} text={text} full={full} loadRest={loadRest} />
  if ((text || imagesOnly) && (prompt || reply)) {
    const cardLook = prompt ? EventLook.Prompt : EventLook.Reply
    const question = prompt ? pairs.questionOf.get(row.n) : undefined
    /** A message from another T3 Code thread (`t3_thread_send`, a launch): the head names the sender, and Formatted drops the prefix. Raw keeps it. */
    const sender = prompt ? parseSender(text) : null
    const senderNode = sender ? context.threads.get(sender.thread) : undefined
    const body = sender ? sender.body : text
    /** The Formatted view hides the T3 Code attachment markup. The attachments show in the gallery under the text, and Raw keeps the markup. */
    const formattedText = userMedia ? promptBodyOf(body) : body
    return (
      <div className={`tbox ${prompt ? 'prompt' : 'reply'}`} data-kind={cardLook.kind}>
        <CardHead
          row={row}
          label={
            question !== undefined
              ? 'Answer'
              : sender
                ? `Message from ${senderNode ? threadName(senderNode) : 'a T3 Code thread'}`
                : label
          }
          look={cardLook}
          extra={
            <>
              {sender && senderNode && !context.nested ? (
                <NodeLink node={senderNode}>Open the sending session</NodeLink>
              ) : sender && !senderNode ? (
                <Chip mono>{sender.thread}</Chip>
              ) : null}
              {question !== undefined ? (
                <button type="button" className="link-button" onClick={() => context.goToN(question)}>
                  Go to the question
                </button>
              ) : null}
              {queued === QueuedOrigin.Human ? <Chip>Sent while the agent worked</Chip> : null}
              <EncryptedBadge row={row} />
            </>
          }
          tools={<FormatSwitch view={view} onChange={setView} subject={prompt ? 'the prompt' : 'the reply'} />}
        />
        {view === TextView.Raw ? (
          <RawText text={text} loadRest={loadRest} />
        ) : formattedText ? (
          <ClampedMarkdown
            text={formattedText}
            lines={TEXT_CLAMP_LINES}
            breaks={prompt}
            subject={prompt ? 'of the prompt' : 'of the reply'}
            loadRest={loadRest}
          />
        ) : null}
        {prompt ? <PromptAttachments row={row} text={text} loadRest={loadRest} /> : null}
      </div>
    )
  }
  /** A Claude Code `document` block (an attached PDF): a user part recorded as `other` with no text. Its file shows through {@link DocumentPartMedia}. */
  const attachedDocument = row.role === PartRole.User && row.part_type === PartType.Other && !text
  return (
    <div className="tbox" data-kind={look.kind}>
      <CardHead
        row={row}
        label={attachedDocument ? 'Attached document' : label}
        look={look}
        extra={<EncryptedBadge row={row} />}
        tools={json ? <FormatSwitch view={view} onChange={setView} subject="the text" /> : null}
      />
      {json ? (
        view === TextView.Formatted ? (
          <FoldedCode text={json} keep={40} className="code wrap" colors={JSON_COLORS} />
        ) : (
          <RawText text={text} loadRest={loadRest} />
        )
      ) : text ? (
        <p className="plain">{text}</p>
      ) : null}
      {text && !json ? full : null}
      {row.tool_input && !queued ? (
        <>
          <Section label="Input" copy={{ text: row.tool_input, label: 'Copy the input' }}>
            <FoldedCode text={row.tool_input} keep={12} className="code" />
          </Section>
          <InputCut row={row} />
        </>
      ) : null}
      {!text && (!row.tool_input || queued) && !attachedDocument ? (
        <p className="t-muted">This event has no visible text.</p>
      ) : null}
      <DocumentPartMedia row={row} />
    </div>
  )
}

const words = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0)

/**
 * The words of a thinking part. A text that the server cut counts its shown words, scaled by `text_chars`, so the count covers the whole text (reader audit R22).
 * - Returns the count and whether it is an estimate.
 */
function thinkingWords(row: TranscriptRow): { count: number; estimate: boolean } {
  const shown = [...row.text].length
  const count = words(row.text)
  if (!shown || row.text_chars <= shown) return { count, estimate: false }
  return { count: Math.round((count * row.text_chars) / shown), estimate: true }
}

/**
 * One thinking part inside a {@link ThinkingRow}: its text, the load of a cut rest, and the encrypted note.
 * - The box carries the part's own `data-n` and `data-uid`, so a jump to a later part of a joined row finds its body (`Reader.tsx` `showN`, review B M2). It is not a `.t-item`.
 */
function ThinkingBody({ row }: { row: TranscriptRow }) {
  const context = useReader()
  const [text, setFull] = useFullText(row.text)
  useLoadForFind(
    row.part_uid,
    fullTextLoader({ chars: row.text_chars, shown: text, nodeId: context.nodeId, uid: row.part_uid, onFull: setFull }),
  )
  if (!text) {
    return (
      <p className="t-muted thinking-part" data-n={row.n} data-uid={row.part_uid}>
        {row.thinking_encrypted ? `Encrypted, ${formatNumber(row.encrypted_bytes)} bytes.` : 'No text.'}
      </p>
    )
  }
  return (
    <div className="thinking-part" data-n={row.n} data-uid={row.part_uid}>
      <LazyMarkdown text={text} className="thinking-md" />
      <FullTextButton chars={row.text_chars} shown={text} nodeId={context.nodeId} uid={row.part_uid} onFull={setFull} />
    </div>
  )
}

/**
 * Thinking as a quiet row, not a card (reader audit R2): a closed disclosure "Thinking, 85 words", muted, in the normal font.
 * - Thinking parts that follow each other share one row. {@link TurnList} groups them; the row's item carries the first part's `data-n`, and a jump to a later part finds it through `itemFor`.
 * - A row with no text (all encrypted or empty) has no disclosure.
 */
function ThinkingRow({ rows }: { rows: readonly TranscriptRow[] }) {
  const first = rows[0]!
  const counted = rows.map(thinkingWords)
  const total = counted.reduce((sum, item) => sum + item.count, 0)
  const estimate = counted.some((item) => item.estimate)
  const encrypted = rows.reduce((sum, row) => sum + (row.text ? 0 : row.encrypted_bytes), 0)
  const label = `Thinking, ${estimate ? 'about ' : ''}${countOf(total, 'word', 'words')}${encrypted ? `, ${formatNumber(encrypted)} encrypted bytes` : ''}`
  if (!rows.some((row) => row.text)) {
    return (
      <div className="thinking" data-kind={EventLook.Thinking.kind}>
        <p className="thinking-head static">
          <BrainIcon aria-hidden className="row-icon" />
          {encrypted ? `Thinking, encrypted, ${formatNumber(encrypted)} bytes` : 'Thinking, empty'}
        </p>
        <PartTime row={first} className="thinking-time" />
      </div>
    )
  }
  return (
    <div className="thinking" data-kind={EventLook.Thinking.kind}>
      <details className="disclose thinking-details">
        <summary className="thinking-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          <BrainIcon aria-hidden className="row-icon" />
          {label}
        </summary>
        <div className="thinking-body">
          {rows.map((row) => (
            <ThinkingBody key={row.n} row={row} />
          ))}
        </div>
      </details>
      <PartTime row={first} className="thinking-time" />
    </div>
  )
}

/** A tool result with no call in this node. */
function LonelyResult({ row }: { row: TranscriptRow }) {
  return (
    <ToolShell
      row={row}
      look={ToolLook.Other}
      name="Tool result"
      error={row.is_error}
      open={row.is_error && row.text_lines <= 40}
    >
      <ToolOutput
        result={{
          text: row.text,
          chars: row.text_chars,
          lines: row.text_lines,
          uid: row.part_uid,
          error: row.is_error,
        }}
      />
    </ToolShell>
  )
}

/** A result whose call is on an earlier page: the call card shows it once that page loads. */
function Stub({ row }: { row: TranscriptRow }) {
  const context = useReader()
  return (
    <div className="tbox t-stub" data-kind={EventLook.Stub.kind}>
      <CardHead row={row} label="Tool result on an earlier page" look={EventLook.Stub} />
      <p className="t-muted">
        The result of a tool call from part {formatNumber(row.call_n)} (an earlier page) shows with that call.{' '}
        <button type="button" className="link-button" onClick={() => context.goToN(row.call_n)}>
          Go to the call
        </button>
      </p>
    </div>
  )
}

/** The image parts of one message that has no prompt text in the loaded rows: one gallery (`media/PromptMedia.tsx` `ImagePartGallery`). With a prompt, the gallery shows in the prompt card instead. */
function ImagePart({ row }: { row: TranscriptRow }) {
  return (
    <div className="tbox" data-kind={EventLook.Image.kind}>
      <CardHead
        row={row}
        label={`Image, ${textEventLabel({ role: row.role, part_type: PartType.Text }).toLowerCase()}`}
        look={EventLook.Image}
      />
      <ImagePartGallery row={row} />
    </div>
  )
}

/**
 * A hook result that the harness recorded (`part_type = 'hook'`): a quiet row, as a thinking row, with the hook event, its outcome, its duration and a failed exit code.
 * - Open, it lists the recorded details ({@link hookDetails}) and the output.
 */
function HookPart({ row }: { row: TranscriptRow }) {
  const { nodeId } = useReader()
  const [text, onFull] = useFullText(row.text)
  const hook = hookDetails(row)
  const loadRest = fullTextLoader({ shown: text, chars: row.text_chars, nodeId, uid: row.part_uid, onFull })
  useLoadForFind(row.part_uid, loadRest)
  const Icon = EventLook.Hook.icon
  const heading = (
    <>
      <span className="injected-label">Hook</span>
      {hook.event !== 'Hook' ? <code className="event-detail">{hook.event}</code> : null}
      <Chip>{hook.outcome}</Chip>
      {hook.duration !== null ? <Chip className="chip-duration">{formatMs(hook.duration)}</Chip> : null}
      {hook.exitCode !== null && hook.exitCode !== 0 ? <ExitBadge code={hook.exitCode} /> : null}
    </>
  )
  const canOpen = hook.details.length > 0 || Boolean(text)
  return (
    <div className={`thinking hook-event${row.is_error ? ' hook-error' : ''}`} data-kind={EventLook.Hook.kind}>
      {canOpen ? (
        <details className="disclose thinking-details">
          <summary className="thinking-head">
            <ChevronRightIcon aria-hidden className="injected-chevron" />
            <Icon aria-hidden className="row-icon" />
            {heading}
          </summary>
          <div className="thinking-body hook-body">
            {hook.details.length ? (
              <dl>
                {hook.details.map(([term, value]) => (
                  <div key={term}>
                    <dt>{term}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {text ? <FoldedCode text={text} loadRest={loadRest} /> : null}
          </div>
        </details>
      ) : (
        <p className="thinking-head static">
          <Icon aria-hidden className="row-icon" />
          {heading}
        </p>
      )}
      <PartTime row={row} className="thinking-time" />
    </div>
  )
}

function PartView({ item }: { item: ReaderItem }) {
  const { row } = item
  if (item.kind === ItemKind.Stub) return <Stub row={row} />
  switch (row.part_type) {
    case PartType.Thinking:
      return <ThinkingRow rows={[row]} />
    case PartType.ToolCall:
      return <ToolCard row={row} />
    case PartType.ToolResult:
      return <LonelyResult row={row} />
    case PartType.Image:
      return <ImagePart row={row} />
    case PartType.Event:
      return <EventPart row={row} />
    case PartType.Hook:
      return <HookPart row={row} />
    case PartType.Note:
      return <NotePart row={row} />
    default:
      return <TextPart row={row} />
  }
}

/* ---------- Turns ---------- */

/** The four token parts of the distinct requests behind a turn's parts. */
function turnTokens(turn: Turn, requestFor: (n: number) => RequestRow | null) {
  const seen = new Set<RequestRow>()
  for (const item of turn.items) {
    const request = item.row.role === PartRole.Assistant ? requestFor(item.row.n) : null
    if (request) seen.add(request)
  }
  if (seen.size === 0) return null
  const total = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
  for (const request of seen) {
    total.input += request.input_tokens
    total.cacheWrite += request.cache_write_tokens
    total.cacheRead += request.cache_read_tokens
    total.output += request.output_tokens
  }
  return total
}

function TurnHead({ turn }: { turn: Turn }) {
  const context = useReader()
  const first = turn.items[0]!.row
  const user = turn.side === TurnSide.User
  const model = user ? '' : (turn.items.find((item) => item.row.model)?.row.model ?? '')
  const tools = turn.items.filter((item) => item.row.part_type === PartType.ToolCall).length
  const tokens = user ? null : turnTokens(turn, context.requestFor)
  return (
    <header className="turn-head">
      <span className="role-badge">
        {user ? <UserIcon aria-hidden /> : <HarnessMark harness={first.harness} model={first.model} title />}
        {user ? 'User' : 'Agent'}
      </span>
      <time dateTime={first.ts} className="turn-time">
        {formatTime(first.ts)}
      </time>
      {model ? <span className="badge mono turn-model">{model.replace(/^claude-/, '')}</span> : null}
      {tools ? (
        <span className="turn-meta">
          {formatNumber(tools)} tool {tools === 1 ? 'call' : 'calls'}
        </span>
      ) : null}
      {tokens ? (
        <span className="turn-tokens">
          <span style={{ '--c': 'var(--tok-input)' } as CSSProperties}>{formatCompact(tokens.input)} input</span>
          <span style={{ '--c': 'var(--tok-cwrite)' } as CSSProperties}>
            {formatCompact(tokens.cacheWrite)} cache writes
          </span>
          <span style={{ '--c': 'var(--tok-cread)' } as CSSProperties}>
            {formatCompact(tokens.cacheRead)} cache reads
          </span>
          <span style={{ '--c': 'var(--tok-output)' } as CSSProperties}>{formatCompact(tokens.output)} output</span>
        </span>
      ) : null}
    </header>
  )
}

/**
 * Links to the individual transcripts when a turn starts 2 or more subagents: a closed tool card in the subagent color (`session.css` `.turn-agents`).
 * - The head shows up to 3 agent marks on one chip and the count. Each link previews its node ({@link TreeNodePreview}).
 */
function TurnAgents({ turn }: { turn: Turn }) {
  const { children, routeId, defaultNode } = useReader()
  if (children.size < 2) return null
  const unique = new Map<string, TreeNode>()
  for (const { row } of turn.items) {
    if (row.part_type !== PartType.ToolCall) continue
    const child = children.get(row.tool_call_id)
    if (child && !isWorkflow(child)) unique.set(child.session_id, child)
  }
  if (unique.size < 2) return null
  const agents = [...unique.values()]
  return (
    <div className="tcard turn-agents" style={{ '--tool-color': `var(${ToolLook.Agent.color})` } as CSSProperties}>
      <details className="disclose tcard-details">
        <summary className="tcard-head">
          <ChevronRightIcon aria-hidden className="tcard-chevron" />
          <span className="agent-mark-stack" aria-hidden="true">
            {agents.slice(0, 3).map((agent) => (
              <span key={agent.session_id}>
                <HarnessMark harness={agent.harness} model={agent.model} />
              </span>
            ))}
          </span>
          <span className="tcard-name">{countOf(agents.length, 'subagent', 'subagents')} in this turn</span>
        </summary>
        <ul className="tcard-body turn-agent-list">
          {agents.map((agent) => (
            <li key={agent.session_id}>
              <TreeNodePreview node={agent}>
                <Link to="/session/$id" params={{ id: routeId }} search={nodeSearch(agent.session_id, defaultNode)}>
                  <HarnessMark harness={agent.harness} model={agent.model} title />
                  {nodeName(agent)}
                </Link>
              </TreeNodePreview>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/**
 * Keeps `--turn-head-h` on each `.turn` equal to the height of its sticky head, so the head of an open card sticks just under it (`reader-events.css`).
 * - One `ResizeObserver` for the turn heads of the list. It runs again when the turns change.
 */
function useTurnHeadHeights(turnsRef: RefObject<HTMLDivElement | null>, key: unknown): void {
  useLayoutEffect(() => {
    const root = turnsRef.current
    if (!root) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const head = entry.target as HTMLElement
        const height = entry.borderBoxSize[0]?.blockSize ?? head.getBoundingClientRect().height
        head.parentElement?.style.setProperty('--turn-head-h', `${Math.ceil(height)}px`)
      }
    })
    for (const head of root.querySelectorAll(':scope > .turn > .turn-head')) observer.observe(head)
    return () => observer.disconnect()
  }, [turnsRef, key])
}

/** Items above this index in the list render at once; the rest get `content-visibility: auto` (modern-web-guidance "defer-rendering-heavy-content": never above the fold). */
const EAGER_ITEMS = 6

const isThinking = (item: ReaderItem): boolean =>
  item.kind === ItemKind.Part && item.row.part_type === PartType.Thinking

/** The rows of a turn: one item each, except that thinking parts that follow each other share one row ({@link ThinkingRow}). */
function rowsOf(items: readonly ReaderItem[]): ReaderItem[][] {
  const out: ReaderItem[][] = []
  for (const item of items) {
    const last = out.at(-1)
    if (last && isThinking(item) && isThinking(last[0]!)) last.push(item)
    else out.push([item])
  }
  return out
}

/** A stretch of the transcript: turns, or one compaction divider between them. */
type Stretch = { turns: Turn[] } | { compaction: ReaderItem }

/**
 * The turns of loaded rows: a timeline with one row per turn (agent-inspector `turn-row`), a sticky turn header, then the part rows.
 * - Each row is a `.t-item` with the `data-n` and `data-uid` of its first part: jumps, find, the `j` and `k` keys and the page context find parts by them.
 * - A compaction summary is a divider between turns, not a part of a user turn (reader audit R18). Empty replies do not render (R3).
 * - The parts of a code run show only inside its code card ({@link codeRuns}, `CodeRuns.owner`).
 */
export const TurnList = memo(function TurnList({ rows }: { rows: readonly TranscriptRow[] }) {
  const turnKeys = useRef<ReadonlyMap<number, number>>(new Map())
  const turnsRef = useRef<HTMLDivElement>(null)
  const runs = useMemo(() => codeRuns(rows), [rows])
  const questionPairs = useMemo(() => pairQuestions(rows), [rows])
  const t3 = useMemo(() => t3Totals(rows.flatMap((row) => (row.role === PartRole.Developer ? [row.text] : []))), [rows])
  /** The image parts of each message with their prompt and their `[Image: source: …]` notes (`media/media-model.ts`): one gallery per send. */
  const media = useMemo(() => groupMessageMedia(rows), [rows])
  const stretches = useMemo(() => {
    const list: Stretch[] = []
    let pending: ReaderItem[] = []
    const flush = () => {
      if (pending.length) list.push({ turns: groupTurns(pending) })
      pending = []
    }
    for (const item of buildItems(rows)) {
      if (
        isEmptyText(item.row) ||
        runs.owner.has(item.row.n) ||
        media.hidden.has(item.row.n) ||
        emptyPromptView(item.row, media) === EmptyPromptView.Skip
      )
        continue
      if (item.kind === ItemKind.Part && isCompaction(item.row)) {
        flush()
        list.push({ compaction: item })
      } else pending.push(item)
    }
    flush()
    turnKeys.current = keepTurnKeys(
      list.flatMap((stretch) => ('turns' in stretch ? stretch.turns : [])),
      turnKeys.current,
    )
    return list
  }, [rows, runs, media])
  useTurnHeadHeights(turnsRef, stretches)
  let itemIndex = 0
  const itemClass = () => (itemIndex++ < EAGER_ITEMS ? 't-item' : 't-item cv')
  return (
    <CodeRunsContext value={runs}>
      <QuestionPairsContext value={questionPairs}>
        <T3TotalsContext value={t3}>
          <MediaGroupingContext value={media}>
            <div
              ref={turnsRef}
              className="turns"
              onClickCapture={(event) => {
                if (event.target instanceof Element)
                  event.target.closest('summary')?.parentElement?.removeAttribute('data-instant-disclosure')
              }}
            >
              {stretches.map((stretch) => {
                if ('compaction' in stretch) {
                  const { row } = stretch.compaction
                  return (
                    <div
                      key={`c${row.n}`}
                      className={`${itemClass()} compaction-item`}
                      data-n={row.n}
                      data-uid={row.part_uid}
                    >
                      <CompactionPart row={row} />
                    </div>
                  )
                }
                return stretch.turns.map((turn) => (
                  <section key={turn.key} className="turn" data-side={turn.side}>
                    <span className="turn-dot" aria-hidden="true" />
                    <TurnHead turn={turn} />
                    <TurnAgents turn={turn} />
                    <div className="turn-body">
                      {rowsOf(turn.items).map((group) => {
                        const item = group[0]!
                        return (
                          <div
                            key={item.row.n}
                            className={itemClass()}
                            data-n={item.row.n}
                            data-uid={item.row.part_uid}
                          >
                            {isThinking(item) ? (
                              <ThinkingRow rows={group.map((entry) => entry.row)} />
                            ) : (
                              <PartView item={item} />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                ))
              })}
            </div>
          </MediaGroupingContext>
        </T3TotalsContext>
      </QuestionPairsContext>
    </CodeRunsContext>
  )
})
