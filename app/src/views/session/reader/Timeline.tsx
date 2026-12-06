import { Link } from '@tanstack/react-router'
import { flushSync } from 'react-dom'
import { BotIcon, ChevronDownIcon, ChevronUpIcon, InfoIcon, RotateCwIcon } from 'lucide-react'
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ParamValue } from '../../../data/catalog'
import { dataKeys, queryClient, runSavedQuery } from '../../../data/client'
import { formatNumber, parseTime } from '../../../data/format'
import { announce } from '../../../shell/announce'
import { HarnessMark, WorkflowMark } from '../../../shell/agents/AgentMarks'
import { hideHoverCards, holdHoverCards, hoverTrigger } from '../../../shell/hovercard/HoverCard'
import { scopedTransition } from '../../../shell/motion'
import { useMediaQuery } from '../../../shell/useMediaQuery'
import { countOf } from '../plural'
import { onPlainClick, TREE_LINK_ACTIVE } from '../SessionTree'
import {
  agentTypeColor,
  isWorkflow,
  nodeName,
  nodeSearch,
  rootOf,
  spawnMap,
  type TreeNode,
  typeKey,
  WORKFLOW_COLOR,
} from '../tree-model'
import {
  adjacentTurn,
  type AgentMark,
  agentColumn,
  type BinRow,
  binBars,
  binHint,
  binRowSchema,
  binsFor,
  collapseRuns,
  type EventMark,
  EventKind,
  eventMarks,
  nearestEvent,
  type EventRow,
  eventRowSchema,
  hitExtents,
  inRange,
  isRunEvent,
  loadedRange,
  railColors,
  RailLane,
  type RailRange,
  RailScope,
  railStops,
  slotEnd,
  slotStart,
  TimelineQuery,
  type TurnMark,
  turnMarks,
  type TurnRow,
  turnRowSchema,
  type TurnText,
} from './timeline-model'
import { AgentCard, AgentList, EventCard, eventTitle, LegendCard, type PageInfo, TurnCard } from './TimelineCards'
import { PAGE_SIZE, pageCount, parseRows, type TranscriptWindow } from './transcript-model'
import './timeline.css'

/** The rail needs room beside the transcript and a pointer that can hover (spec U13: from 900 px; T3 Code hides its rail without `pointer: fine`). */
const RAIL_MEDIA = '(width >= 900px) and (hover: hover) and (pointer: fine)'

/**
 * True where the rail renders ({@link RAIL_MEDIA}).
 * - Where it is false (a phone, a touch tablet, a window under 900 px), the reader bar shows the "Timeline" button, which opens the same model as a list in the sheet (`TimelineSheet.tsx`).
 */
export const useRailFits = (): boolean => useMediaQuery(RAIL_MEDIA)
/** The number badge of a big turn shows only when its segment is at least this tall. */
const BADGE_MIN_PX = 16
/** A turn shows its prompt cap only from this height: on shorter turns the caps would stack into one line, and the alternating shades separate them. */
const CAP_MIN_PX = 8
/** Delays of the activity hint, as the marks' `interest-delay` in `timeline.css`. */
const HINT_DELAY_MS = 350
const HINT_HIDE_MS = 150
/** Stable empty slices while the window's slices load, so the bar memo holds. */
const NO_BINS: BinRow[] = []

/** The ids of the rail's shared popovers. One rail per page: the reader is keyed by node. */
const CardId = {
  Turn: 'tl-turn-card',
  Event: 'tl-event-card',
  Agent: 'tl-agent-card',
  Bin: 'tl-bin-hint',
  Scope: 'tl-scope-hint',
  Legend: 'tl-legend',
  LegendButton: 'tl-legend-button',
} as const

/** The id of a merged icon's list ({@link AgentList}). */
const listId = (key: string) => `tl-list-${key}`

/**
 * Runs a rail query through the shared QueryClient.
 * <agent>The anatomy chart calls the same functions with the same params, so the rail and the chart share one fetch per query (`dataKeys.query`).</agent>
 */
function fetchTimeline(name: TimelineQuery, params: Readonly<Record<string, ParamValue>>, staleTime?: number) {
  return queryClient.query({
    queryKey: dataKeys.query(name, params, 0),
    queryFn: ({ signal }) => runSavedQuery(name, params, 0, signal),
    ...(staleTime === undefined ? {} : { staleTime }),
  })
}

/** The event marks of a node (`session_events.sql`). */
export async function loadEvents(node: string): Promise<EventRow[]> {
  return parseRows((await fetchTimeline(TimelineQuery.Events, { node })).rows, eventRowSchema)
}

