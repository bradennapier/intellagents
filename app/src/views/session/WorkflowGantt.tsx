import { useQueries } from '@tanstack/react-query'
import { Link, useLocation, useRouter } from '@tanstack/react-router'
import { CheckIcon, ChevronRightIcon, MinusIcon, XIcon } from 'lucide-react'
import {
  type CSSProperties,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { dataKeys, runSavedQuery } from '../../data/client'
import { formatCompact, formatNumber } from '../../data/format'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { hideHoverCards, holdHoverCards, HoverPlacement, hoverTrigger } from '../../shell/hovercard/HoverCard'
import { useMediaQuery } from '../../shell/useMediaQuery'
import { SessionQuery } from './data'
import {
  agentToRestore,
  ganttMemory,
  type PhaseLane,
  phaseLabel,
  phaseLanes,
  PREVIEW_ROWS,
  previewOpen,
  rememberGantt,
  ROW_CHUNK,
  rowsFor,
  startsOpen,
} from './gantt-model'
import { PreviewStatus, QuickLook, QuickLookInfo } from './QuickLook'
import { parseRows } from './reader/transcript-model'
import { HOVER_POINTER, onPlainClick, TREE_LINK_ACTIVE } from './SessionTree'
import {
  formatTraceDuration,
  rowTitle,
  startOffsetText,
  TraceAxis,
  TraceBar,
  TraceErrorKey,
  TraceSummary,
  traceStyle,
  trackPlacement,
  useTraceScale,
} from './Trace'
import {
  BadgeTone,
  barPosition,
  durationSeconds,
  nodeName,
  nodeSearch,
  previewSchema,
  RunStatus,
  type Span,
  type TreeNode,
  WORKFLOW_COLOR,
  type WorkflowRun,
} from './tree-model'
import './workflow-gantt.css'

/** The label of each run status: the row badge, the legend and the row's accessible name. */
export const STATUS_LABEL: Readonly<Record<RunStatus, string>> = {
  [RunStatus.Done]: 'Done',
  [RunStatus.Failed]: 'Failed',
  [RunStatus.Open]: 'No result',
}

/** The legend order of the statuses. Each has its own bar look (`data-status` in `session.css`): solid workflow blue, red, or blue stripes. Color is never the only cue: a row names a failed or open status in words. */
const STATUS_ORDER: readonly RunStatus[] = [RunStatus.Done, RunStatus.Failed, RunStatus.Open]

const STATUS_ICON = {
  [RunStatus.Done]: CheckIcon,
  [RunStatus.Failed]: XIcon,
  [RunStatus.Open]: MinusIcon,
} as const

/** What every row of one chart shares. */
interface RowContext {
  span: Span | null
  routeId: string
  defaultNode: string
  /** The shared card's id; null when the pointer cannot hover, so the rows open no card. */
  cardId: string | null
  /** Called on a plain click of a row ({@link onPlainClick}): remembers the agent for Back, then calls the page's `onOpenNode`. */
  onOpen: (agent: string) => void
  /** The Workflow run: the parent of each row's {@link QuickLookInfo}. */
  workflow: TreeNode
  /** The `session` param of the previews loads: the run's tree top. */
  previewSession: string
  /**
   * True in the transcript's run card ({@link WorkflowGanttPreview}): a view-only chart.
   * - Agent rows are static text: no link, no info button, no hover card.
   * - Phase rows are static headers: no button, no toggle. A closed phase never renders its rows.
   */
  preview: boolean
}

/** The history entry key of a location state: TanStack Router writes `__TSR_key` (older entries have `key`). */
const entryKey = (state: { __TSR_key?: string; key?: string }): string => state.__TSR_key ?? state.key ?? ''

/**
 * One agent row: a link to the agent's transcript (`?node=`), with its name, one status or error badge and its run time, then its bar.
 * Failed agents show their result. Other agents show their result and any tool errors.
 * The preview opens on focus, hover or the separate info button, depending on the input method.
 */
const AgentRow = memo(function AgentRow({
  run,
  index,
  rows,
  phase,
}: {
  run: WorkflowRun
  index: number
  rows: RowContext
  phase: string
}) {
  const seconds = durationSeconds(run)
  const previewParams = useMemo(
    () => ({ session: rows.previewSession, workflow: rows.workflow.session_id, phase }),
    [rows.previewSession, rows.workflow.session_id, phase],
  )
  const offset = startOffsetText(run.first_ts, rows.span)
  const elapsed = seconds === null ? 'No recorded time' : formatTraceDuration(seconds)
  const bar = barPosition(run, rows.span)
  const StatusIcon = STATUS_ICON[run.status]
  const name = nodeName(run)
  const content = (
    <>
      <span className="tree-row-main">
        <span className="tree-row-title">
          <HarnessMark harness={run.harness} model={run.model} title />
          <span className="tree-row-name">{name}</span>
          <span className="tree-row-duration">{elapsed}</span>
        </span>
        <span className="gantt-meta">
          <span className="gantt-state">
            <StatusIcon aria-hidden="true" />
            {STATUS_LABEL[run.status]}
          </span>
          {run.status !== RunStatus.Failed && run.tool_errors > 0 ? (
            <span className="badge" data-tone={BadgeTone.Error}>
              {formatNumber(run.tool_errors)} {run.tool_errors === 1 ? 'error' : 'errors'}
            </span>
          ) : null}
        </span>
        <span className="visually-hidden">
          {offset ? `${offset}. ` : ''}
          {formatNumber(run.tool_calls)} tool calls. {formatCompact(run.fresh_tokens)} fresh tokens.
        </span>
      </span>
      <TraceBar bar={bar && seconds === 0 ? { ...bar, width: 0 } : bar} showEmptyTrack={rows.span !== null} />
    </>
  )
  return (
    <li className="tree-item" data-status={run.status} style={{ '--i': index } as CSSProperties}>
      {rows.preview ? (
        <div className="tree-row" title={rowTitle(name, run.first_ts, rows.span)}>
          {content}
        </div>
      ) : (
        <Link
          className="tree-row"
          title={rowTitle(name, run.first_ts, rows.span)}
          to="/session/$id"
          params={{ id: rows.routeId }}
          search={nodeSearch(run.session_id, rows.defaultNode)}
          activeOptions={TREE_LINK_ACTIVE}
          data-agent={run.session_id}
          onClick={onPlainClick(() => rows.onOpen(run.session_id))}
          {...(rows.cardId ? hoverTrigger(rows.cardId, false) : {})}
        >
          {content}
        </Link>
      )}
      {rows.cardId || rows.preview ? null : (
        <QuickLookInfo
          node={run}
          parent={rows.workflow}
          color={run.status === RunStatus.Failed ? 'var(--error)' : WORKFLOW_COLOR}
          span={rows.span}
          previewParams={previewParams}
        />
      )}
    </li>
  )
})

/**
 * The agent rows of one open phase, rendered in steps of {@link ROW_CHUNK}: the rows below the first steps render only when the list end comes near the window.
 * - A sentinel row after the rendered rows starts the next step when it is within about a screen of the window. Tab to the last row scrolls it into view, so the keyboard reaches every row.
 * - The steps render in a transition, so a scroll or a click never waits for them.
 * - `restoreIndex` is the row that Back brings back ({@link rowsFor}): the first render already holds it. -1 for none.
 */
function AgentRows({
  phase,
  runs,
  rows,
  restoreIndex,
  open,
}: {
  phase: string
  runs: readonly WorkflowRun[]
  rows: RowContext
  restoreIndex: number
  open: boolean
}) {
  const [count, setCount] = useState(() => rowsFor(restoreIndex, runs.length))
  const sentinel = useRef<HTMLLIElement>(null)
  useEffect(() => {
    const node = sentinel.current
    if (!open || !node || count >= runs.length) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) startTransition(() => setCount((shown) => Math.min(runs.length, shown + ROW_CHUNK)))
      },
      { rootMargin: '0px 0px 100% 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [count, open, runs.length])
  const more = runs.length - count
  return (
    <ul className="tree-kids gantt-agents">
      {runs.slice(0, count).map((run, index) => (
        <AgentRow key={run.session_id} run={run} index={index} rows={rows} phase={phase} />
      ))}
      {more > 0 ? (
        <li ref={sentinel} className="gantt-more">
          {formatNumber(more)} more {more === 1 ? 'agent shows' : 'agents show'} as you scroll.
        </li>
      ) : null}
    </ul>
  )
}

/** "From 12 min to 57 min, up to 28 at once": where the phase sits on the axis and its peak. */
function phaseFacts(lane: PhaseLane, span: Span | null): string {
  const facts: string[] = []
  if (lane.span && span) {
    const from = (lane.span.start - span.start) / 1000
    const to = (lane.span.end - span.start) / 1000
    facts.push(`${from > 0 ? `From ${formatTraceDuration(from)}` : 'From the start'} to ${formatTraceDuration(to)}`)
  }
  if (lane.runs.length > 1 && lane.peak > 0)
    facts.push(lane.peak > 1 ? `up to ${formatNumber(lane.peak)} at once` : 'one at a time')
  const text = facts.join(', ')
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : ''
}

/**
 * One phase of the chart: a heading with a disclosure button, then its agent rows while it is open (modern-web-guidance "accordion": a custom accordion, because each phase is a section with its own heading).
 * - The button is one row of the trace grid: the phase name, its agent count, its failed agents and its run time, then its span on the axis.
 * - Closed, the span shows the density strip: how many of its agents ran in each slice of time. Open, its agent rows follow.
 * - A closed phase releases its agent rows after the panel shrinks. A phase of hundreds costs nothing until it opens.
 */
const PhaseRow = memo(function PhaseRow({
  lane,
  label,
  open,
  onToggle,
  rows,
  restoreIndex,
}: {
  lane: PhaseLane
  label: string
  open: boolean
  onToggle: (phase: string) => void
  rows: RowContext
  restoreIndex: number
}) {
  const listId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [retainRows, setRetainRows] = useState(open)
  if (open && !retainRows) setRetainRows(true)
  useLayoutEffect(() => {
    if (open || !retainRows) return
    const animations = panel.current?.getAnimations() ?? []
    if (!animations.length) {
      setRetainRows(false)
      return
    }
    let current = true
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (current) setRetainRows(false)
    })
    return () => {
      current = false
    }
  }, [open, retainRows])
  const seconds = lane.span ? (lane.span.end - lane.span.start) / 1000 : null
  const facts = phaseFacts(lane, rows.span)
  const head = (
    <>
      <span className="tree-row-main">
        <span className="tree-row-title">
          {rows.preview ? (
            <span aria-hidden="true" className="gantt-chevron" />
          ) : (
            <ChevronRightIcon aria-hidden="true" className="gantt-chevron" />
          )}
          <span className="tree-row-name">{label}</span>
          <span className="tree-row-duration">
            {seconds === null ? 'No recorded time' : formatTraceDuration(seconds)}
          </span>
        </span>
        <span className="gantt-meta">
          <span className="gantt-count">
            {formatNumber(lane.runs.length)} {lane.runs.length === 1 ? 'agent' : 'agents'}
          </span>
          {lane.failed > 0 ? (
            <span className="badge" data-tone={BadgeTone.Error}>
              {formatNumber(lane.failed)} failed
            </span>
          ) : null}
        </span>
        {facts ? <span className="gantt-facts">{facts}.</span> : null}
      </span>
      {rows.span ? (
        <span className="tree-row-time gantt-span" aria-hidden="true">
          {lane.bar ? (
            <>
              <span
                className="gantt-band"
                data-instant={seconds === 0 || undefined}
                style={{ '--left': `${lane.bar.left}%`, '--width': `${lane.bar.width}%` } as CSSProperties}
              />
              {lane.density.length ? (
                <span className="gantt-density">
                  {lane.density.map((slice) => (
                    <span
                      key={slice.at}
                      className="gantt-slice"
                      style={{ '--at': `${slice.at}%`, '--w': `${slice.width}%`, '--h': slice.height } as CSSProperties}
                    />
                  ))}
                </span>
              ) : null}
            </>
          ) : null}
        </span>
      ) : null}
    </>
  )
  return (
    <div className="gantt-phase" data-open={open || undefined}>
      {rows.preview ? (
        <div className="gantt-phase-head">
          <div className="tree-row gantt-phase-row">{head}</div>
        </div>
      ) : (
        <h3 className="gantt-phase-head">
          <button
            type="button"
            className="tree-row gantt-phase-row"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => onToggle(lane.phase)}
          >
            {head}
          </button>
        </h3>
      )}
      <div className="gantt-agent-panel" id={listId} ref={panel} inert={!open} aria-hidden={!open || undefined}>
        {open || (retainRows && !rows.preview) ? (
          <AgentRows phase={lane.phase} runs={lane.runs} rows={rows} restoreIndex={restoreIndex} open={open} />
        ) : null}
      </div>
    </div>
  )
})

