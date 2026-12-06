import { useMemo } from 'react'
import { useSavedQuery } from '../../data/client'
import { formatCompact, formatNumber, formatPreciseTime, formatTime, parseTime } from '../../data/format'
import { HarnessMark, WorkflowMark } from '../../shell/agents/AgentMarks'
import {
  HoverCard,
  HoverCardContent,
  HoverCardSize,
  HoverExcerpt,
  type HoverFoot,
  HoverInfoButton,
  HoverPlacement,
  HoverSection,
  type HoverStat,
} from '../../shell/hovercard/HoverCard'
import { SessionQuery } from './data'
import { parseRows } from './reader/transcript-model'
import { Markdown } from './reader/widgets'
import { formatTraceDuration, startOffsetText } from './Trace'
import {
  durationSeconds,
  errorCountText,
  isWorkflow,
  modelChip,
  nodeName,
  nodeTitle,
  type Preview,
  previewSchema,
  providerChip,
  type Span,
  type TreeFamily,
  type TreeNode,
} from './tree-model'

/** The state of the drawer's `session_previews` load, which every card shares. */
export const PreviewStatus = {
  Loading: 'loading',
  Ready: 'ready',
  Failed: 'failed',
} as const
export type PreviewStatus = (typeof PreviewStatus)[keyof typeof PreviewStatus]

/** The trace card shows up to 8 lines of the prompt and of the response (spec "Hover card design rules": its job is reading). */
const EXCERPT_LINES = 8

/** "1 tool call", "74 tool calls". */
const counted = (count: number, one: string, many: string) => (count === 1 ? one : many)

/**
 * A prompt or response excerpt of a quick-look card, or a muted note while `session_previews` loads, after it failed, or when the node has no such text.
 * - While the text loads, the note takes the full excerpt height, so the card has its final size and does not grow when the text arrives.
 * <agent>The reader's timeline rail uses this too, for its subagent and workflow cards (`reader/TimelineCards.tsx` `AgentCard`), so every card reads the same.</agent>
 */
export function PreviewText({
  text,
  breaks,
  status,
  empty,
  readOnly = false,
}: {
  text: string | undefined
  breaks: boolean
  status: PreviewStatus
  empty: string
  readOnly?: boolean
}) {
  if (text) {
    return (
      <HoverExcerpt lines={EXCERPT_LINES}>
        <Markdown text={text} breaks={breaks} readOnly={readOnly} />
      </HoverExcerpt>
    )
  }
  if (status === PreviewStatus.Loading) {
    return (
      <HoverExcerpt lines={EXCERPT_LINES} pending>
        <p className="hc-note">Loading the text.</p>
      </HoverExcerpt>
    )
  }
  return <p className="hc-note">{status === PreviewStatus.Failed ? 'The text did not load.' : empty}</p>
}

/** Text that reads as prose: it has a space. Short codes such as `cost-precision` do not. */
const isProse = (value: string): boolean => /\S\s+\S/.test(value)

/** Every string of a parsed JSON value, depth first. */
function* strings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (Array.isArray(value)) for (const item of value) yield* strings(item)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) yield* strings(item)
}

/** A `"key": "value"` pair in JSON text; the value may run to the end of a cut text. */
const STRING_FIELD = /"([^"\\]+)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/g

/** Any quoted string in JSON text; the last one may run to the end of a cut text. */
const ANY_STRING = /"((?:[^"\\]|\\.)*)(?:"|$)/g

/**
 * The first quoted string of 3 or more words in cut JSON text, for a result whose prose is only inside arrays (`{"winners":[{"mustFix":["Add a test for …"]}]}`).
 * - {@link STRING_FIELD} finds only `"key": "value"` pairs. A key has fewer than 3 words, so it is never the answer here.
 */
function looseProse(json: string): string | undefined {
  for (const match of json.matchAll(ANY_STRING)) {
    const value = decodeJsonString(match[1] ?? '')
    if (/\S\s+\S+\s+\S/.test(value)) return value
  }
  return undefined
}

/** A JSON string body as text. A body cut inside an escape keeps its raw form. */
function decodeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/\\$/, '')}"`) as string
  } catch {
    return raw
  }
}