/** The turns of a node without their texts (`session_turns.sql`, `texts=0`). */
export async function loadTurns(node: string): Promise<TurnRow[]> {
  return parseRows((await fetchTimeline(TimelineQuery.Turns, { node, texts: 0 })).rows, turnRowSchema)
}

/** The activity slices of a node of `parts` parts, or of the part range `range` (`session_activity.sql`, {@link binsFor} slices). */
export async function loadBins(node: string, parts: number, range?: RailRange): Promise<BinRow[]> {
  const params = range
    ? { node, bins: binsFor(range.to - range.from + 1), n_from: range.from, n_to: range.to }
    : { node, bins: binsFor(parts) }
  return parseRows((await fetchTimeline(TimelineQuery.Activity, params)).rows, binRowSchema)
}

/**
 * The prompt and reply of every turn of a node (`session_turns.sql`, `texts=1`), cached for the page's life.
 * - `texts=1` reads about 1 GiB on the largest node: load it on a user action (rail pointer entry, card interest, the timeline sheet's open), never on page load.
 */
export async function loadTurnTexts(node: string): Promise<ReadonlyMap<number, TurnText>> {
  const result = await fetchTimeline(TimelineQuery.Turns, { node, texts: 1 }, Infinity)
  return new Map(
    parseRows(result.rows, turnRowSchema).map((row) => [row.turn, { prompt: row.prompt, reply: row.reply }]),
  )
}

interface TimelineData {
  total: number
  turns: TurnRow[]
  events: EventRow[]
  bins: BinRow[]
}

async function loadTimeline(node: string, fallbackTotal: number): Promise<TimelineData> {
  const [events, turns, bins] = await Promise.all([loadEvents(node), loadTurns(node), loadBins(node, fallbackTotal)])
  return { total: turns[0]?.total || bins[0]?.total || events[0]?.total || fallbackTotal, turns, events, bins }
}

/** The scroll padding at the top: the top bar and the reader bar cover that part of the window. */
const coveredTop = () => Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockStart) || 0

export interface TimelineProps {
  /** The route's session id: a subagent or workflow icon links to `/session/<routeId>?node=<node>`, as the tree drawer rows do. */
  routeId: string
  /** The node the route opens without `?node=`. A link to it omits `node`. */
  defaultNode: string
  node: TreeNode
  nodes: readonly TreeNode[]
  /** The reader's loaded pages. New rows mean new items, so the rail observes them again. */
  loaded: TranscriptWindow
  transcriptRef: RefObject<HTMLElement | null>
  /** The main-list items, each with `data-n` (`Reader.tsx` `MAIN_ITEM`). */
  itemSelector: string
  /** The reader's part jump: loads the page when needed, scrolls, focuses and pulses the part. */
  goToN: (n: number) => unknown
  /** Called when a subagent or workflow link opens its node (see `AgentIconProps.onOpenNode`). */
  onOpenNode?: (() => void) | undefined
}

/**
 * The transcript timeline rail (spec unified-explorer U13, U14): an overview ruler of the node in part order, beside the transcript.
 * - Three lanes and a column: activity slices (left, quiet), turns (alternating blocks), events (red errors, amber commits), and, for a node that started subagents or Workflow runs, the subagent column (bot and workflow icons with stems, {@link agentColumn}). A compaction is one purple line across all of them, on top. The light band shows the parts on screen.
 * - Visual order, loudest first: events and subagents, then turns, then activity (U14: the events must stand out, because they were hard to tell apart when all lanes had the same weight).
 * - Scope: the whole node by default, with the loaded pages as a dashed band; the toggle maps only the loaded pages. A click outside the loaded pages opens that page through the reader's part jump.
 * - Renders from 900 px wide with a fine pointer that can hover, on every node, so it never seems to come and go (user report). A failed load shows a retry button in place of the plot.
 *
 * <agent>
 * - Scroll never re-renders this component: one IntersectionObserver over the transcript items writes the band's custom properties and the marks' `data-lit` directly.
 * - One shared `popover="hint"` card per kind ({@link CardId}), on the shared card shell's classes; the cards own their state, so a hover re-renders only its card.
 * - Cards and hints take no pointer events: nothing in them is clickable. A click on a mark jumps, except a single subagent or workflow icon: it is a real link to that node (`?node=`: the transcript, or the workflow view), so Cmd or Ctrl click opens a new tab. The rail never focuses a mark, because focus opens its card.
 * - Every Workflow call of a run maps to the run through {@link spawnMap}, and a resumed run is one icon at its first call ({@link collapseRuns}).
 * - Keyboard: the marks (buttons, and links for subagents and workflow runs) are in one `focusgroup` toolbar, in part order ({@link railStops}). No JS roving tabindex: Chrome 157 has `focusgroup`.
 * </agent>
 */