/** The note under the legend of the full view, whose phases the reader opens and closes. */
const FULL_DENSITY_NOTE = 'When you close a phase, taller bars mean more agents ran at once in that phase.'
/** The note under the legend of the view-only preview, whose phases do not toggle. */
const PREVIEW_DENSITY_NOTE = 'In a closed phase, taller bars mean more agents ran at once.'

/** The bar colors of a chart (only when they differ or one is red), and the density note when a closed phase can show a strip. */
function GanttLegend({
  runs,
  lanes,
  note,
}: {
  runs: readonly WorkflowRun[]
  lanes: readonly PhaseLane[]
  note: string
}) {
  const statuses = STATUS_ORDER.filter((status) => runs.some((run) => run.status === status))
  const anyRed = runs.some((run) => run.status === RunStatus.Failed || run.tool_errors > 0)
  const hasDensity = lanes.some((lane) => lane.runs.length > 1 && lane.density.length > 0)
  return (
    <>
      {statuses.length > 1 || anyRed ? (
        <ul className="trace-legend" aria-label="Bar colors">
          {statuses.length > 1
            ? statuses.map((status) => (
                <li key={status} data-status={status}>
                  <span className="tree-swatch" aria-hidden="true" />
                  {STATUS_LABEL[status]}
                </li>
              ))
            : null}
          {anyRed ? <TraceErrorKey /> : null}
        </ul>
      ) : null}
      {hasDensity ? <p className="gantt-note">{note}</p> : null}
    </>
  )
}

