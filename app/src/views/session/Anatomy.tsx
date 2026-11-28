import { requestTicks, valueTicks } from './anatomy-axis'
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { formatCompact, formatNumber } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { TOKEN_PARTS } from '../../data/token-parts'
import { Tip } from '../../shell/tip/Tip'
import {
  AnatomyKind,
  type AnatomyMark,
  anatomyRowSchema,
  type Bin,
  barCount,
  binOfN,
  binSchema,
  contextOf,
  describeBin,
  findContextDrops,
} from './anatomy-model'
import { fetchSessionQuery, SessionQuery } from './data'
import { loadEvents, loadTurns } from './reader/Timeline'
import { MarkKey } from './reader/TimelineCards'
import { EventKind, MARK_LOOK, MarkKind, railColors } from './reader/timeline-model'
import { PAGE_SIZE, parseRows } from './reader/transcript-model'
import { agentTypeColor } from './tree-model'

/** The marker kinds of the chart, in legend order: the same kinds, texts and colors as the timeline rail ({@link MARK_LOOK}). */
const MARK_ORDER: readonly MarkKind[] = [
  MarkKind.Turn,
  MarkKind.Compaction,
  MarkKind.Spawn,
  MarkKind.Workflow,
  MarkKind.Commit,
  MarkKind.Error,
]
/** The rail's `--tl-<kind>` colors on the legend, so its swatches ({@link MarkKey}) match the rail's. */
const LEGEND_COLORS = railColors() as CSSProperties

/** The marker band above the bars, in CSS px: events in the top row, turn starts in the bottom row. */
const MARK_BAND = 22
const EVENT_ROW = 7
const TURN_ROW_TOP = 14

/** About this many ticks on each axis (reader audit R20). */
const AXIS_TICKS = 4
/** A touch that moves farther than this, in CSS pixels, is a drag: it moves the readout and does not jump. */
const DRAG_PX = 8

/** One axis label: `at` is its place on the axis, 0 to 1. */
interface AxisLabel {
  at: number
  text: string
}

/**
 * The y axis in tokens and the x axis in request number (reader audit R20).
 * - The y labels sit on round steps from 0 up to the tallest bar, `max`.
 * - The x labels name the first request of a bar, from the bars' request counts, on about {@link AXIS_TICKS} round steps.
 */
function axes(bins: readonly Bin[], max: number): { y: AxisLabel[]; x: AxisLabel[] } {
  const y: AxisLabel[] =
    max > 0 ? valueTicks(max, AXIS_TICKS).map((value) => ({ at: value / max, text: formatCompact(value) })) : []
  const starts: number[] = []
  let total = 0
  for (const bin of bins) {
    starts.push(total + 1)
    total += bin.requests
  }
  const x: AxisLabel[] = []
  for (const request of requestTicks(total, AXIS_TICKS)) {
    const index = starts.findLastIndex((start) => start <= request)
    /** The axis title "Request number" holds the last 12% of the axis. */
    if (index >= 0 && index / bins.length < 0.88) x.push({ at: index / bins.length, text: formatNumber(request) })
  }
  return { y, x }
}

/** One marker above the bars. A subagent start carries its agent type color. */
interface KeyMark {
  kind: MarkKind
  n: number
  label: string
  color?: string
}

interface AnatomyData {
  bins: Bin[]
  marks: KeyMark[]
  /** Tool errors of the anatomy query (up to 2,000), for the error list. */
  errorRows: AnatomyMark[]
  /** The sum of the turns' errors (`session_turns.sql`), the rail's count. */
  errorCount: number
  contributors: { n: number; label: string; chars: number }[]
}

