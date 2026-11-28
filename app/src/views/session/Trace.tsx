import { type CSSProperties, useMemo } from 'react'
import { formatCompact, formatNumber, formatSeconds, LOCALE, parseTime } from '../../data/format'
import { HoverPlacement } from '../../shell/hovercard/HoverCard'
import {
  type Axis,
  axisTicks,
  BadgeTone,
  type BarPosition,
  peakConcurrency,
  type Span,
  TickAlign,
  type TraceTotals,
  type TreeNode,
  treeSpan,
} from './tree-model'

/** A tick past this percent of the axis gives way to the end label, so two labels never overlap. */
const END_LABEL_FROM = 82

/** The span start under the 0 tick: "Nov 16, 1:23 AM", in local time. */
const clock = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Keep enough precision to distinguish short runs and long spans. */
export function formatTraceDuration(seconds: number): string {
  if (seconds > 0 && seconds < 1) return `${Math.round(seconds * 1000)} ms`
  const total = Math.max(0, Math.round(seconds))
  if (total < 60 * 60 && total % 60 > 0) {
    const minutes = Math.floor(total / 60)
    return `${minutes ? `${minutes} min ` : ''}${total % 60} sec`
  }
  if (total >= 3 * 86_400) {
    const days = Math.floor(total / 86_400)
    const hours = Math.floor((total % 86_400) / 3600)
    return `${days} days${hours ? `, ${hours} hr` : ''}`
  }
  return formatSeconds(total)
}

/** "Started at +2 hr, 14 min": where a node starts on the trace axis. Empty when a time is missing. Used by the row `title` and the quick-look card. */
export function startOffsetText(firstTs: string, span: Span | null): string {
  const first = parseTime(firstTs)
  if (!span || !Number.isFinite(first)) return ''
  const offset = (first - span.start) / 1000
  return offset > 0 ? `Started at +${formatTraceDuration(offset)}` : 'Started at the start'
}

/** The `title` of a trace row: the full name, then the start offset. The name column cuts long names to one line. */
export const rowTitle = (name: string, firstTs: string, span: Span | null): string =>
  [name, startOffsetText(firstTs, span)].filter(Boolean).join('\n')

/** The card placement for a row with bar `bar`: the end of the bar track with more free room beside the bar, so the card hides as little of its own bar as it can. */
export const trackPlacement = (bar: BarPosition | null): HoverPlacement =>
  bar && bar.left > 100 - bar.left - bar.width ? HoverPlacement.TrackStart : HoverPlacement.TrackEnd

/** The time scale of one trace view. */
export interface TraceScale {
  /** The span of all the nodes: the axis runs from its start. Null when no node has a valid time. */
  span: Span | null
  axis: Axis | null
  /** {@link peakConcurrency} of the nodes: the most that ran at once. A node without a parent does not count. */
  peak: number
}

/** The {@link TraceScale} of `nodes`, computed again only when the array changes. */
export function useTraceScale(nodes: readonly TreeNode[]): TraceScale {
  return useMemo(() => {
    const span = treeSpan(nodes)
    return { span, axis: span ? axisTicks(span.end - span.start) : null, peak: peakConcurrency(nodes) }
  }, [nodes])
}

/**
 * The inline style of a `.trace` grid: the distance between its grid lines, so each row repeats the axis ticks.
 * - The session tree drawer and the workflow Gantt share this module's parts (spec unified-explorer U12, U16): the scale, the summary line, the sticky axis and the bar cell.
 *
 * <agent>
 * - `session.css` lays out both hosts under one `@container trace` query: the drawer's `<dialog>` and the Gantt's section are the `trace` containers.
 * - Rows are subgrids of `.trace`, so each name lines up with its bar. Add a new host's list and row elements to the subgrid selector in `session.css`, never a second copy of the row rules.
 * </agent>
 */
export const traceStyle = (axis: Axis | null): CSSProperties | undefined =>
  axis ? ({ '--tick-step': `${axis.step}%` } as CSSProperties) : undefined

/**
 * The header line on parallel work: the peak number of nodes that ran at once, and the wall time.
 * - `noun` is the plural of what ran: "subagents" in the drawer, "agents" in a workflow.
 */
export function TraceSummary({ peak, span, noun }: { peak: number; span: Span | null; noun: string }) {
  if (!span) return null
  const elapsed = formatTraceDuration((span.end - span.start) / 1000)
  return (
    <p className="trace-summary">
      {peak > 1 ? (
        <span>
          Up to <strong>{formatNumber(peak)}</strong> {noun} ran at once.
        </span>
      ) : peak === 1 ? (
        <span>The {noun} ran one at a time.</span>
      ) : null}
      <span>
        Total time <strong>{elapsed}</strong>.
      </span>
    </p>
  )
}