/**
 * The Gantt chart of one Workflow run (spec unified-explorer U15 lane (c), U16): one bar per agent on a shared time axis, grouped by phase in phase order.
 * - Each agent row shows its status and duration. The preview shows tool calls, fresh tokens and tool errors.
 * - The header names the peak number of agents that ran at once and the wall time. Each phase row names its agent count and its span.
 * - Large phases start closed and show a density strip ({@link phaseLanes}). Open phases render their rows in steps ({@link AgentRows}).
 * - A click on a row opens that agent's transcript, and a plain click calls `onOpenNode`, so the page moves focus to the tree button after the remount.
 * - Back restores the chart ({@link ganttMemory}): the phases that were open, and the agent that was opened, rendered, on screen and focused. Its card stays closed for that focus.
 * - With a fine pointer that can hover, one shared quick-look card ({@link QuickLook} with `onInterest`) follows the row that has interest, over its bar track. Its texts load per phase (`session_previews` with `workflow` and `phase`) when the phase opens.
 * - A phase toggle changes the disclosure immediately and the panel animates its height. Additional agents render as the user scrolls.
 *
 * <agent>
 * - The layout is the drawer's trace grid ({@link TraceAxis}, {@link TraceBar}, `session.css` `@container trace`). Do not copy the row rules: add elements to its subgrid selector.
 * - The shared card moves one `anchor-name` (`--gantt-anchor`, set inline) to the bar track of the row that has interest, through `data-anchor` on the row link.
 * - A phase toggle closes the old preview before the rows move.
 * - Rows are subgrids, so `content-visibility` sits on their cells in `session.css`: on a row, its layout containment would end the subgrid.
 * </agent>
 */