/** The key events of the rail's queries, plus the context drops that no summary prompt marks, in part order. */
function keyMarks(
  bins: readonly Bin[],
  turns: Awaited<ReturnType<typeof loadTurns>>,
  events: Awaited<ReturnType<typeof loadEvents>>,
): KeyMark[] {
  const marks: KeyMark[] = [
    ...turns.map((turn) => ({
      kind: MarkKind.Turn,
      n: turn.n,
      label: `turn ${formatNumber(turn.turn)}, ${formatNumber(turn.tool_calls)} tool calls`,
    })),
    ...events.map((event) => ({
      kind: event.kind,
      n: event.n,
      label: event.kind === EventKind.Workflow ? event.text || event.label : event.label || event.tool_name,
      ...(event.kind === EventKind.Spawn ? { color: agentTypeColor(event.label.split(':')[0] || 'Subagent') } : {}),
    })),
  ]
  const compactions = events
    .filter((event) => event.kind === EventKind.Compaction)
    .map((event) => ({ kind: AnatomyKind.Compaction, n: event.n, label: event.label }))
  for (const drop of findContextDrops(bins, compactions))
    marks.push({ kind: MarkKind.Compaction, n: drop.n, label: drop.label })
  return marks.sort((a, b) => a.n - b.n)
}

/** A canvas cannot read `var()`: the color behind a `var(--token)` value, else the value. */
function resolveColor(css: CSSStyleDeclaration, value: string): string {
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
  return name ? css.getPropertyValue(name).trim() : value
}

/**
 * The session anatomy (the old `mountTimeline`, `explorer/public/reader.js:835`), as a disclosure card (spec unified-explorer U9).
 * - Closed by default. `focusOnLoad` (`?view=anatomy`, which the outlier flags link to) opens it and moves focus to its summary once the data is in.
 * - The queries run on the first open only. The turns and events are the timeline rail's queries with the same params, so the two share one fetch.
 * - One bar per model request, or per group of neighbouring requests, with the four token parts stacked: the bar without output is the context size.
 * - Markers above the bars, as on the rail (spec U13): turn starts, compactions (also context drops), subagent starts in their agent type color, commits and tool errors. Below: the tool results with the most text.
 * - A click on a bar or a marker shows that part. The canvas is a slider: arrows, Page Up and Down, Home, End, then Enter.
 * - The shaded band is the loaded part of the transcript.
 * - A y axis in tokens and an x axis in request number frame the canvas ({@link axes}). The readout under it keeps a 2-line height, so the lists below never move (reader audit R19, R20).
 */