/**
 * The readable part of a Workflow run's completion result: a JSON object gives its `report` field, else its first prose field, as Markdown. Other text stays as it is.
 * - The run's final `return` value is often an object (`{"report": "# …"}`, `{"results": [{"lane": …}]}`), which showed as raw JSON (finding F10).
 * - `session_previews.sql` cuts the text at 1,200 characters, so the JSON is often not complete: then the fields come from a scan of the text.
 */
export function resultText(text: string | undefined): string | undefined {
  const trimmed = text?.trim()
  if (!trimmed || !/^[[{]/.test(trimmed)) return text
  try {
    const value: unknown = JSON.parse(trimmed)
    const report =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).report
        : undefined
    if (typeof report === 'string' && report.trim()) return report
    const all = [...strings(value)].filter((item) => item.trim())
    return all.find(isProse) ?? all[0] ?? text
  } catch {
    const fields = [...trimmed.matchAll(STRING_FIELD)].map((match) => ({
      key: match[1],
      value: decodeJsonString(match[2] ?? ''),
    }))
    const report = fields.find((field) => field.key === 'report' && field.value.trim())
    return report?.value ?? fields.find((field) => isProse(field.value))?.value ?? looseProse(trimmed) ?? text
  }
}

/** The header of a quick look: what the node is, and how big it was (spec "Hover card design rules"). */
export interface QuickLookHead {
  title: string
  /** At most 2: the kind (agent type, "Workflow run", "Workflow agent", "Delegated session"…), then the run status, the provider or the model. */
  chips: string[]
  /** "Started at +2 hr, 14 min" on the trace axis; empty without a span. */
  meta: string
  /** In the order of the decision; {@link quickLookHead} lists them. */
  stats: HoverStat[]
}

/**
 * The title, chips and stats of a node's quick look, for every card that shows a tree node: the drawer rows, the lineage line, the workflow Gantt and the rail's subagent and workflow icons.
 * - Chips: the kind, then for a Workflow run its completion status ("No completion notice" while it runs or without one), then the provider and the model when they differ from the parent.
 * - Stats: run time, tool calls, fresh tokens, cache reads and errors (red above 0). A Workflow run shows run time, agents, failed agents and tool calls.
 * - "cache reads" is the name of the Sessions list column for the same count. The owner asked for it next to fresh tokens (REQUEST.md follow-up 19), so a card shows 5 stats (`MAX_STATS` in `HoverCard.tsx`).
 * - `name` replaces the title: the lineage line passes the session title for the tree's top, which {@link nodeName} calls "Main session".
 * - `span`: the trace axis of the drawer or the Gantt, for the start offset ({@link startOffsetText}).
 */
export function quickLookHead(
  node: TreeNode,
  parent: TreeNode | undefined,
  name?: string,
  span: Span | null = null,
): QuickLookHead {
  const elapsed = durationSeconds(node)
  const model = modelChip(node, parent)
  const provider = providerChip(node, parent)
  const workflow = isWorkflow(node)
  const kind = node.tree_parent ? nodeTitle(node) : ''
  const chips = [
    ...(kind ? [kind] : []),
    ...(workflow ? [node.workflow_status || 'No completion notice'] : []),
    ...(provider ? [provider] : []),
    ...(model ? [model] : []),
  ]
  const toolCalls: HoverStat = {
    value: formatNumber(node.tool_calls),
    label: counted(node.tool_calls, 'tool call', 'tool calls'),
  }
  const stats: HoverStat[] = [
    ...(elapsed !== null ? [{ value: formatTraceDuration(elapsed), label: 'duration' }] : []),
    ...(workflow
      ? [
          { value: formatNumber(node.agents), label: counted(node.agents, 'agent', 'agents') },
          { value: formatNumber(node.failed_agents), label: 'failed', alert: node.failed_agents > 0 },
          toolCalls,
        ]
      : [
          toolCalls,
          { value: formatCompact(node.fresh_tokens), label: 'fresh tokens' },
          { value: formatCompact(node.cache_read_tokens), label: 'cache reads' },
          {
            value: formatNumber(node.tool_errors),
            label: counted(node.tool_errors, 'error', 'errors'),
            alert: node.tool_errors > 0,
          },
        ]),
  ]
  return { title: name ?? nodeName(node), chips, stats, meta: startOffsetText(node.first_ts, span) }
}

/**
 * The footer of a node's quick look: a click on a node link opens the node, so the card says what opens.
 * - A Workflow run opens its workflow view; every other node opens its transcript.
 */
export function quickLookFoot(node: TreeNode): HoverFoot {
  const target = isWorkflow(node) ? 'the workflow run' : 'the transcript'
  return { pointer: `Click to open ${target}`, keyboard: `Enter to open ${target}` }
}

/**
 * The body of a node's quick look: the first useful prompt and the last reply, as Markdown, 8 lines each.
 * - A Workflow run: its phases in start order, its launch summary and the result of its completion notice (`session_previews.sql`).
 * - `prompt` stands in for the preview's prompt until the previews load, for example the spawning call's own text on the rail.
 */
export function QuickLookBody({
  node,
  preview,
  status,
  prompt,
  readOnly = false,
}: {
  node: TreeNode
  preview: Preview | undefined
  status: PreviewStatus
  prompt?: string | undefined
  readOnly?: boolean
}) {
  if (isWorkflow(node)) {
    return (
      <>
        {node.phases.length > 0 ? (
          <HoverSection label="Phases in start order">
            <p className="hc-note">{node.phases.join(', ')}</p>
          </HoverSection>
        ) : null}
        <HoverSection label="Summary">
          <PreviewText
            text={preview?.prompt || prompt}
            breaks
            status={status}
            readOnly={readOnly}
            empty="This workflow run has no launch summary."
          />
        </HoverSection>
        <HoverSection label="Result">
          <PreviewText
            text={resultText(preview?.response)}
            breaks={false}
            status={status}
            readOnly={readOnly}
            empty="This workflow run has no recorded completion notice."
          />
        </HoverSection>
      </>
    )
  }
  return (
    <>
      <HoverSection label="Prompt">
        <PreviewText
          text={preview?.prompt || prompt}
          breaks
          status={status}
          readOnly={readOnly}
          empty="This session has no prompt."
        />
      </HoverSection>
      <HoverSection label="Reply">
        <PreviewText
          text={preview?.response}
          breaks={false}
          status={status}
          readOnly={readOnly}
          empty="This session has no reply."
        />
      </HoverSection>
    </>
  )
}

/**
 * The params of a `session_previews` load: `{ session }` for every node of a tree, or `{ session, workflow, phase }` for the agents of one workflow phase.
 * - Keep the object stable (`useMemo`): it is part of the query key.
 */
export type PreviewParams = Readonly<Record<string, string>>

/**
 * The model and the clock times of a node in the touch sheet, in the look of the details pane's facts list (`.tree-facts`).
 */
export function QuickLookTiming({ node, model = '' }: { node: TreeNode; model?: string }) {
  const times = [
    { label: 'Start', value: parseTime(node.first_ts) },
    { label: 'Last activity', value: parseTime(node.last_ts) },
  ].filter(({ value }) => Number.isFinite(value))
  if (!times.length && !model) return null
  return (
    <dl className="tree-facts">
      {model ? (
        <div>
          <dt>Model</dt>
          <dd>{model}</dd>
        </div>
      ) : null}
      {times.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <time dateTime={new Date(value).toISOString()}>{formatPreciseTime(value)}</time>
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The body of a node's quick look in the sheet: it loads its own `session_previews` rows, then renders {@link QuickLookBody}.
 * - The sheet content is a snapshot taken at open, so it cannot follow the caller's previews state. It reads the query itself.
 * - It is the only previews load on touch: the drawer and the Gantt load previews only for a pointer that hovers.
 */
function QuickLookSheetBody({ node, params }: { node: TreeNode; params: PreviewParams }) {
  const query = useSavedQuery(SessionQuery.Previews, { params })
  const rows = query.isPlaceholderData ? undefined : query.data?.rows
  const preview = useMemo(
    () => parseRows(rows ?? [], previewSchema).find((row) => row.session_id === node.session_id),
    [rows, node.session_id],
  )
  const status = query.isError ? PreviewStatus.Failed : rows ? PreviewStatus.Ready : PreviewStatus.Loading
  return (
    <>
      <QuickLookTiming node={node} model={node.model} />
      <QuickLookBody node={node} preview={preview} status={status} />
    </>
  )
}

/**
 * The touch form of a node's quick look (mobile/MOBILE.md "Session tree, workflow, Search"): the shared {@link HoverInfoButton} with the content of {@link QuickLook}.
 * - It renders nothing where hover cards render, so the desktop does not change.
 * - The drawer rows and the Gantt agent rows put it after their link, inside the row's `.tree-item`. `session.css` places it at the row's inline end.
 * - `previewParams`: the same params as the hover form's previews load for this node.
 *
 * <agent>Pass the same `node`, `parent`, `span`, `name` and `color` as the row's {@link QuickLook}, so the two forms show the same head.</agent>
 */
export function QuickLookInfo({
  node,
  parent,
  color,
  span = null,
  name,
  previewParams,
  family,
}: {
  node: TreeNode
  parent: TreeNode | undefined
  color: string
  span?: Span | null
  name?: string
  previewParams: PreviewParams
  family?: TreeFamily
}) {
  const head = quickLookHead(node, parent, name, span)
  const meta = family ? familyDescription(family) : head.meta
  return (
    <HoverInfoButton
      name={head.title}
      title={head.title}
      icon={isWorkflow(node) ? <WorkflowMark /> : <HarnessMark harness={node.harness} model={node.model} title />}
      meta={meta || undefined}
      dot={color}
      chips={head.chips.filter((chip) => chip !== node.model)}
      stats={head.stats}
      body={() => <QuickLookSheetBody node={node} params={previewParams} />}
    />
  )
}

/**
 * The quick-look card of one tree node (spec unified-explorer U12 and "Hover card design rules"), on the shared {@link HoverCard}: {@link quickLookHead}, then {@link QuickLookBody}, then {@link quickLookFoot}. The Markdown renders the first time the card opens.
 * - One card per trigger (the lineage line), or one card that many triggers share: pass `onInterest`, which sets `node` from the trigger (the workflow Gantt).
 * - `placement`: the Gantt passes `trackPlacement` (`Trace.tsx`) of the row's bar, so the card sits over the bar track and never over the names below.
 * - The session tree drawer does not use it: its rows show in {@link QuickLookPane}.
 *
 * <agent>Render cards only for `(hover: hover) and (pointer: fine)` (`SessionTree.tsx` `HOVER_POINTER`); elsewhere the row gets {@link QuickLookInfo}. The Gantt moves one anchor name to the bar track of the row that has interest.</agent>
 */
export function QuickLook({
  id,
  anchor,
  color,
  node,
  parent,
  preview,
  status,
  name,
  span = null,
  placement = HoverPlacement.Below,
  onInterest,
  family,
}: {
  id: string
  anchor: string
  color: string
  node: TreeNode
  parent: TreeNode | undefined
  preview: Preview | undefined
  status: PreviewStatus
  name?: string
  span?: Span | null
  placement?: HoverPlacement
  onInterest?: (source: HTMLElement, event: Event) => void
  family?: TreeFamily
}) {
  const head = quickLookHead(node, parent, name, span)
  const meta = family ? familyDescription(family) : head.meta
  return (
    <HoverCard
      id={id}
      anchor={anchor}
      placement={placement}
      size={HoverCardSize.Wide}
      title={head.title}
      icon={isWorkflow(node) ? <WorkflowMark /> : <HarnessMark harness={node.harness} model={node.model} title />}
      {...(meta ? { meta } : {})}
      dot={color}
      chips={head.chips}
      stats={head.stats}
      body={() => <QuickLookBody node={node} preview={preview} status={status} />}
      foot={quickLookFoot(node)}
      {...(onInterest ? { onInterest } : {})}
    />
  )
}

/**
 * One row of the facts list in {@link QuickLookPane}.
 */
interface PaneFact {
  label: string
  value: string
}

/**
 * The facts of a node that the hover card has no room for: the parent, the clock times, the full model name, the token types and the place in the repository.
 * - A row shows only when the node has the value. Token counts are compact ("1.2M").
 */
function paneFacts(node: TreeNode, parent: TreeNode | undefined, descendants: number): PaneFact[] {
  const tokens = [
    [node.input_tokens, 'input'],
    [node.output_tokens, 'output'],
    [node.cache_read_tokens, 'cache read'],
    [node.cache_write_tokens, 'cache write'],
  ] as const
  const used = tokens.filter(([count]) => count > 0)
  return [
    { label: 'Parent', value: parent ? nodeName(parent) : 'None. This is the main session.' },
    ...(descendants > 0 ? [{ label: 'Child sessions', value: formatNumber(descendants) }] : []),
    ...(node.first_ts ? [{ label: 'Started', value: formatTime(node.first_ts) }] : []),
    ...(node.last_ts ? [{ label: 'Ended', value: formatTime(node.last_ts) }] : []),
    ...(node.model ? [{ label: 'Model', value: node.model }] : []),
    ...(used.length > 0
      ? [{ label: 'Tokens', value: used.map(([count, name]) => `${formatCompact(count)} ${name}`).join(', ') }]
      : []),
    ...(node.requests > 0 ? [{ label: 'Requests', value: formatNumber(node.requests) }] : []),
    ...(node.git_branch ? [{ label: 'Branch', value: node.git_branch }] : []),
  ]
}

/**
 * The quick look of one tree node as a panel in the page, not a popover: the details pane of the session tree drawer.
 * - The same head as {@link QuickLook}, then the facts list ({@link paneFacts}), then the same body. The text is not cut and not inert: the reader can scroll it, select it and follow a link in it.
 * <agent>The drawer shows this for the row under the pointer. A hover card on each row failed there: the card stood at the end of the row's bar track, which is thousands of pixels wide on a long session, so most cards opened off the screen (owner report, 2026-11-19).</agent>
 */
export function QuickLookPane({
  node,
  parent,
  color,
  preview,
  status,
  span = null,
  family,
  descendants = 0,
}: {
  node: TreeNode
  parent: TreeNode | undefined
  color: string
  preview: Preview | undefined
  status: PreviewStatus
  span?: Span | null
  /**
   * Set for a closed family: the pane then says that the bar covers the child sessions too.
   */
  family?: TreeFamily | undefined
  /**
   * The number of sessions below the node, at every depth.
   */
  descendants?: number
}) {
  const head = quickLookHead(node, parent, undefined, span)
  const meta = family ? familyDescription(family) : head.meta
  return (
    <HoverCardContent
      title={head.title}
      icon={isWorkflow(node) ? <WorkflowMark /> : <HarnessMark harness={node.harness} model={node.model} title />}
      meta={meta || undefined}
      dot={color}
      chips={head.chips}
      stats={head.stats}
      body={() => (
        <>
          <dl className="tree-facts">
            {paneFacts(node, parent, descendants).map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <QuickLookBody node={node} preview={preview} status={status} />
        </>
      )}
      inSheet
    />
  )
}

/**
 * The meta line of a closed family: what its bar covers, the errors of its hidden child sessions, and that the details describe the node only.
 */
export function familyDescription(family: TreeFamily): string {
  const duration = family.span
    ? ` Family duration: ${formatTraceDuration((family.span.end - family.span.start) / 1000)}.`
    : ''
  const errors = errorCountText(family.descendantToolErrors, family.descendantFailedAgents)
  const hidden = errors ? ` The child sessions have ${errors}.` : ''
  return `The timeline includes this session and ${formatNumber(family.descendants)} child ${family.descendants === 1 ? 'session' : 'sessions'}.${duration}${hidden} The details below describe this session.`
}