export const Timeline = memo(function Timeline(props: TimelineProps) {
  const fits = useRailFits()
  return fits ? <Rail {...props} /> : null
})

function Rail({
  routeId,
  defaultNode,
  node,
  nodes,
  loaded,
  transcriptRef,
  itemSelector,
  goToN,
  onOpenNode,
}: TimelineProps) {
  const nodeId = node.session_id
  const [data, setData] = useState<TimelineData | null>(null)
  const [failed, setFailed] = useState(false)
  /** Bumped by the retry button: loads the rail's data again. */
  const [attempt, setAttempt] = useState(0)
  const [scope, setScope] = useState<RailScope>(RailScope.Session)
  const [windowBins, setWindowBins] = useState<{ key: string; bins: BinRow[] } | null>(null)
  const [plotPx, setPlotPx] = useState(0)
  const railRef = useRef<HTMLElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const hintRef = useRef<HTMLDivElement>(null)
  const visible = useRef({ lo: 0, hi: 0 })
  const lastJump = useRef(0)
  const requestedScope = useRef<RailScope>(RailScope.Session)

  // Scope buttons stay live while the timeline redraws. The most recent choice wins.
  const changeScope = (next: RailScope) => {
    if (requestedScope.current === next) return
    requestedScope.current = next
    scopedTransition(plotRef.current, () => {
      if (requestedScope.current === next) flushSync(() => setScope(next))
    })
  }

  useEffect(() => {
    let live = true
    setFailed(false)
    loadTimeline(nodeId, node.parts).then(
      (result) => live && setData(result),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [nodeId, node.parts, attempt])

  useEffect(() => {
    const plot = plotRef.current
    if (!plot) return
    const observer = new ResizeObserver(([entry]) => setPlotPx(Math.round(entry?.contentRect.height ?? 0)))
    observer.observe(plot)
    return () => observer.disconnect()
  }, [data])

  const total = Math.max(1, data?.total ?? node.parts)
  const pages = pageCount(total)
  const hasWindow = loaded.first >= 0
  const windowFrom = hasWindow ? loadedRange(loaded.first, loaded.last, PAGE_SIZE, total).from : 1
  const windowTo = hasWindow ? loadedRange(loaded.first, loaded.last, PAGE_SIZE, total).to : total
  const narrow = scope === RailScope.Loaded && pages > 1 && hasWindow
  const from = narrow ? windowFrom : 1
  const to = narrow ? windowTo : total
  const range = useMemo<RailRange>(() => ({ from, to }), [from, to])
  const windowKey = `${windowFrom}-${windowTo}`

  /** The loaded-pages scope gets its own slices of the window, so a page of 200 parts is not 2 or 3 bars. */
  useEffect(() => {
    if (!narrow || windowBins?.key === windowKey) return
    let live = true
    loadBins(nodeId, node.parts, { from: windowFrom, to: windowTo }).then(
      (bins) => live && setWindowBins({ key: windowKey, bins }),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [narrow, nodeId, node.parts, windowFrom, windowTo, windowKey, windowBins?.key])

  const start = parseTime(node.first_ts)
  const subagents = useMemo(() => spawnMap(nodes), [nodes])
  /** The rail's events with one Workflow call per run: a resumed run is one icon. */
  const runEvents = useMemo(() => {
    if (!data) return []
    return collapseRuns(data.events, (call) => {
      const child = subagents.get(call)
      return child && isWorkflow(child) ? child.session_id : undefined
    })
  }, [data, subagents])
  const binsShown = narrow ? (windowBins?.key === windowKey ? windowBins.bins : NO_BINS) : (data?.bins ?? NO_BINS)
  const bars = useMemo(() => binBars(binsShown, range), [binsShown, range])
  const turns = useMemo(() => (data ? turnMarks(data.turns, range) : []), [data, range])
  const events = useMemo(() => (data && plotPx ? eventMarks(data.events, range, plotPx) : []), [data, range, plotPx])
  /** The column shows for every node that started a subagent or a Workflow run, in both scopes, so the rail keeps its width when the scope changes. */
  const hasAgents = useMemo(() => runEvents.some(isRunEvent), [runEvents])
  const agents = useMemo(
    () => (plotPx && hasAgents ? agentColumn(runEvents, range, plotPx) : null),
    [runEvents, range, plotPx, hasAgents],
  )
  const stops = useMemo(() => railStops(turns, events, agents?.marks), [turns, events, agents])
  const marksByKey = useMemo(() => new Map(events.map((mark) => [mark.key, mark])), [events])
  const agentsByKey = useMemo(() => new Map((agents?.marks ?? []).map((mark) => [mark.key, mark])), [agents])
  const rootId = useMemo(() => rootOf(nodes)?.session_id ?? nodeId, [nodes, nodeId])
  const pageInfo = useMemo<PageInfo>(
    () => ({ first: loaded.first, last: loaded.last, count: pages }),
    [loaded.first, loaded.last, pages],
  )
  const loadTexts = useCallback(() => loadTurnTexts(nodeId), [nodeId])
  /** The node whose turn texts the rail prefetched. A pointer entry prefetches once per node: `texts=1` reads about 1 GiB on the largest node. */
  const textsFor = useRef<string | null>(null)
  const prefetchTexts = () => {
    if (textsFor.current === nodeId) return
    textsFor.current = nodeId
    loadTexts().catch(() => {
      textsFor.current = null
    })
  }

  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hintBin = useRef<HTMLElement | null>(null)
  /** Closes the activity hint and frees its slice. */
  const hideHint = useCallback(() => {
    clearTimeout(hintTimer.current)
    hintRef.current?.hidePopover()
    hintBin.current?.removeAttribute('data-anchor')
    hintBin.current = null
  }, [])

  /**
   * Closes the rail's cards and hints, and keeps them closed until the pointer really moves ({@link holdHoverCards}).
   * - The marks appear or move under a resting pointer: when the data arrives, when the mapped range changes, and when a jump scrolls the page or loads another window.
   * - Without the hold, the mark under the pointer opens its card at once and covers the transcript (the tree drawer's user report). After a jump, the closed card also uncovers the part that the jump centered.
   */
  const quiet = useCallback(() => {
    const rail = railRef.current
    if (!rail) return
    hideHoverCards(rail)
    hideHint()
    /** Only the plot: the header buttons (scope, legend) must take a second click with no pointer move (U13 review). */
    holdHoverCards(plotRef.current ?? rail)
  }, [hideHint])

  const jump = useCallback(
    (n: number) => {
      lastJump.current = n
      quiet()
      void goToN(n)
    },
    [goToN, quiet],
  )

  useLayoutEffect(() => {
    if (data) quiet()
  }, [data, range, quiet])

  /**
   * Sets each turn and event mark's hit area from the real boxes of its lane ({@link hitExtents}, review B M4): a hit area grows to 24 px but stops halfway to the neighbor mark.
   * - Reads layout once per change of the marks or the plot size, never on scroll. Writes only `--hit-up` and `--hit-down`, which React does not own.
   */
  useLayoutEffect(() => {
    const plot = plotRef.current
    if (!plot) return
    for (const selector of ['.tl-turn', '.tl-ev']) {
      const marks = [...plot.querySelectorAll<HTMLElement>(selector)]
      const extents = hitExtents(
        marks.map((mark) => ({ top: mark.offsetTop, bottom: mark.offsetTop + mark.offsetHeight })),
      )
      marks.forEach((mark, index) => {
        mark.style.setProperty('--hit-up', `${extents[index]!.up}px`)
        mark.style.setProperty('--hit-down', `${extents[index]!.down}px`)
      })
    }
  }, [stops, plotPx, range])

  /**
   * The band and the lit marks follow the items on screen. Runs again after each load, because the items change.
   * Reads layout only through the observer; writes only custom properties and attributes, so React never renders on scroll.
   */
  useEffect(() => {
    const root = transcriptRef.current
    const rail = railRef.current
    if (!root || !rail || !stops.length) return
    const seen = new Set<number>()
    const marks = [...rail.querySelectorAll<HTMLElement>('[data-n0]')]
    let current: HTMLElement | null = null
    const update = () => {
      let lo = Number.POSITIVE_INFINITY
      let hi = 0
      for (const n of seen) {
        if (n < lo) lo = n
        if (n > hi) hi = n
      }
      const any = seen.size > 0
      visible.current = any ? { lo, hi } : { lo: 0, hi: 0 }
      rail.toggleAttribute('data-band', any)
      if (any) {
        rail.style.setProperty('--band-a', String(slotStart(lo, range)))
        rail.style.setProperty('--band-b', String(slotEnd(hi, range)))
      }
      let reading: HTMLElement | null = null
      /** The part being read: the last jump while it is on screen (a jump centers its target, so the top part belongs to the turn above), else the top part. */
      const at = lastJump.current && lastJump.current >= lo && lastJump.current <= hi ? lastJump.current : lo
      for (const mark of marks) {
        const n0 = Number(mark.dataset.n0)
        const n1 = Number(mark.dataset.n1)
        const lit = any && inRange(n0, n1, lo, hi)
        if (mark.hasAttribute('data-lit') !== lit) mark.toggleAttribute('data-lit', lit)
        if (any && !reading && mark.dataset.turn !== undefined && n0 <= at && at <= n1) reading = mark
      }
      if (reading !== current) {
        current?.removeAttribute('aria-current')
        reading?.setAttribute('aria-current', 'location')
        current = reading
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = Number((entry.target as HTMLElement).dataset.n)
          if (entry.isIntersecting) seen.add(n)
          else seen.delete(n)
        }
        update()
      },
      { rootMargin: `-${Math.round(coveredTop())}px 0px 0px 0px` },
    )
    for (const item of root.querySelectorAll(itemSelector)) observer.observe(item)
    return () => {
      observer.disconnect()
      /** The next run starts with no current mark, so two marks never carry `aria-current` (U13 review). */
      current?.removeAttribute('aria-current')
    }
  }, [loaded.rows, stops, range, transcriptRef, itemSelector])

  /** "Previous prompt" and "Next prompt": from the last rail jump while it is on screen, else from the top part on screen. Every turn counts, also in the loaded-pages scope. */
  const stepPrompt = (dir: 1 | -1) => {
    if (!data) return
    const { lo, hi } = visible.current
    const ref = lastJump.current && lastJump.current >= lo && lastJump.current <= hi ? lastJump.current : lo
    const index = adjacentTurn(data.turns, ref, dir)
    const target = index >= 0 ? data.turns[index] : undefined
    if (target) jump(target.n)
    else announce(dir > 0 ? 'No later prompt in this transcript' : 'No earlier prompt in this transcript')
  }

  /* ---------- Activity hint: one shared hint, moved by an explicit anchor ---------- */

  const showHint = (target: HTMLElement) => {
    const hint = hintRef.current
    const bar = bars[Number(target.dataset.bin)]
    if (!hint || !bar) return
    hintBin.current?.removeAttribute('data-anchor')
    target.setAttribute('data-anchor', '')
    hintBin.current = target
    hint.textContent = binHint(bar.bin)
    if (!hint.matches(':popover-open')) hint.showPopover()
  }
  const onBinOver = (event: PointerEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-bin]')
    if (!target || target === hintBin.current) return
    clearTimeout(hintTimer.current)
    if (hintRef.current?.matches(':popover-open')) showHint(target)
    else hintTimer.current = setTimeout(() => showHint(target), HINT_DELAY_MS)
  }
  const onBinLeave = () => {
    clearTimeout(hintTimer.current)
    hintTimer.current = setTimeout(hideHint, HINT_HIDE_MS)
  }
  useEffect(() => () => clearTimeout(hintTimer.current), [])

  if (failed) {
    return (
      <nav className="timeline" style={RAIL_STYLE} aria-label="Session timeline" data-failed="">
        <div className="tl-head">
          <button
            type="button"
            className="tl-icon"
            aria-label="The timeline did not load. Load it again"
            title="The timeline did not load. Click to load it again"
            onClick={() => setAttempt((count) => count + 1)}
          >
            <RotateCwIcon aria-hidden />
          </button>
        </div>
        <div className="tl-track" />
      </nav>
    )
  }

  const ready = Boolean(data)
  const windowText = `parts ${formatNumber(windowFrom)} to ${formatNumber(windowTo)}`
  return (
    <nav
      ref={railRef}
      id={TIMELINE_ID}
      tabIndex={-1}
      className="timeline"
      style={RAIL_STYLE}
      aria-label="Session timeline"
      aria-busy={!ready}
      data-scope={scope}
      data-agents={hasAgents || undefined}
      onPointerEnter={ready ? prefetchTexts : undefined}
    >
      <div className="tl-head">
        {pages > 1 ? (
          <div className="tl-scope" role="group" aria-label="The rail maps">
            <button
              type="button"
              aria-pressed={!narrow}
              disabled={!ready}
              onClick={() => changeScope(RailScope.Session)}
              {...hoverTrigger(CardId.Scope)}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={narrow}
              disabled={!ready || !hasWindow}
              onClick={() => changeScope(RailScope.Loaded)}
              {...hoverTrigger(CardId.Scope)}
            >
              Pages
            </button>
          </div>
        ) : null}
        <button
          type="button"
          id={CardId.LegendButton}
          className="tl-icon"
          aria-label="How to read the timeline"
          aria-expanded="false"
          popoverTarget={CardId.Legend}
          {...({ interestfor: CardId.Legend, 'data-hovercard-trigger': '' } as Record<string, string>)}
        >
          <InfoIcon aria-hidden />
        </button>
        <button
          type="button"
          className="tl-icon"
          aria-label="Previous prompt"
          disabled={!ready}
          onClick={() => stepPrompt(-1)}
        >
          <ChevronUpIcon aria-hidden />
        </button>
      </div>
      <div className="tl-track">
        <div ref={plotRef} className="tl-plot">
          <div className="tl-rules" aria-hidden="true" />
          {!narrow && pages > 1 && hasWindow ? (
            <div
              className="tl-window"
              aria-hidden="true"
              style={{ '--w-a': slotStart(windowFrom, range), '--w-b': slotEnd(windowTo, range) } as CSSProperties}
            />
          ) : null}
          <div className="tl-band" aria-hidden="true" />
          <div
            className="tl-bins"
            aria-hidden="true"
            onPointerOver={onBinOver}
            onPointerLeave={onBinLeave}
            onClick={(event) => {
              const target = (event.target as HTMLElement).closest<HTMLElement>('[data-bin]')
              const bar = target ? bars[Number(target.dataset.bin)] : undefined
              if (bar) jump(bar.bin.first_n)
            }}
          >
            {bars.map((bar, index) =>
              bar.kind ? (
                <span
                  key={`${bar.bin.first_n}`}
                  className="tl-bin"
                  data-bin={index}
                  data-kind={bar.kind}
                  style={{ '--a': bar.start, '--s': bar.size, '--len': bar.length } as CSSProperties}
                />
              ) : null,
            )}
          </div>
          {hasAgents ? (
            <div className="tl-agents" aria-hidden="true" style={{ '--cols': agents?.columns ?? 1 } as CSSProperties}>
              {agents?.stems.map((stem) => (
                <span
                  key={stem.key}
                  className="tl-stem"
                  data-n0={stem.event.n}
                  data-n1={Math.max(stem.event.n, stem.event.end_n)}
                  style={
                    {
                      '--a': stem.start,
                      '--e': stem.end,
                      '--col': stem.column,
                      '--c': runColor(stem.event, subagents),
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          ) : null}
          <div
            className="tl-marks"
            role="toolbar"
            aria-orientation="vertical"
            aria-label={`${countOf(turns.length, 'turn', 'turns')}, ${countOf(events.length, 'event', 'events')}${agents ? ` and ${countOf(agents.stems.length, 'subagent or workflow run', 'subagent and workflow runs')}` : ''}. Up and Down move, Enter jumps or opens.`}
            {...({ focusgroup: 'toolbar block' } as Record<string, string>)}
          >
            {stops.map((stop) =>
              stop.lane === RailLane.Turn ? (
                <TurnButton key={`t${stop.mark.index}`} mark={stop.mark} plotPx={plotPx} onJump={jump} />
              ) : stop.lane === RailLane.Event ? (
                <EventButton key={stop.mark.key} mark={stop.mark} onJump={jump} />
              ) : (
                <AgentIcon
                  key={stop.mark.key}
                  mark={stop.mark}
                  subagents={subagents}
                  routeId={routeId}
                  defaultNode={defaultNode}
                  onJump={jump}
                  onOpenNode={onOpenNode}
                />
              ),
            )}
          </div>
        </div>
      </div>
      <div className="tl-foot">
        <button
          type="button"
          className="tl-icon"
          aria-label="Next prompt"
          disabled={!ready}
          onClick={() => stepPrompt(1)}
        >
          <ChevronDownIcon aria-hidden />
        </button>
      </div>
      <div ref={hintRef} id={CardId.Bin} popover="hint" role="tooltip" className="tl-hint tl-hint-bin" />
      {pages > 1 ? (
        <div id={CardId.Scope} popover="hint" role="tooltip" className="tl-hint">
          {narrow
            ? `The rail maps the loaded pages, ${windowText}. "All" maps the whole session.`
            : `The rail maps the whole session, ${formatNumber(pages)} pages. "Pages" maps only the loaded pages, ${windowText}.`}
        </div>
      ) : null}
      <LegendCard id={CardId.Legend} triggerId={CardId.LegendButton} />
      {data ? (
        <>
          <TurnCard
            id={CardId.Turn}
            turns={data.turns}
            start={start}
            subagents={subagents}
            pages={pageInfo}
            loadTexts={loadTexts}
          />
          <EventCard id={CardId.Event} marks={marksByKey} total={total} start={start} pages={pageInfo} />
          {hasAgents ? (
            <AgentCard
              id={CardId.Agent}
              marks={agentsByKey}
              node={node}
              rootId={rootId}
              start={start}
              subagents={subagents}
              pages={pageInfo}
            />
          ) : null}
          {agents?.marks
            .filter((mark) => mark.events.length > 1)
            .map((mark) => (
              <AgentList
                key={mark.key}
                id={listId(mark.key)}
                mark={mark}
                node={node}
                routeId={routeId}
                defaultNode={defaultNode}
                start={start}
                subagents={subagents}
                onJump={jump}
              />
            ))}
        </>
      ) : null}
    </nav>
  )
}

/** The agent type of a subagent run: from its tree node, else from the Agent call's label ("type: description"). */
function spawnType(event: EventRow, subagents: ReadonlyMap<string, TreeNode>): string {
  const child = subagents.get(event.tool_call_id)
  return child ? typeKey(child) : event.label.split(':')[0] || 'Subagent'
}

/** The color of a run's icon and stem: the workflow blue for a Workflow call, else the subagent's agent type color. */
function runColor(event: EventRow, subagents: ReadonlyMap<string, TreeNode>): string {
  return event.kind === EventKind.Workflow ? WORKFLOW_COLOR : agentTypeColor(spawnType(event, subagents))
}

/**
 * The color of a merged icon: the most common agent type of its subagents (a tie goes to the type that started first), or the workflow blue when it holds only Workflow runs.
 * - A merged icon with subagents keeps the filled bot badge, so its color is a subagent color. Its card lists the workflows too.
 */
function dominantColor(events: readonly EventRow[], subagents: ReadonlyMap<string, TreeNode>): string {
  const counts = new Map<string, number>()
  for (const event of events) {
    if (event.kind !== EventKind.Spawn) continue
    const type = spawnType(event, subagents)
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  let best = ''
  for (const [type, count] of counts) if (!best || count > (counts.get(best) ?? 0)) best = type
  return best ? agentTypeColor(best) : WORKFLOW_COLOR
}

/** The rail's element id: the reader bar's "Skip to timeline" link moves focus to it (reader audit R12). */
export const TIMELINE_ID = 'session-timeline'

/** The rail's colors, from the one source in `timeline-model.ts`. */
const RAIL_STYLE = railColors() as CSSProperties

const TurnButton = memo(function TurnButton({
  mark,
  plotPx,
  onJump,
}: {
  mark: TurnMark
  plotPx: number
  onJump: (n: number) => void
}) {
  const { row } = mark
  const label = `Turn ${formatNumber(row.turn)}: ${countOf(row.tool_calls, 'tool call', 'tool calls')}${row.errors ? `, ${countOf(row.errors, 'error', 'errors')}` : ''}, parts ${formatNumber(row.first_n)} to ${formatNumber(row.last_n)}`
  return (
    <button
      type="button"
      className="tl-turn"
      data-turn={mark.index}
      data-alt={mark.index % 2 === 1 || undefined}
      data-cap={mark.size * plotPx >= CAP_MIN_PX || undefined}
      data-n0={row.first_n}
      data-n1={row.last_n}
      aria-label={label}
      style={{ '--a': mark.start, '--s': mark.size, '--w': mark.weight } as CSSProperties}
      onClick={() => onJump(row.n)}
      {...hoverTrigger(CardId.Turn, false)}
    >
      {mark.badge && mark.size * plotPx >= BADGE_MIN_PX ? (
        <span className="tl-badge" aria-hidden="true">
          {row.turn}
        </span>
      ) : null}
    </button>
  )
})

/** "part 12" or "parts 12 to 40", for the marks' accessible names. */
const partsText = (n: number, last: number) =>
  n === last ? `part ${formatNumber(n)}` : `parts ${formatNumber(n)} to ${formatNumber(last)}`

const EventButton = memo(function EventButton({ mark, onJump }: { mark: EventMark; onJump: (n: number) => void }) {
  return (
    <button
      type="button"
      className="tl-ev"
      data-kind={mark.kind}
      data-mark={mark.key}
      data-n0={mark.n}
      data-n1={mark.last}
      data-cluster={mark.events.length > 1 || undefined}
      aria-label={`${eventTitle(mark)}, ${partsText(mark.n, mark.last)}`}
      style={{ '--a': mark.start, '--e': mark.end } as CSSProperties}
      onClick={(click) =>
        onJump(
          mark.events.length > 1 && click.detail > 0
            ? nearestEvent(mark.events, click.nativeEvent.offsetY / Math.max(1, click.currentTarget.clientHeight)).n
            : mark.n,
        )
      }
      {...hoverTrigger(CardId.Event, false)}
    />
  )
})

interface AgentIconProps {
  mark: AgentMark
  /** Tree nodes by spawning call id ({@link spawnMap}): a single subagent or Workflow run with a node becomes a link to it. */
  subagents: ReadonlyMap<string, TreeNode>
  /** The session page's id and default node, for the link (`nodeSearch`). */
  routeId: string
  defaultNode: string
  onJump: (n: number) => void
  /** Called on a plain click of a link ({@link onPlainClick}): the page then focuses the tree button, because the reader remounts and the link goes away. */
  onOpenNode?: (() => void) | undefined
}

/**
 * An icon of the subagent column: a filled bot badge in the agent type color for subagents, an outlined workflow badge in the workflow blue for a Workflow run (the tree drawer's run icon). A merged icon carries the count.
 * - One subagent or one Workflow run with a tree node: a real link to it (`?node=`: the transcript, or the workflow view), so Cmd or Ctrl click opens a new tab.
 * - A merged icon: a button that opens its list of runs ({@link AgentList}), each with a link to its call.
 * - A run that the tree does not hold: a button that jumps to its call, like the other marks.
 */
const AgentIcon = memo(function AgentIcon({
  mark,
  subagents,
  routeId,
  defaultNode,
  onJump,
  onOpenNode,
}: AgentIconProps) {
  const first = mark.events[0]!
  const count = mark.events.length
  const child = count === 1 ? subagents.get(first.tool_call_id) : undefined
  const onlyWorkflows = mark.events.every((event) => event.kind === EventKind.Workflow)
  const shared = {
    className: 'tl-agent',
    'data-agent': mark.key,
    'data-kind': onlyWorkflows ? EventKind.Workflow : undefined,
    'data-n0': mark.n,
    'data-n1': mark.last,
    style: {
      '--a': mark.start,
      '--c': count === 1 ? runColor(first, subagents) : dominantColor(mark.events, subagents),
    } as CSSProperties,
    ...hoverTrigger(CardId.Agent, false),
  }
  const icon = (
    <>
      {onlyWorkflows ? (
        <WorkflowMark />
      ) : child ? (
        <HarnessMark harness={child.harness} model={child.model} />
      ) : (
        <BotIcon aria-hidden="true" />
      )}
      {count > 1 ? (
        <span className="tl-agent-count" aria-hidden="true">
          {count}
        </span>
      ) : null}
    </>
  )
  if (child) {
    const label = isWorkflow(child)
      ? `Workflow run ${nodeName(child)}, ${countOf(child.agents, 'agent', 'agents')}, ${partsText(mark.n, mark.last)}. Opens the workflow view.`
      : `Subagent ${nodeName(child)}, ${typeKey(child)}, ${partsText(mark.n, mark.last)}. Opens its transcript.`
    return (
      <Link
        to="/session/$id"
        params={{ id: routeId }}
        search={nodeSearch(child.session_id, defaultNode)}
        activeOptions={TREE_LINK_ACTIVE}
        onClick={onPlainClick(onOpenNode)}
        aria-label={label}
        {...shared}
      >
        {icon}
      </Link>
    )
  }
  const workflows = mark.events.filter((event) => event.kind === EventKind.Workflow).length
  const label =
    count > 1
      ? [
          count - workflows ? countOf(count - workflows, 'subagent', 'subagents') : '',
          workflows ? countOf(workflows, 'workflow run', 'workflow runs') : '',
        ]
          .filter(Boolean)
          .join(' and ')
      : first.kind === EventKind.Workflow
        ? `Workflow run ${first.text || ''}`.trim()
        : `Subagent ${first.label || spawnType(first, subagents)}`
  if (count > 1)
    return (
      <button
        type="button"
        aria-label={`${label}, ${partsText(mark.n, mark.last)}. Opens a list.`}
        popoverTarget={listId(mark.key)}
        {...shared}
      >
        {icon}
      </button>
    )
  return (
    <button
      type="button"
      aria-label={`${label}, ${partsText(mark.n, mark.last)}`}
      onClick={() => onJump(mark.n)}
      {...shared}
    >
      {icon}
    </button>
  )
})