export function Anatomy({
  nodeId,
  place,
  loaded,
  goToN,
  focusOnLoad,
}: {
  nodeId: string
  /** Where the requests ran, as it reads after "in": "the main session" or "this transcript". */ place: string
  loaded: { first: number; last: number }
  goToN: (n: number) => void
  focusOnLoad: boolean
}) {
  const boxRef = useRef<HTMLDetailsElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const summaryRef = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(focusOnLoad)
  /** True from the first open on: the queries wait for it. */
  const [wanted, setWanted] = useState(focusOnLoad)
  const [data, setData] = useState<AnatomyData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cursor, setCursor] = useState(-1)
  const [hoverMark, setHoverMark] = useState<KeyMark | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    if (!focusOnLoad) return
    setOpen(true)
    setWanted(true)
  }, [focusOnLoad])

  useEffect(() => {
    if (!wanted) return
    let live = true
    const bins = barCount(boxRef.current?.clientWidth ?? 800)
    Promise.all([
      fetchSessionQuery(SessionQuery.Timeline, { node: nodeId, bins }),
      fetchSessionQuery(SessionQuery.Anatomy, { node: nodeId }),
      loadTurns(nodeId),
      loadEvents(nodeId),
    ])
      .then(([timeline, anatomy, turns, events]) => {
        if (!live) return
        const binRows = parseRows(timeline.rows, binSchema)
        const rows = parseRows(anatomy.rows, anatomyRowSchema)
        setData({
          bins: binRows,
          marks: keyMarks(binRows, turns, events),
          errorRows: rows.filter((row) => row.kind === AnatomyKind.Error),
          errorCount: turns.reduce((total, turn) => total + turn.errors, 0),
          contributors: rows.filter((row) => row.kind === AnatomyKind.Contributor).sort((a, b) => b.chars - a.chars),
        })
      })
      .catch((failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)))
    return () => {
      live = false
    }
  }, [nodeId, wanted])

  useEffect(() => {
    if (!data || !focusOnLoad) return
    summaryRef.current?.scrollIntoView({ block: 'start' })
    summaryRef.current?.focus({ preventScroll: true })
  }, [data, focusOnLoad])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver(() => setWidth(canvas.clientWidth))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [data])

  const bins = data?.bins ?? []
  const marks = data?.marks ?? []
  /** The tallest bar in tokens: the top of the y axis and of the bars. */
  const max = useMemo(() => Math.max(1, ...bins.map((bin) => contextOf(bin) + bin.output_tokens)), [bins])
  const axis = useMemo(() => axes(bins, max), [bins, max])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || bins.length === 0 || width === 0) return
    const ratio = devicePixelRatio || 1
    const height = canvas.clientHeight
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const g = canvas.getContext('2d')
    if (!g) return
    g.scale(ratio, ratio)
    const css = getComputedStyle(canvas)
    const barWidth = width / bins.length
    const lo = loaded.first * PAGE_SIZE + 1
    const hi = (loaded.last + 1) * PAGE_SIZE
    const plot = height - MARK_BAND - 2
    g.clearRect(0, 0, width, height)
    bins.forEach((bin, index) => {
      const x = index * barWidth
      if (loaded.first >= 0 && bin.last_n >= lo && bin.first_n <= hi) {
        g.fillStyle = css.getPropertyValue('--tl-window')
        g.fillRect(x, MARK_BAND, Math.ceil(barWidth), plot + 2)
      }
      let y = height
      for (const part of TOKEN_PARTS) {
        const partHeight = (bin[part.key] / max) * plot
        if (partHeight <= 0) continue
        g.fillStyle = css.getPropertyValue(part.color)
        g.fillRect(
          x + (barWidth > 3 ? 0.5 : 0),
          y - partHeight,
          Math.max(1, barWidth - (barWidth > 3 ? 1 : 0)),
          partHeight,
        )
        y -= partHeight
      }
      if (index === cursor) {
        g.strokeStyle = css.getPropertyValue('--fg')
        g.lineWidth = 1.5
        g.strokeRect(x + 0.5, MARK_BAND + 0.5, Math.max(2, barWidth - 1), plot)
      }
    })
    /** The rail's shapes: a tick per turn start, a solid line per compaction, a band per subagent start, an outlined band per Workflow call, a diamond per commit, a dot per error. */
    /** Compactions draw last, so their lines sit on top of every other mark, as in the rail. */
    const drawOrder = [...marks].sort(
      (a, b) => Number(a.kind === MarkKind.Compaction) - Number(b.kind === MarkKind.Compaction),
    )
    for (const mark of drawOrder) {
      const center = binOfN(bins, mark.n) * barWidth + barWidth / 2
      const color = resolveColor(css, mark.color ?? `var(${MARK_LOOK[mark.kind].color})`)
      g.fillStyle = color
      g.strokeStyle = color
      g.beginPath()
      if (mark.kind === MarkKind.Turn) g.rect(center - 1, TURN_ROW_TOP, 2, MARK_BAND - TURN_ROW_TOP - 1)
      else if (mark.kind === MarkKind.Compaction) {
        g.lineWidth = 2
        g.moveTo(center, 1)
        g.lineTo(center, height)
        g.stroke()
        continue
      } else if (mark.kind === MarkKind.Spawn) g.rect(center - 2, 1, 4, EVENT_ROW * 2 - 2)
      else if (mark.kind === MarkKind.Workflow) {
        g.lineWidth = 1.5
        g.strokeRect(center - 2.5, 1.5, 5, EVENT_ROW * 2 - 3)
        continue
      } else if (mark.kind === MarkKind.Commit) {
        g.moveTo(center, EVENT_ROW - 4)
        g.lineTo(center + 4, EVENT_ROW)
        g.lineTo(center, EVENT_ROW + 4)
        g.lineTo(center - 4, EVENT_ROW)
      } else g.arc(center, EVENT_ROW, 2.5, 0, Math.PI * 2)
      g.fill()
    }
  }, [bins, marks, width, cursor, max, loaded.first, loaded.last])

  const binAt = (x: number) =>
    Math.max(0, Math.min(bins.length - 1, Math.floor((x / (canvasRef.current?.clientWidth || 1)) * bins.length)))
  /** The marker under the pointer: events in the top row, turn starts in the bottom row. */
  const markAt = (x: number, y: number): KeyMark | null => {
    if (y > MARK_BAND + 2 || bins.length === 0) return null
    const barWidth = (canvasRef.current?.clientWidth || 1) / bins.length
    const turnRow = y >= TURN_ROW_TOP
    return (
      marks.find(
        (mark) =>
          (mark.kind === MarkKind.Turn) === turnRow &&
          Math.abs(binOfN(bins, mark.n) * barWidth + barWidth / 2 - x) <= Math.max(5, barWidth / 2),
      ) ?? null
    )
  }
  /**
   * A touch or pen contact on the canvas (mobile/MOBILE.md "Session page" item 5): the contact moves the readout as hover does, and a drag (more than {@link DRAG_PX}) is not a tap, so its click does not jump.
   * - `touch-action: pan-y` (`reader-phone.css`) keeps the vertical page scroll; a sideways drag reaches the canvas.
   */
  const touch = useRef<{ x: number; dragged: boolean } | null>(null)
  const onDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'mouse') return
    touch.current = { x: event.clientX, dragged: false }
    onMove(event)
  }
  const onMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (touch.current && Math.abs(event.clientX - touch.current.x) > DRAG_PX) touch.current.dragged = true
    const mark = markAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY)
    setHoverMark(mark)
    if (!mark) setCursor(binAt(event.nativeEvent.offsetX))
  }
  const onClick = (event: PointerEvent<HTMLCanvasElement>) => {
    const dragged = touch.current?.dragged
    touch.current = null
    if (dragged) return
    const mark = markAt(event.nativeEvent.offsetX, event.nativeEvent.offsetY)
    if (mark) return goToN(mark.n)
    const index = binAt(event.nativeEvent.offsetX)
    setCursor(index)
    const bin = bins[index]
    if (bin) goToN(bin.first_n)
  }
  const onKey = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: 10,
      PageDown: -10,
    }
    const clamp = (index: number) => Math.max(0, Math.min(bins.length - 1, index))
    if (event.key in moves) setCursor(clamp((cursor < 0 ? 0 : cursor) + (moves[event.key] ?? 0)))
    else if (event.key === 'Home') setCursor(0)
    else if (event.key === 'End') setCursor(bins.length - 1)
    else if (event.key === 'Enter' || event.key === ' ') {
      const bin = bins[cursor]
      if (bin) goToN(bin.first_n)
    } else return
    event.preventDefault()
    setHoverMark(null)
  }

  const summary = useMemo(() => {
    if (!data || data.bins.length === 0) return null
    const requests = data.bins.reduce((total, bin) => total + bin.requests, 0)
    const count = (kind: MarkKind) => data.marks.filter((mark) => mark.kind === kind).length
    const largest = Math.max(...data.bins.map((bin) => bin.max_context_tokens))
    return `${formatNumber(requests)} requests in ${formatNumber(data.bins.length)} bars. The largest context was ${formatCompact(largest)} tokens. ${formatNumber(count(MarkKind.Turn))} turns, ${formatNumber(count(MarkKind.Compaction))} compactions, ${formatNumber(count(MarkKind.Spawn))} subagents, ${formatNumber(count(MarkKind.Workflow))} workflow runs, ${formatNumber(count(MarkKind.Commit))} commits and pull requests, ${formatNumber(data.errorCount)} tool errors. The shaded band is the loaded part of the transcript.`
  }, [data])

  const readout = hoverMark
    ? `${hoverMark.kind === MarkKind.Turn ? 'Prompt' : MARK_LOOK[hoverMark.kind].text} at part ${formatNumber(hoverMark.n)}: ${hoverMark.label}`
    : cursor >= 0
      ? describeBin(bins[cursor])
      : (summary ?? (error ? error : data ? 'This session has no token data.' : 'Loading the token data.'))

  const listed = marks.filter(
    (mark) =>
      mark.kind === MarkKind.Compaction ||
      mark.kind === MarkKind.Spawn ||
      mark.kind === MarkKind.Workflow ||
      mark.kind === MarkKind.Commit,
  )
  const errors = data?.errorRows ?? []
  const jump = (n: number, text: string) => (
    <button type="button" className="link-button" onClick={() => goToN(n)}>
      {text}
    </button>
  )

  return (
    <details
      ref={boxRef}
      className="disclose anatomy-card"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open
        setOpen(next)
        if (next) setWanted(true)
      }}
    >
      <summary ref={summaryRef}>
        Tokens per request <span className="anatomy-hint">in {place}</span>
      </summary>
      <div className="anatomy">
        <p className="t-muted">
          Each bar is one request, or a group of neighbouring requests, with the four token types stacked. The bar
          without output is the context size. <Tip term={GlossaryTerm.AvgContextTokens} />
        </p>
        <ul className="tok-legend anatomy-legend" style={LEGEND_COLORS}>
          {TOKEN_PARTS.map((part) => (
            <li key={part.key}>
              <span
                className="tok-swatch"
                aria-hidden="true"
                style={{ '--c': `var(${part.color})` } as CSSProperties}
              />
              {part.text}
              <Tip term={part.key} />
            </li>
          ))}
          {MARK_ORDER.map((kind) => (
            <li key={kind}>
              <MarkKey kind={kind} />
              {MARK_LOOK[kind].text}
              {kind === MarkKind.Compaction ? <Tip term={GlossaryTerm.Compaction} /> : null}
            </li>
          ))}
        </ul>
        {bins.length ? (
          <div className="anatomy-plot" style={{ '--mark-band': `${MARK_BAND + 2}px` } as CSSProperties}>
            <span className="anatomy-y-title" aria-hidden="true">
              Tokens
            </span>
            <div className="anatomy-y" aria-hidden="true">
              {axis.y.map((label) => (
                <span key={label.text} style={{ '--at': label.at } as CSSProperties}>
                  {label.text}
                </span>
              ))}
            </div>
            <canvas
              ref={canvasRef}
              className="anatomy-canvas"
              tabIndex={0}
              role="slider"
              aria-label="Tokens per request. Use the arrow keys to choose a request and Enter to go to it."
              aria-valuemin={1}
              aria-valuemax={Math.max(1, bins.length)}
              aria-valuenow={Math.max(1, cursor + 1)}
              aria-valuetext={cursor >= 0 ? describeBin(bins[cursor]) : (summary ?? '')}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerCancel={() => {
                touch.current = null
              }}
              onPointerLeave={(event) => {
                /** A touch contact leaves on lift: the readout keeps what the tap or drag chose. */
                if (event.pointerType !== 'mouse') return
                setHoverMark(null)
                /** The readout shows the summary again, unless the keyboard holds a bar (reader audit R19). */
                if (document.activeElement !== event.currentTarget) setCursor(-1)
              }}
              onClick={onClick}
              onKeyDown={onKey}
            />
            <div className="anatomy-x" aria-hidden="true">
              {axis.x.map((label) => (
                <span key={label.text} style={{ '--at': label.at } as CSSProperties}>
                  {label.text}
                </span>
              ))}
              <span className="anatomy-x-title">Request number</span>
            </div>
          </div>
        ) : null}
        <p className="anatomy-readout" aria-live="off">
          {readout}
        </p>
        <div className="anatomy-lists">
          {data?.contributors.length ? (
            <details className="disclose t-fold" open={focusOnLoad}>
              <summary>
                Largest contributors: the {formatNumber(data.contributors.length)} tool results with the most text,
                which grew the context most
              </summary>
              <ol className="anatomy-list">
                {data.contributors.map((item) => (
                  <li key={`${item.n}-${item.label}`}>
                    {jump(item.n, `${item.label}, ${formatNumber(item.chars)} characters`)}{' '}
                    <span className="t-muted">part {formatNumber(item.n)}</span>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {listed.length ? (
            <details className="disclose t-fold">
              <summary>Compactions, subagents, workflow runs and commits ({formatNumber(listed.length)})</summary>
              <ol className="anatomy-list">
                {listed.map((mark) => (
                  <li key={`${mark.kind}-${mark.n}-${mark.label}`}>
                    {jump(mark.n, `${MARK_LOOK[mark.kind].text.split(',')[0]}: ${mark.label}`)}{' '}
                    <span className="t-muted">part {formatNumber(mark.n)}</span>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {errors.length ? (
            <details className="disclose t-fold">
              <summary>Tool errors ({formatNumber(errors.length)})</summary>
              <ol className="anatomy-list">
                {errors.slice(0, 200).map((mark, index) => (
                  <li key={`${mark.n}-${index}`}>
                    {jump(mark.n, mark.label)} <span className="t-muted">part {formatNumber(mark.n)}</span>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </div>
      </div>
    </details>
  )
}