export function WorkflowGantt({
  workflow,
  runs,
  routeId,
  defaultNode,
  onOpenNode,
}: {
  workflow: TreeNode
  runs: readonly WorkflowRun[]
  routeId: string
  defaultNode: string
  onOpenNode?: (() => void) | undefined
}) {
  const { span, axis, peak } = useTraceScale(runs)
  const lanes = useMemo(() => phaseLanes(runs, span), [runs, span])
  const runId = workflow.session_id
  const router = useRouter()
  const entry = useLocation({ select: (location) => entryKey(location.state) })
  /** The memory of this run, read once per mount: the view remounts per node, so this is where Back finds the chart's state. */
  const [memo] = useState(() => ganttMemory(runId))
  /** The phases that the user opened or closed: each one is the opposite of {@link startsOpen}, so a phase that a running workflow adds later still starts by the rule. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(memo.toggled)
  /** The agent that this mount brings back: only on Back or Forward to the entry of its click. */
  const [restore] = useState(() => agentToRestore(memo, entry))
  useEffect(() => rememberGantt(runId, { toggled }), [runId, toggled])
  const canHover = useMediaQuery(HOVER_POINTER)
  const rootRef = useRef<HTMLElement>(null)
  const prefix = `gantt${useId().replace(/[^\w-]/g, '')}`
  const cardId = `${prefix}-card`
  const anchorName = `--${prefix}-bar`
  const openNodeRef = useRef(onOpenNode)
  openNodeRef.current = onOpenNode
  const onOpen = useCallback(
    (agent: string) => {
      rememberGantt(runId, { opened: { agent, entry: entryKey(router.state.location.state) } })
      openNodeRef.current?.()
    },
    [runId, router],
  )
  const previewSession = workflow.root_session_id || workflow.tree_parent
  const rows = useMemo<RowContext>(
    () => ({
      span,
      routeId,
      defaultNode,
      cardId: canHover ? cardId : null,
      onOpen,
      workflow,
      previewSession,
      preview: false,
    }),
    [span, routeId, defaultNode, canHover, cardId, onOpen, workflow, previewSession],
  )

  const byId = useMemo(() => new Map(runs.map((run) => [run.session_id, run])), [runs])
  const [subject, setSubject] = useState<WorkflowRun | null>(null)
  const [placement, setPlacement] = useState<HoverPlacement>(HoverPlacement.TrackEnd)
  const anchored = useRef<HTMLElement | null>(null)
  /** The row that the restore focused: its card stays closed until the user moves the pointer or presses a key ("do not focus a trigger on open"). */
  const quiet = useRef<HTMLElement | null>(null)
  const onInterest = useCallback(
    (source: HTMLElement, event: Event) => {
      if (source === quiet.current) {
        event.preventDefault()
        return
      }
      const run = byId.get(source.dataset.agent ?? '')
      if (!run) return
      anchored.current?.removeAttribute('data-anchor')
      source.setAttribute('data-anchor', '')
      anchored.current = source
      flushSync(() => {
        setSubject(run)
        setPlacement(trackPlacement(barPosition(run, span)))
      })
    },
    [byId, span],
  )
  const isOpen = useCallback((lane: PhaseLane) => startsOpen(lane) !== toggled.has(lane.phase), [toggled])
  /**
   * One previews query per open phase, started when the phase opens, so the card text is there before the first hover (finding F16). An open phase is the only place a row can get interest.
   * - A run without phases has one lane with phase `''`: its query loads every agent of the run.
   * - Off without a fine pointer: no row opens a card.
   */
  const previewQueries = useQueries({
    queries: (canHover ? lanes.filter(isOpen) : []).map((lane) => {
      const params = { session: previewSession, workflow: runId, phase: lane.phase }
      return {
        queryKey: dataKeys.query(SessionQuery.Previews, params, 0),
        queryFn: ({ signal }: { signal: AbortSignal }) => runSavedQuery(SessionQuery.Previews, params, 0, signal),
      }
    }),
  })
  const previews = useMemo(
    () =>
      new Map(
        previewQueries
          .flatMap((query) => parseRows(query.data?.rows ?? [], previewSchema))
          .map((row) => [row.session_id, row]),
      ),
    [previewQueries],
  )
  const openLanes = lanes.filter(isOpen)
  const subjectQuery =
    previewQueries[
      Math.max(
        0,
        openLanes.findIndex((lane) => lane.phase === (subject?.workflow_phase ?? '')),
      )
    ]
  const previewStatus = subjectQuery?.isError
    ? PreviewStatus.Failed
    : subjectQuery?.data
      ? PreviewStatus.Ready
      : PreviewStatus.Loading

  /**
   * Back to the chart: the opened agent's row is rendered ({@link rowsFor}). Bring it on screen and focus it.
   * - In the next frame, after the router's scroll restoration, so the router does not move the row away again.
   * - `block: 'nearest'` keeps the router's place when the row is already on screen; the scroll padding and the rows' scroll margin keep it clear of the sticky bar and axis.
   */
  useEffect(() => {
    if (!restore) return
    const wake = new AbortController()
    const frame = requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector<HTMLElement>(`.tree-row[data-agent="${CSS.escape(restore)}"]`)
      if (!row) return
      quiet.current = row
      row.scrollIntoView({ block: 'nearest' })
      row.focus({ preventScroll: true })
      const end = () => {
        quiet.current = null
        wake.abort()
      }
      window.addEventListener('keydown', end, { signal: wake.signal, capture: true })
      window.addEventListener('pointermove', (event) => (event.movementX || event.movementY ? end() : undefined), {
        signal: wake.signal,
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      wake.abort()
    }
  }, [restore])

  /** The chart renders under the pointer that opened the run, so its cards wait for a real pointer move. */
  useEffect(() => {
    if (rootRef.current) holdHoverCards(rootRef.current)
  }, [])

  const toggle = useCallback((phase: string) => {
    hideHoverCards(rootRef.current)
    setToggled((current) => {
      const next = new Set(current)
      if (next.has(phase)) next.delete(phase)
      else next.add(phase)
      return next
    })
  }, [])

  const card = subject ?? runs[0]
  return (
    <section ref={rootRef} className="gantt-host" aria-label="Agents by phase over time">
      <div
        className="trace gantt"
        style={{ ...traceStyle(axis), '--gantt-anchor': anchorName, '--span-color': WORKFLOW_COLOR } as CSSProperties}
      >
        <header className="gantt-head">
          <TraceSummary peak={peak} span={span} noun="workflow agents" />
          <GanttLegend runs={runs} lanes={lanes} note={FULL_DENSITY_NOTE} />
        </header>
        {axis ? <TraceAxis axis={axis} label="Phase / agent" span={span} /> : null}
        <div className="gantt-phases">
          {lanes.map((lane) => (
            <PhaseRow
              key={lane.phase}
              lane={lane}
              label={phaseLabel(lane, lanes)}
              open={isOpen(lane)}
              onToggle={toggle}
              rows={rows}
              restoreIndex={restore ? lane.runs.findIndex((run) => run.session_id === restore) : -1}
            />
          ))}
        </div>
      </div>
      {canHover && card ? (
        <QuickLook
          id={cardId}
          anchor={anchorName}
          color={card.status === RunStatus.Failed ? 'var(--error)' : WORKFLOW_COLOR}
          node={card}
          parent={workflow}
          preview={previews.get(card.session_id)}
          status={previewStatus}
          span={span}
          placement={placement}
          onInterest={onInterest}
        />
      ) : null}
    </section>
  )
}

/**
 * The view-only chart of one Workflow run in the transcript's run card (`reader/parts.tsx` `WorkflowCard`): the rows of {@link WorkflowGantt} with `preview` set.
 * - The same summary line, legend, axis, phase rows and agent rows. Nothing is a link or a button: the card's link opens the full view.
 * - Phases open by {@link previewOpen} (at most {@link PREVIEW_ROWS} agent rows). A closed phase shows its density strip.
 * - Not sticky, no memory, no hover cards, no preview loads.
 */
export function WorkflowGanttPreview({ workflow, runs }: { workflow: TreeNode; runs: readonly WorkflowRun[] }) {
  const { span, axis, peak } = useTraceScale(runs)
  const lanes = useMemo(() => phaseLanes(runs, span), [runs, span])
  const open = useMemo(() => previewOpen(lanes), [lanes])
  const rows = useMemo<RowContext>(
    () => ({
      span,
      routeId: '',
      defaultNode: '',
      cardId: null,
      onOpen: () => undefined,
      workflow,
      previewSession: '',
      preview: true,
    }),
    [span, workflow],
  )
  return (
    <section className="gantt-host gantt-preview" aria-label="Agents by phase over time">
      <div className="trace gantt" style={{ ...traceStyle(axis), '--span-color': WORKFLOW_COLOR } as CSSProperties}>
        <header className="gantt-head">
          <TraceSummary peak={peak} span={span} noun="workflow agents" />
          <GanttLegend runs={runs} lanes={lanes} note={PREVIEW_DENSITY_NOTE} />
        </header>
        {axis ? <TraceAxis axis={axis} label="Phase / agent" span={span} /> : null}
        <div className="gantt-phases">
          {lanes.map((lane) => (
            <PhaseRow
              key={lane.phase}
              lane={lane}
              label={phaseLabel(lane, lanes)}
              open={open.has(lane.phase)}
              onToggle={ignoreToggle}
              rows={rows}
              restoreIndex={-1}
            />
          ))}
        </div>
      </div>
    </section>
  )
}

/** The preview's phase rows have no toggle. */
const ignoreToggle = (): void => undefined
