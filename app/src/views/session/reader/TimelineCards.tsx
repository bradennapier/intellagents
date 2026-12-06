import { Link } from '@tanstack/react-router'
import { BotIcon, WorkflowIcon } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useSavedQuery } from '../../../data/client'
import { formatCompact, formatNumber, formatSeconds, LOCALE, oneLine, parseTime } from '../../../data/format'
import { HarnessMark, WorkflowMark } from '../../../shell/agents/AgentMarks'
import {
  HoverCardSize,
  HoverExcerpt,
  HoverPlacement,
  HoverSection,
  useInterest,
} from '../../../shell/hovercard/HoverCard'
import { SessionQuery } from '../data'
import { countOf, wordFor } from '../plural'
import { PreviewStatus, PreviewText, QuickLookBody, quickLookFoot, quickLookHead } from '../QuickLook'
import { isPlainClick } from '../SessionTree'
import {
  agentTypeColor,
  durationSeconds,
  isWorkflow,
  nodeName,
  nodeSearch,
  type Preview,
  previewSchema,
  type TreeNode,
  typeKey,
  WORKFLOW_COLOR,
} from '../tree-model'
import {
  ACTIVITY_ORDER,
  ACTIVITY_TEXT,
  activityShares,
  type AgentMark,
  type EventMark,
  EventKind,
  type EventRow,
  listedRuns,
  MARK_LOOK,
  MarkKind,
  middlePath,
  topActivities,
  type TurnRow,
  type TurnText,
} from './timeline-model'
import { pageOfN, parseRows } from './transcript-model'
import { Markdown } from './widgets'

/** The state of the turn texts (`session_turns.sql` with `texts=1`), loaded once per node. */
export const TextState = {
  Idle: 'idle',
  Loading: 'loading',
  Ready: 'ready',
  Failed: 'failed',
} as const
export type TextState = (typeof TextState)[keyof typeof TextState]

/** Elements that the browser can focus with Tab. Streamdown renders links and the copy buttons of code blocks. */
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

/** Items in a card list before "+N more" (spec "Hover card design rules"). */
const LIST_ITEMS = 3

const clock = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The clock time of `ts` and its offset from the node's start, as at most 2 header chips. */
function whenChips(ts: string, start: number): string[] {
  const at = parseTime(ts)
  if (!Number.isFinite(at)) return []
  if (!Number.isFinite(start)) return [clock.format(at)]
  const offset = (at - start) / 1000
  return [clock.format(at), offset >= 1 ? `${formatSeconds(offset)} in` : 'At the start']
}

const plural = (value: number, one: string, many = `${one}s`): string => wordFor(value, one, many)

/** The reader's loaded pages (zero-based, `first` is -1 before the first load) and the node's page count. */
export interface PageInfo {
  first: number
  last: number
  count: number
}

/** The footer line: how to jump, and the page of part `n` when that page is not loaded (the jump opens it). */
export function jumpText(keyboard: boolean, n: number, pages: PageInfo): string {
  const key = keyboard ? 'Enter' : 'Click'
  const page = pageOfN(n)
  if (pages.first < 0 || (page >= pages.first && page <= pages.last)) return `${key} to jump`
  return `Page ${formatNumber(page + 1)} of ${formatNumber(pages.count)}. ${key} to open it.`
}