/**
 * The stat strip of the session tree drawer: the wall time, the most subagents at once, and the totals of the tree, each as a label over a large number.
 * - A reader sees the size of the work before the first row. The errors cell is red only above 0.
 * - `peak` 0 (no subagent) shows an em dash, with "None" for assistive technology.
 */
export function TraceStats({ span, peak, totals }: { span: Span | null; peak: number; totals: TraceTotals }) {
  const wall = span ? formatSeconds((span.end - span.start) / 1000) : null
  return (
    <dl className="trace-stats">
      <div>
        <dt>Wall time</dt>
        <dd>{wall ?? <EmptyStat />}</dd>
      </div>
      <div>
        <dt>Most at once</dt>
        <dd>{peak > 0 ? formatNumber(peak) : <EmptyStat />}</dd>
      </div>
      <div>
        <dt>Sessions</dt>
        <dd>{formatNumber(totals.nodes)}</dd>
      </div>
      <div>
        <dt>Tool calls</dt>
        <dd>{formatCompact(totals.toolCalls)}</dd>
      </div>
      <div>
        <dt>Fresh tokens</dt>
        <dd>{formatCompact(totals.freshTokens)}</dd>
      </div>
      <div data-alert={totals.errors > 0 || undefined}>
        <dt>Errors</dt>
        <dd>{formatNumber(totals.errors)}</dd>
      </div>
    </dl>
  )
}

/** A stat with no value: an em dash for the eye, "None" for assistive technology. */
function EmptyStat() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="visually-hidden">None</span>
    </>
  )
}

/** The legend entry for red: the row badge that counts tool errors, or a run's failed agents (finding F20). */
export function TraceErrorKey() {
  return (
    <li className="trace-legend-error">
      <span className="badge" data-tone={BadgeTone.Error} aria-hidden="true">
        3
      </span>
      Red: tool errors or failed agents
    </li>
  )
}

/**
 * The sticky time axis over the timeline column: offsets from the span start, the span end, and the start as a clock time under the 0 tick. Decoration: each row's link names its own times.
 * - `label` names the first column ("Name"). The second column label is "Duration", over the durations at the end of the names.
 */
export function TraceAxis({ axis, label, span }: { axis: Axis; label: string; span: Span | null }) {
  const total = span ? (span.end - span.start) / 1000 : 0
  return (
    <div className="trace-axis" aria-hidden="true">
      <span className="trace-axis-name">
        <span>{label}</span>
        <span>Duration</span>
      </span>
      <span className="trace-axis-scale">
        {axis.ticks
          .filter((tick) => tick.seconds === 0 || total <= 0 || tick.at < END_LABEL_FROM)
          .map((tick) => (
            <span
              key={tick.seconds}
              className="trace-tick"
              data-align={tick.align}
              style={{ '--at': `${tick.at}%` } as CSSProperties}
            >
              {tick.seconds === 0 ? '0' : formatTraceDuration(tick.seconds)}
            </span>
          ))}
        {total > 0 ? (
          <span
            className="trace-tick trace-tick-end"
            data-align={TickAlign.End}
            style={{ '--at': '100%' } as CSSProperties}
          >
            {formatTraceDuration(total)}
          </span>
        ) : null}
        {span ? <span className="trace-axis-start">{clock.format(span.start)}</span> : null}
      </span>
    </div>
  )
}

/**
 * The timeline cell of a trace row: the node's bar on the grid lines. Decoration: the row's link names the same facts.
 * - The row's error badge is its only error mark (finding F20): the bar has none.
 * - Null without a bar (a time is missing), unless `showEmptyTrack` keeps an empty track for the row, so the rows of a Gantt keep one height.
 * - `segments` draws a node that ran in several pieces (a resumed Workflow run) as one bar per piece.
 * <agent>The session tree draws its own rows (`SessionTree.tsx`, `tree-timeline.css`). The bar labels that the merge carried (Fable's end label, Astra's placed label) had no caller left and were removed in WS2.</agent>
 */
export function TraceBar({
  bar,
  segments,
  showEmptyTrack = false,
}: {
  bar: BarPosition | null
  segments?: readonly BarPosition[]
  showEmptyTrack?: boolean
}) {
  const bars = segments ?? (bar ? [bar] : [])
  if (bars.length === 0 && !showEmptyTrack) return null
  return (
    <span className="tree-row-time" aria-hidden="true" data-segmented={segments !== undefined || undefined}>
      {bars.map((segment, index) => (
        <span
          key={index}
          className="tree-row-bar"
          data-instant={segment.width === 0 || undefined}
          style={{ '--left': `${segment.left}%`, '--width': `${segment.width}%` } as CSSProperties}
        />
      ))}
    </span>
  )
}