/** Takes every element inside `card` out of the Tab order, now and after each change: focus stays on the rail's marks (`hovercard`: never move focus into a hint). */
function useNoTabStops(card: HTMLElement | null): void {
  useEffect(() => {
    if (!card) return
    const quiet = () => {
      for (const element of card.querySelectorAll<HTMLElement>(FOCUSABLE)) element.tabIndex = -1
    }
    quiet()
    const observer = new MutationObserver(quiet)
    observer.observe(card, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [card])
}

interface Stat {
  value: string
  label: string
  alert?: boolean | undefined
}

/**
 * A rail card on the classes of the shared shell (`shell/hovercard/hovercard.css`): one look for every hover card (spec "Hover card design rules").
 * <agent>Not the shared `HoverCard` component yet: `HoverCard` now takes a shared trigger (`onInterest`) and a footer (`foot`), so moving the rail cards onto it is a follow-up. Its footer must then name an unloaded page per mark ({@link jumpText}).</agent>
 */
function RailCard({
  id,
  className,
  cardRef,
  size = HoverCardSize.Narrow,
  kind,
  children,
}: {
  id: string
  className: string
  cardRef: (element: HTMLDivElement | null) => void
  size?: HoverCardSize
  /** The kind of the mark that has interest, as `data-kind`: `timeline.css` sets the card's gap to the rail from it. */
  kind?: string | undefined
  children: ReactNode
}) {
  return (
    <div
      ref={cardRef}
      id={id}
      popover="hint"
      role="tooltip"
      className={`hovercard tl-card ${className}`}
      data-placement={HoverPlacement.Start}
      data-size={size}
      data-kind={kind}
    >
      {children}
    </div>
  )
}

/**
 * The article of a rail card.
 * - `foot` is the jump hint of the hover form. The sheet form (`inSheet`, the timeline sheet on touch) has no footer: its own button jumps.
 * - `inSheet` sets `data-in-sheet`, so the shared card rules show each excerpt in full (`shell/hovercard/hovercard.css`).
 */
function CardContent({
  title,
  icon,
  dot,
  chips,
  stats,
  children,
  foot,
  inSheet = false,
}: {
  title: string
  icon?: ReactNode
  dot?: string | undefined
  chips: readonly string[]
  stats: readonly (Stat | false | null | undefined)[]
  children?: ReactNode
  foot?: string | undefined
  inSheet?: boolean
}) {
  const shown = stats.filter((stat): stat is Stat => Boolean(stat)).slice(0, 4)
  return (
    <article
      className="hc-card"
      data-in-sheet={inSheet ? '' : undefined}
      style={dot ? ({ '--hc-dot': dot } as CSSProperties) : undefined}
    >
      <header className="hc-head">
        {icon ? <span className="hc-icon">{icon}</span> : dot ? <span className="hc-dot" aria-hidden="true" /> : null}
        <h3 className="hc-title">{title}</h3>
        {chips.slice(0, 2).map((chip) => (
          <span key={chip} className="chip hc-chip">
            {chip}
          </span>
        ))}
      </header>
      {shown.length ? (
        <ul className="hc-stats">
          {shown.map((stat) => (
            <li key={`${stat.value} ${stat.label}`} data-alert={stat.alert ? '' : undefined}>
              <span className="hc-stat-value">{stat.value}</span> <span className="hc-stat-label">{stat.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {children ? <div className="hc-body">{children}</div> : null}
      {foot ? <footer className="hc-foot">{foot}</footer> : null}
    </article>
  )
}

/** One list row: the item, then a muted note at the end (edits, exit code, part). */
function Item({
  main,
  side,
  mono = false,
  alert = false,
}: {
  main: string
  side?: string | undefined
  mono?: boolean
  alert?: boolean
}) {
  return (
    <li>
      <span className="tl-item" data-alert={alert ? '' : undefined}>
        <span className={mono ? 'tl-item-main mono' : 'tl-item-main'} title={main}>
          {main}
        </span>
        {side ? <span className="tl-item-side">{side}</span> : null}
      </span>
    </li>
  )
}

function MoreItem({ count }: { count: number }) {
  return count > 0 ? <li className="hc-more">+{formatNumber(count)} more</li> : null
}

/** One row of stacked activity: thin segments in the fixed order, then the counts of the top 3 groups. */
function ActivityRow({ row }: { row: TurnRow }) {
  const shares = activityShares(row)
  if (!shares.length) return null
  return (
    <div className="tl-activity">
      <span className="tl-stack" aria-hidden="true">
        {shares.map((item) => (
          <span key={item.kind} className="tl-seg" data-kind={item.kind} style={{ flexGrow: item.share }} />
        ))}
      </span>
      <span className="tl-kinds">
        {topActivities(row, 3).map((item) => (
          <span key={item.kind} className="tl-kind" data-kind={item.kind}>
            {countOf(item.count, ACTIVITY_TEXT[item.kind].one, ACTIVITY_TEXT[item.kind].noun)}
          </span>
        ))}
      </span>
    </div>
  )
}

export interface TurnCardProps {
  id: string
  turns: readonly TurnRow[]
  /** The node's first timestamp in ms, for the offsets. */
  start: number
  /** Subagent nodes by their spawning tool call ID. */
  subagents: ReadonlyMap<string, TreeNode>
  pages: PageInfo
  /** Loads the prompt and reply of every turn once per node. */
  loadTexts: () => Promise<ReadonlyMap<number, TurnText>>
}

/**
 * The turn summary card (spec U13 and "Hover card design rules"): is this turn worth a jump?
 * - Header: "Turn 3", its time and offset. Stats: duration, tool calls, tokens, errors.
 * - Sections: the prompt (3 lines), "What changed" (the activity row, up to 3 files or commands, the subagents in one line), the reply (3 lines). Empty sections are left out.
 * - The texts load on the first interest; the rail also starts the load when the pointer enters it.
 */
export function TurnCard({ id, turns, start, subagents, pages, loadTexts }: TurnCardProps) {
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [subject, setSubject] = useState<{ index: number; keyboard: boolean } | null>(null)
  const [texts, setTexts] = useState<ReadonlyMap<number, TurnText> | null>(null)
  const [textState, setTextState] = useState<TextState>(TextState.Idle)
  const stateRef = useRef<TextState>(TextState.Idle)
  useNoTabStops(card)
  useInterest(card, (source) => {
    const index = Number(source.dataset.turn)
    if (!Number.isInteger(index) || !turns[index]) return
    flushSync(() => setSubject({ index, keyboard: source.matches(':focus-visible') }))
    if (stateRef.current !== TextState.Idle) return
    stateRef.current = TextState.Loading
    setTextState(TextState.Loading)
    loadTexts().then(
      (map) => {
        stateRef.current = TextState.Ready
        setTexts(map)
        setTextState(TextState.Ready)
      },
      () => {
        stateRef.current = TextState.Failed
        setTextState(TextState.Failed)
      },
    )
  })

  const row = subject ? turns[subject.index] : undefined
  return (
    <RailCard id={id} className="tl-card-turn" cardRef={setCard}>
      {row && subject ? (
        <TurnBody
          row={row}
          start={start}
          text={texts?.get(row.turn)}
          textState={textState}
          subagents={subagents}
          foot={jumpText(subject.keyboard, row.n, pages)}
        />
      ) : null}
    </RailCard>
  )
}

/** The props of {@link TurnBody}. */
export interface TurnBodyProps {
  row: TurnRow
  /** The node's first timestamp in ms, for the offsets. */
  start: number
  text: TurnText | undefined
  textState: TextState
  subagents: ReadonlyMap<string, TreeNode>
  /** The jump hint of the hover card. Leave it out in the sheet. */
  foot?: string | undefined
  /** True in the timeline sheet: excerpts show in full. */
  inSheet?: boolean
}

/**
 * The content of a turn card. The rail's {@link TurnCard} and the timeline sheet (`TimelineSheet.tsx`) both render it, so the two forms cannot drift.
 */
export function TurnBody({ row, start, text, textState, subagents, foot, inSheet = false }: TurnBodyProps) {
  const duration = (parseTime(row.last_ts) - parseTime(row.ts)) / 1000
  const items: ReactNode[] = []
  row.files.forEach((file, index) => {
    const edits = row.file_edits[index] ?? 0
    items.push(
      <Item
        key={`f${file}`}
        main={middlePath(file, 52)}
        side={`${formatNumber(edits)} ${plural(edits, 'edit')}`}
        mono
      />,
    )
  })
  row.commands.forEach((command, index) => {
    const code = row.exit_codes[index] ?? null
    items.push(
      <Item
        key={`c${index}`}
        main={oneLine(command, 90)}
        side={code !== null ? `exit ${code}` : undefined}
        mono
        alert={code !== null && code !== 0}
      />,
    )
  })
  const shown = items.slice(0, LIST_ITEMS)
  const more = row.file_count + row.command_count - shown.length
  const started = row.spawn_ids.map((spawn) => subagents.get(spawn)).filter((node): node is TreeNode => Boolean(node))
  const changed = shown.length > 0 || started.length > 0 || activityShares(row).length > 0
  const prompt = text?.prompt ?? ''
  const reply = text?.reply ?? ''
  return (
    <CardContent
      title={`Turn ${formatNumber(row.turn)}`}
      chips={whenChips(row.ts, start)}
      foot={foot}
      inSheet={inSheet}
      stats={[
        Number.isFinite(duration) && { value: formatSeconds(Math.max(0, duration)), label: 'long' },
        { value: formatNumber(row.tool_calls), label: plural(row.tool_calls, 'tool call') },
        row.fresh_tokens > 0 && { value: formatCompact(row.fresh_tokens), label: 'tokens' },
        { value: formatNumber(row.errors), label: plural(row.errors, 'error'), alert: row.errors > 0 },
      ]}
    >
      {textState === TextState.Loading || textState === TextState.Idle ? (
        <p className="hc-note">Loading the prompt and the reply.</p>
      ) : textState === TextState.Failed ? (
        <p className="hc-note">The prompt and the reply did not load.</p>
      ) : prompt ? (
        <HoverSection label="Prompt">
          <HoverExcerpt lines={3}>
            <Markdown text={prompt} breaks />
          </HoverExcerpt>
        </HoverSection>
      ) : null}
      {changed ? (
        <HoverSection label="What changed">
          <ActivityRow row={row} />
          {shown.length ? (
            <ul className="hc-list">
              {shown}
              <MoreItem count={more} />
            </ul>
          ) : null}
          {started.length ? (
            <p className="tl-line">
              Started {formatNumber(started.length)} {plural(started.length, 'subagent')}:{' '}
              {started.map((node, index) => (
                <span key={node.session_id}>
                  <span
                    className="tl-agent-dot"
                    style={{ background: agentTypeColor(typeKey(node)) }}
                    aria-hidden="true"
                  />
                  {nodeName(node)}
                  {index < started.length - 1 ? ', ' : ''}
                </span>
              ))}
            </p>
          ) : null}
        </HoverSection>
      ) : null}
      {reply ? (
        <HoverSection label="Reply">
          <HoverExcerpt lines={3}>
            <Markdown text={reply} />
          </HoverExcerpt>
        </HoverSection>
      ) : null}
    </CardContent>
  )
}

export interface EventCardProps {
  id: string
  marks: ReadonlyMap<string, EventMark>
  total: number
  start: number
  pages: PageInfo
}

/** The title of an event mark: one event or a cluster. */
export function eventTitle(mark: EventMark): string {
  const count = mark.events.length
  const first = mark.events[0]
  if (mark.kind === EventKind.Error) return count > 1 ? `${formatNumber(count)} tool errors` : 'Tool error'
  if (mark.kind === EventKind.Compaction) return MARK_LOOK[MarkKind.Compaction].text
  if (count > 1) return `${formatNumber(count)} commits and pull requests`
  return first?.label === 'gh pr create' ? 'Pull request created' : 'Commit'
}

/** The small card of an event mark (spec U13): what happened, where, and its text at 4 lines. Subagents have their own card ({@link AgentCard}). */
export function EventCard({ id, marks, total, start, pages }: EventCardProps) {
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [subject, setSubject] = useState<{ key: string; keyboard: boolean } | null>(null)
  useNoTabStops(card)
  useInterest(card, (source) => {
    const key = source.dataset.mark
    if (!key || !marks.has(key)) return
    flushSync(() => setSubject({ key, keyboard: source.matches(':focus-visible') }))
  })
  const mark = subject ? marks.get(subject.key) : undefined
  return (
    <RailCard id={id} className="tl-card-event" cardRef={setCard} kind={mark?.kind}>
      {mark && subject ? (
        <EventBody mark={mark} total={total} start={start} foot={jumpText(subject.keyboard, mark.n, pages)} />
      ) : null}
    </RailCard>
  )
}

/**
 * The content of an event card. The rail's {@link EventCard} and the timeline sheet's compaction rows both render it.
 * - `foot` is the hover card's jump hint. `inSheet` (the timeline sheet) drops the footer and shows the excerpts in full.
 */
export function EventBody({
  mark,
  total,
  start,
  foot,
  inSheet = false,
}: {
  mark: EventMark
  total: number
  start: number
  foot?: string | undefined
  inSheet?: boolean
}) {
  const first = mark.events[0]!
  const where: Stat =
    mark.events.length > 1
      ? { value: `${formatNumber(mark.n)} to ${formatNumber(mark.last)}`, label: `of ${formatNumber(total)} parts` }
      : { value: formatNumber(mark.n), label: `of ${formatNumber(total)} parts` }
  const chips = whenChips(first.ts, start)
  if (mark.kind === EventKind.Compaction) {
    return (
      <CardContent title={eventTitle(mark)} chips={chips} foot={foot} inSheet={inSheet} stats={[where]}>
        {first.text ? (
          <HoverSection label="Summary">
            <HoverExcerpt lines={4}>
              <Markdown text={first.text} />
            </HoverExcerpt>
          </HoverSection>
        ) : null}
      </CardContent>
    )
  }
  const isError = mark.kind === EventKind.Error
  const exit = first.exit_code
  const listed = mark.events.length > 1 ? mark.events.slice(0, LIST_ITEMS) : []
  return (
    <CardContent
      title={eventTitle(mark)}
      chips={mark.events.length > 1 ? chips : [first.label || first.tool_name || 'Tool', ...chips.slice(0, 1)]}
      foot={foot}
      inSheet={inSheet}
      stats={[
        where,
        mark.events.length === 1 &&
          exit !== null && { value: String(exit), label: 'exit code', alert: isError && exit !== 0 },
      ]}
    >
      {listed.length ? (
        <HoverSection label={isError ? 'Errors' : 'Commands'}>
          <ul className="hc-list">
            {listed.map((item) => (
              <Item
                key={`${item.n}-${item.tool_call_id}`}
                main={item.label || item.tool_name || 'Tool'}
                side={`part ${formatNumber(item.n)}${item.exit_code !== null && item.exit_code !== 0 ? `, exit ${item.exit_code}` : ''}`}
                alert={isError}
              />
            ))}
            <MoreItem count={mark.events.length - listed.length} />
          </ul>
        </HoverSection>
      ) : null}
      {first.text ? (
        <HoverSection label={isError ? (listed.length ? 'First output' : 'Output') : 'Command'}>
          <HoverExcerpt lines={4}>
            <pre className="tl-code">{first.text.trim()}</pre>
          </HoverExcerpt>
        </HoverSection>
      ) : null}
    </CardContent>
  )
}

export interface AgentCardProps {
  id: string
  marks: ReadonlyMap<string, AgentMark>
  /** The node the rail maps, the parent of its subagents and runs: a model chip shows only when it differs. */
  node: TreeNode
  /** The tree's main session: the `session_previews` param. */
  rootId: string
  start: number
  /** Tree nodes by their spawning call id (`spawnMap`): subagents, and Workflow runs by each of their calls. */
  subagents: ReadonlyMap<string, TreeNode>
  pages: PageInfo
}

/** Items in a merged icon's list before "+N more". */
const AGENT_LIST_ITEMS = 3

/**
 * The card of an icon of the subagent column (spec U14, U16), on the shared shell.
 * - One subagent or one Workflow run: the tree drawer's quick look in content ({@link quickLookHead}, {@link QuickLookBody}). A run shows its status, run time, agents and failed agents, then its phases, its launch summary and its result. Footer: it opens the node.
 * - A merged icon: "2 subagents and 1 workflow run", their totals, and up to 3 of them, then "+N more". Footer: a click opens its list ({@link AgentList}).
 * - While a list is open, the card does not open: it would cover the list beside the rail.
 *
 * <agent>
 * - The texts come from `session_previews` with the drawer's exact params (`{ session: rootId }`), so the rail, the drawer and the transcript's subagent cards (`parts.tsx` `SubagentPreview`) share one cached fetch. The rail starts it on the first interest; a subagent card that the reader sees starts it too.
 * - Until the previews arrive, a subagent's prompt is its Agent call's prompt and a run's summary is its Workflow call's launch summary (`session_events` text), so a first hover is not empty.
 * </agent>
 */
export function AgentCard({ id, marks, node, rootId, start, subagents, pages }: AgentCardProps) {
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [subject, setSubject] = useState<{ key: string; keyboard: boolean } | null>(null)
  useNoTabStops(card)
  useInterest(card, (source, event) => {
    const key = source.dataset.agent
    if (document.querySelector(`.${LIST_CLASS}:popover-open`)) {
      event.preventDefault()
      return
    }
    if (!key || !marks.has(key)) return
    flushSync(() => setSubject({ key, keyboard: source.matches(':focus-visible') }))
  })
  const params = useMemo(() => ({ session: rootId }), [rootId])
  const previewQuery = useSavedQuery(SessionQuery.Previews, { params, enabled: subject !== null })
  const rows = previewQuery.isPlaceholderData ? undefined : previewQuery.data?.rows
  const previews = useMemo(
    () => new Map(parseRows(rows ?? [], previewSchema).map((row) => [row.session_id, row])),
    [rows],
  )
  const status = previewQuery.isError ? PreviewStatus.Failed : rows ? PreviewStatus.Ready : PreviewStatus.Loading
  const mark = subject ? marks.get(subject.key) : undefined
  const first = mark?.events[0]
  const single = mark?.events.length === 1
  const child = first ? subagents.get(first.tool_call_id) : undefined
  return (
    <RailCard
      id={id}
      className="tl-card-agent"
      cardRef={setCard}
      size={single ? HoverCardSize.Wide : HoverCardSize.Narrow}
    >
      {mark && first && subject ? (
        single ? (
          <AgentBody
            event={first}
            child={child}
            parent={node}
            preview={previews.get(child?.session_id ?? '')}
            status={status}
            start={start}
            keyboard={subject.keyboard}
            pages={pages}
          />
        ) : (
          <AgentGroupBody
            mark={mark}
            subagents={subagents}
            start={start}
            foot={`${subject.keyboard ? 'Enter' : 'Click'} to list the runs, each with a link to its call`}
          />
        )
      ) : null}
    </RailCard>
  )
}

/** The agent type of an Agent call without a tree node: the label's part before ": ". */
const labelType = (event: EventRow): string => event.label.split(':')[0] || 'Subagent'

/** The name of a run in a list or a card title: its tree node's name, else its call's description (a subagent) or launch summary (a Workflow call). */
function runName(event: EventRow, child: TreeNode | undefined): string {
  if (child) return nodeName(child)
  if (event.kind === EventKind.Workflow) return event.text || 'Workflow run'
  const type = labelType(event)
  return event.label.slice(type.length + 2) || type
}

/** The dot color of a run: the workflow blue for a Workflow call, else the agent type color. */
const runDot = (event: EventRow, child: TreeNode | undefined): string =>
  event.kind === EventKind.Workflow ? WORKFLOW_COLOR : agentTypeColor(child ? typeKey(child) : labelType(event))

/** The card body of one subagent or one Workflow run: the tree drawer's quick look, then the footer. A call without a tree node shows what its call says. */
function AgentBody({
  event,
  child,
  parent,
  preview,
  status,
  start,
  keyboard,
  pages,
}: {
  event: EventRow
  child: TreeNode | undefined
  parent: TreeNode
  preview: Preview | undefined
  status: PreviewStatus
  start: number
  keyboard: boolean
  pages: PageInfo
}) {
  const workflow = event.kind === EventKind.Workflow
  if (!child) {
    return (
      <CardContent
        title={runName(event, undefined)}
        dot={runDot(event, undefined)}
        chips={[workflow ? 'Workflow run' : labelType(event), ...whenChips(event.ts, start).slice(0, 1)]}
        stats={[]}
        foot={jumpText(keyboard, event.n, pages)}
      >
        {event.text && !workflow ? (
          <HoverSection label="Prompt">
            <PreviewText text={event.text} breaks status={status} empty="This subagent has no prompt text." />
          </HoverSection>
        ) : null}
      </CardContent>
    )
  }
  const head = quickLookHead(child, parent)
  const foot = quickLookFoot(child)
  return (
    <CardContent
      title={head.title}
      icon={isWorkflow(child) ? <WorkflowMark /> : <HarnessMark harness={child.harness} model={child.model} title />}
      dot={runDot(event, child)}
      chips={head.chips}
      stats={head.stats}
      foot={keyboard ? foot.keyboard : foot.pointer}
    >
      <QuickLookBody node={child} preview={preview} status={status} prompt={event.text} />
    </CardContent>
  )
}

/** The class of a merged icon's list ({@link AgentList}): `timeline.css` places it, and {@link AgentCard} checks for an open one. */
const LIST_CLASS = 'tl-list'

/**
 * The list of a merged icon of the subagent column (owner choice for open question Q1, spec follow-ups-and-hook-hardening item G): one link per run, to its call in the transcript.
 * - A `popover="auto"` after the rail's toolbar, so its links are no toolbar items. The icon opens it with `popovertarget`, which gives the icon `aria-expanded` for the list.
 * - Keyboard: when the icon had keyboard focus, focus moves to the first link. Tab moves between the links. Escape closes the list and the browser puts focus back on the icon. The list closes when focus leaves it.
 * - A plain click closes the list first and then jumps with the rail's jump. A modified click opens the link (`?n=`, a one-time jump target) in a new tab.
 */
export function AgentList({
  id,
  mark,
  node,
  routeId,
  defaultNode,
  start,
  subagents,
  onJump,
}: {
  id: string
  mark: AgentMark
  /** The node that the rail maps: the transcript of the calls. */
  node: TreeNode
  routeId: string
  defaultNode: string
  start: number
  subagents: ReadonlyMap<string, TreeNode>
  onJump: (n: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const title = runsTitle(mark.events)
  return (
    <div
      ref={list}
      id={id}
      popover="auto"
      className={`overlay-surface ${LIST_CLASS}`}
      role="group"
      aria-labelledby={`${id}-title`}
      onToggle={(event) => {
        const opener = document.activeElement
        if (event.newState !== 'open' || !(opener instanceof HTMLElement)) return
        if (opener.getAttribute('popovertarget') === id && opener.matches(':focus-visible'))
          list.current?.querySelector<HTMLElement>('a')?.focus()
      }}
      onBlur={(event) => {
        const element = list.current
        const next = event.relatedTarget
        if (element?.matches(':popover-open') && !(next instanceof Node && element.contains(next)))
          element.hidePopover()
      }}
    >
      <p id={`${id}-title`} className="tl-list-title">
        {title}
      </p>
      <ul>
        {mark.events.map((event) => {
          const child = subagents.get(event.tool_call_id)
          const when = whenChips(event.ts, start).at(-1)
          return (
            <li key={event.tool_call_id || event.n}>
              <Link
                to="/session/$id"
                params={{ id: routeId }}
                search={{ ...nodeSearch(node.session_id, defaultNode), n: event.n }}
                className="tl-list-link"
                onClick={(click) => {
                  if (!isPlainClick(click)) return
                  click.preventDefault()
                  list.current?.hidePopover()
                  onJump(event.n)
                }}
              >
                <span
                  className="tl-agent-dot"
                  data-kind={event.kind === EventKind.Workflow ? EventKind.Workflow : undefined}
                  style={{ background: runDot(event, child) }}
                  aria-hidden="true"
                />
                <span className="tl-list-name">{runName(event, child)}</span>
                <span className="tl-list-side">
                  {when ? `${when}, ` : ''}part {formatNumber(event.n)}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** "2 subagents and 1 workflow run": the counts of a merged icon by kind. */
export function runsTitle(events: readonly Pick<EventRow, 'kind'>[]): string {
  const workflows = events.filter((event) => event.kind === EventKind.Workflow).length
  const subagents = events.length - workflows
  const part = (count: number, one: string) => (count ? `${formatNumber(count)} ${plural(count, one)}` : '')
  return [part(subagents, 'subagent'), part(workflows, 'workflow run')].filter(Boolean).join(' and ')
}

/** The card body of a merged icon: its counts by kind, their totals, up to 3 names with run times (and a run's agent count), with both kinds named ({@link listedRuns}), then "+N more". */
function AgentGroupBody({
  mark,
  subagents,
  start,
  foot,
}: {
  mark: AgentMark
  subagents: ReadonlyMap<string, TreeNode>
  start: number
  foot: string
}) {
  const runs = mark.events.map((event) => ({ event, child: subagents.get(event.tool_call_id) }))
  const known = runs.flatMap((run) => (run.child ? [run.child] : []))
  const sum = (pick: (node: TreeNode) => number) => known.reduce((total, item) => total + pick(item), 0)
  const longest = Math.max(0, ...known.map((item) => durationSeconds(item) ?? 0))
  const errors = sum((item) => item.tool_errors)
  return (
    <CardContent
      title={runsTitle(mark.events)}
      chips={whenChips(mark.events[0]!.ts, start).slice(0, 1)}
      foot={foot}
      stats={
        known.length
          ? [
              { value: formatSeconds(longest), label: 'longest duration' },
              { value: formatNumber(sum((item) => item.tool_calls)), label: 'tool calls' },
              { value: formatCompact(sum((item) => item.fresh_tokens)), label: 'fresh tokens' },
              { value: formatNumber(errors), label: plural(errors, 'error'), alert: errors > 0 },
            ]
          : []
      }
    >
      <HoverSection
        label={
          runs.every((run) => run.event.kind === EventKind.Workflow)
            ? 'Workflow runs'
            : runs.some((run) => run.event.kind === EventKind.Workflow)
              ? 'Subagents and workflow runs'
              : 'Subagents'
        }
      >
        <ul className="hc-list">
          {listedRuns(mark.events, AGENT_LIST_ITEMS).map((event) => {
            const child = subagents.get(event.tool_call_id)
            const elapsed = child ? durationSeconds(child) : null
            const side = [
              child && isWorkflow(child) ? `${formatNumber(child.agents)} ${plural(child.agents, 'agent')}` : '',
              elapsed !== null ? formatSeconds(elapsed) : '',
            ]
              .filter(Boolean)
              .join(', ')
            return (
              <li key={event.tool_call_id || event.n}>
                <span className="tl-item">
                  <span className="tl-item-main">
                    <span
                      className="tl-agent-dot"
                      data-kind={event.kind === EventKind.Workflow ? EventKind.Workflow : undefined}
                      style={{ background: runDot(event, child) }}
                      aria-hidden="true"
                    />
                    {runName(event, child)}
                  </span>
                  {side ? <span className="tl-item-side">{side}</span> : null}
                </span>
              </li>
            )
          })}
          <MoreItem count={runs.length - AGENT_LIST_ITEMS} />
        </ul>
      </HoverSection>
    </CardContent>
  )
}

/**
 * The legend swatch of a mark kind: the same shape and color as on the rail, so the rail legend and the anatomy legend read alike.
 * <agent>Needs the `--tl-<kind>` colors of `timeline-model.ts` `railColors()` on an ancestor: the rail sets them on its `nav`, the anatomy legend on its list.</agent>
 */
export function MarkKey({ kind }: { kind: MarkKind }) {
  return (
    <span className={`tl-key tl-key-${kind}`} aria-hidden="true">
      {kind === MarkKind.Spawn ? (
        <BotIcon aria-hidden="true" />
      ) : kind === MarkKind.Workflow ? (
        <WorkflowIcon aria-hidden="true" />
      ) : null}
    </span>
  )
}

/** The event kinds of the legend, loudest first. */
const LEGEND_EVENTS: readonly MarkKind[] = [
  MarkKind.Spawn,
  MarkKind.Workflow,
  MarkKind.Compaction,
  MarkKind.Error,
  MarkKind.Commit,
]

/**
 * The legend of the rail: a toggletip on the header icon (hover, focus or click), not permanent chrome (spec U13).
 * - The icon button opens it with `popovertarget` too, so it carries `aria-expanded`, kept in sync from `toggle` (`hovercard` guide: a hint whose trigger also opens it).
 * - The texts and colors come from {@link MARK_LOOK} and {@link ACTIVITY_TEXT}, as on the rail and the anatomy chart.
 */
export function LegendCard({ id, triggerId }: { id: string; triggerId: string }) {
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!card) return
    const sync = (event: Event) =>
      document
        .getElementById(triggerId)
        ?.setAttribute('aria-expanded', String((event as ToggleEvent).newState === 'open'))
    card.addEventListener('toggle', sync)
    return () => card.removeEventListener('toggle', sync)
  }, [card, triggerId])
  return (
    <RailCard id={id} className="tl-card-legend" cardRef={setCard}>
      <article className="hc-card">
        <header className="hc-head">
          <h3 className="hc-title">Session timeline</h3>
        </header>
        <div className="hc-body">
          <HoverSection label="Activity, on the left">
            <ul className="tl-legend">
              {ACTIVITY_ORDER.map((kind) => (
                <li key={kind}>
                  <span className="tl-key tl-key-bar" data-kind={kind} aria-hidden="true" />
                  {ACTIVITY_TEXT[kind].label}
                </li>
              ))}
            </ul>
            <p className="hc-note">A longer bar has more tool calls.</p>
          </HoverSection>
          <HoverSection label="Turns, in the middle">
            <p className="hc-note">
              {MARK_LOOK[MarkKind.Turn].text}. Turns alternate in shade, and a wider turn used more tools.
            </p>
          </HoverSection>
          <HoverSection label="Events and subagents, on the right">
            <ul className="tl-legend">
              {LEGEND_EVENTS.map((kind) => (
                <li key={kind}>
                  <MarkKey kind={kind} />
                  {MARK_LOOK[kind].text}
                </li>
              ))}
            </ul>
            <p className="hc-note">
              A stem runs from each subagent or workflow run to its result. A number counts merged icons. Close errors
              merge into one bar.
            </p>
          </HoverSection>
        </div>
        <div className="hc-body">
          <HoverSection label="Keys in the transcript">
            <dl className="tl-keys">
              <div>
                <dt>
                  <kbd>j</kbd> <kbd>k</kbd>
                </dt>
                <dd>Next or previous part</dd>
              </div>
              <div>
                <dt>
                  <kbd>]</kbd> <kbd>[</kbd>
                </dt>
                <dd>Next or previous turn</dd>
              </div>
            </dl>
          </HoverSection>
        </div>
        <footer className="hc-foot">The light band marks the parts on screen.</footer>
      </article>
    </RailCard>
  )
}
