/**
 * @packageDocumentation The time controls of the session tree drawer, after the Chrome DevTools Performance panel:
 * - {@link TreeOverview}: the whole tree in one strip, with a selection window (the brush) that the reader drags, resizes or draws.
 * - {@link TreeRuler}: the ticks of the visible range, with the time under the pointer.
 * - {@link RangeSummary}: what ran in the visible range.
 * - {@link TreeToolbar}: the row filter, the family mode, zoom and Fit, the legend and the keys.
 * <agent>The drawer (`SessionTree.tsx`) owns the state: the visible range, the filter, the selection. These components only draw it and report changes. The math is in `tree-time-window.ts`.</agent>
 */
import { KeyboardIcon, MaximizeIcon, MinusIcon, PlusIcon, SearchIcon } from 'lucide-react'
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
} from 'react'
import { formatCompact, formatNumber } from '../../data/format'
import { TreeFamilies, type TreeFilter, TreeShow, type TypeOption } from './tree-grid-model'
import type { Span, TreeNode } from './tree-model'
import {
  type ActivityBins,
  activityBuckets,
  compactDuration,
  elapsedLabel,
  MIN_WINDOW_MS,
  panWindow,
  placeWindow,
  type RangeAgents,
  type RangeTotals,
  type timeRuler,
  windowFromEdges,
  zoomWindow,
} from './tree-time-window'

/** The bins of the overview strip. */
export const OVERVIEW_BINS = 240

/** The pointer must move this many pixels before a press on the overview draws a new range. A shorter press centers the range. */
const DRAG_THRESHOLD_PX = 3

/** One wheel pixel zooms by this exponent: a trackpad pinch sends many small steps, a wheel notch about 100. */
export const WHEEL_ZOOM_RATE = 0.0015

/** The zoom factor of one step of a button, a key or the W and S keys. */
export const ZOOM_STEP = 0.8

/**
 * Elapsed time from the tree's start, as on the ruler: "0" at the start.
 * - `precise` false rounds to whole seconds: milliseconds are noise in a span of a minute or more.
 */
const elapsedFrom = (full: Span, time: number, precise = true): string => {
  const offset = time - full.start
  if (offset <= 0) return '0'
  return elapsedLabel(precise ? offset : Math.max(1000, Math.round(offset / 1000) * 1000))
}

/** A span of a minute or more shows whole seconds. */
const PRECISE_BELOW_MS = 60_000

/** The text of any span of the tree: "0 to 7m45s", "7m45s to 23m15s". */
export function spanText(full: Span, span: Span): string {
  const precise = span.end - span.start < PRECISE_BELOW_MS
  return `${elapsedFrom(full, span.start, precise)} to ${elapsedFrom(full, span.end, precise)}`
}

/** The text of the visible range: "Whole session", else as {@link spanText}. */
export function rangeText(full: Span, visible: Span): string {
  return visible.start - full.start < 1 && full.end - visible.end < 1 ? 'Whole session' : spanText(full, visible)
}

/** A drag in the overview. */
const OverviewDrag = {
  /** The brush moves. */
  Move: 'move',
  /** The start edge moves. */
  Start: 'start',
  /** The end edge moves. */
  End: 'end',
  /** A press outside the brush: a drag draws a new range, a click centers the range there. */
  Draw: 'draw',
} as const
type OverviewDrag = (typeof OverviewDrag)[keyof typeof OverviewDrag]

/**
 * The overview strip: the whole tree, its tool calls per bin, its error marks and a band of how many agents ran at once.
 * - Drag the brush to move the range. Drag an edge to resize it. Drag elsewhere to draw a new range. Click elsewhere to center the range there. Double-click to fit.
 * - The wheel zooms around the pointer. The brush and its edges are sliders: arrow keys move them, + and − zoom.
 * - `activity` is null while `session_tree_activity.sql` loads or after it fails: the bars then show the agents at once.
 */
export function TreeOverview({
  full,
  visible,
  onChange,
  nodes,
  activity,
}: {
  full: Span
  visible: Span
  onChange: (next: Span) => void
  nodes: readonly TreeNode[]
  activity: ActivityBins | null
}) {
  const plotRef = useRef<HTMLDivElement>(null)
  /** The latest range for the native wheel listener, which React does not rebind on each render. */
  const latest = useRef({ full, visible, onChange })
  latest.current = { full, visible, onChange }
  const drag = useRef<{
    mode: OverviewDrag
    pointer: number
    x: number
    moved: boolean
    grab: number
    start: Span
  } | null>(null)
  const total = full.end - full.start
  const agents = useMemo(() => activityBuckets(nodes, full, OVERVIEW_BINS), [nodes, full])
  const peakAgents = Math.max(1, ...agents)
  const bars = activity?.toolCalls ?? agents
  const peakBar = Math.max(1, ...bars)
  const left = total > 0 ? ((visible.start - full.start) / total) * 100 : 0
  const width = total > 0 ? ((visible.end - visible.start) / total) * 100 : 100
  const zoomed = width < 99.99

  const timeAt = (clientX: number): number => {
    const rect = plotRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return full.start
    return full.start + Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * total
  }

  useEffect(() => {
    const plot = plotRef.current
    if (!plot) return
    const onWheel = (event: WheelEvent) => {
      const { full: whole, visible: range, onChange: change } = latest.current
      event.preventDefault()
      const rect = plot.getBoundingClientRect()
      const anchor =
        whole.start + Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * (whole.end - whole.start)
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
      change(zoomWindow(whole, range, anchor, Math.exp(delta * WHEEL_ZOOM_RATE)))
    }
    plot.addEventListener('wheel', onWheel, { passive: false })
    return () => plot.removeEventListener('wheel', onWheel)
  }, [])

  const keySlider = (edge: OverviewDrag) => (event: KeyboardEvent) => {
    const step = Math.max(MIN_WINDOW_MS, (visible.end - visible.start) * 0.1)
    const nudge =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? step
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -step
          : 0
    let next: Span | null = null
    if (event.key === '+' || event.key === '=')
      next = zoomWindow(full, visible, (visible.start + visible.end) / 2, ZOOM_STEP)
    else if (event.key === '-' || event.key === '_')
      next = zoomWindow(full, visible, (visible.start + visible.end) / 2, 1 / ZOOM_STEP)
    else if (edge === OverviewDrag.Move) {
      if (nudge) next = panWindow(full, visible, nudge)
      else if (event.key === 'PageUp' || event.key === 'PageDown')
        next = panWindow(full, visible, (event.key === 'PageDown' ? 1 : -1) * (visible.end - visible.start))
      else if (event.key === 'Home') next = placeWindow(full, full.start, visible.end - visible.start)
      else if (event.key === 'End') next = placeWindow(full, full.end, visible.end - visible.start)
    } else if (nudge)
      next =
        edge === OverviewDrag.Start
          ? windowFromEdges(full, visible.start + nudge, visible.end)
          : windowFromEdges(full, visible.start, visible.end + nudge)
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    onChange(next)
  }

  return (
    <div className="tt-overview" data-zoomed={zoomed || undefined}>
      <div
        ref={plotRef}
        className="tt-ov-plot"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          const target = event.target as Element
          const edge = target.closest<HTMLElement>('[data-edge]')?.dataset.edge
          const mode =
            edge === OverviewDrag.Start
              ? OverviewDrag.Start
              : edge === OverviewDrag.End
                ? OverviewDrag.End
                : target.closest('.tt-brush')
                  ? OverviewDrag.Move
                  : OverviewDrag.Draw
          const at = timeAt(event.clientX)
          drag.current = {
            mode,
            pointer: event.pointerId,
            x: event.clientX,
            moved: false,
            grab: at - visible.start,
            start: visible,
          }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const state = drag.current
          if (!state || state.pointer !== event.pointerId) return
          if (!state.moved && Math.abs(event.clientX - state.x) < DRAG_THRESHOLD_PX) return
          state.moved = true
          const at = timeAt(event.clientX)
          const width = state.start.end - state.start.start
          if (state.mode === OverviewDrag.Move) onChange(placeWindow(full, at - state.grab, width))
          else if (state.mode === OverviewDrag.Start) onChange(windowFromEdges(full, at, state.start.end))
          else if (state.mode === OverviewDrag.End) onChange(windowFromEdges(full, state.start.start, at))
          else onChange(windowFromEdges(full, state.start.start + state.grab, at))
        }}
        onPointerUp={(event) => {
          const state = drag.current
          if (!state || state.pointer !== event.pointerId) return
          drag.current = null
          if (state.mode === OverviewDrag.Draw && !state.moved) {
            const width = visible.end - visible.start
            onChange(placeWindow(full, timeAt(event.clientX) - width / 2, width))
          }
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onDoubleClick={() => onChange(full)}
        style={{ '--win-left': `${left}%`, '--win-width': `${width}%` } as CSSProperties}
      >
        <svg className="tt-ov-bars" viewBox={`0 0 ${OVERVIEW_BINS} 100`} preserveAspectRatio="none" aria-hidden="true">
          {bars.map((value, index) =>
            value > 0 ? (
              <rect
                key={index}
                x={index + 0.1}
                y={100 - (value / peakBar) * 100}
                width={0.8}
                height={(value / peakBar) * 100}
              />
            ) : null,
          )}
          {activity?.toolErrors.map((value, index) =>
            value > 0 ? <rect key={`e${index}`} className="tt-ov-error" x={index} y={0} width={1} height={12} /> : null,
          )}
        </svg>
        <svg className="tt-ov-density" viewBox={`0 0 ${OVERVIEW_BINS} 1`} preserveAspectRatio="none" aria-hidden="true">
          {agents.map((value, index) =>
            value > 0 ? (
              <rect
                key={index}
                x={index}
                y={0}
                width={1}
                height={1}
                style={{ opacity: 0.15 + 0.85 * (value / peakAgents) }}
              />
            ) : null,
          )}
        </svg>
        <span className="tt-ov-shade" data-side="start" aria-hidden="true" />
        <span className="tt-ov-shade" data-side="end" aria-hidden="true" />
        <span className="tt-ov-hover" aria-hidden="true" />
        <div
          className="tt-brush"
          role="slider"
          tabIndex={0}
          aria-label="Visible time range"
          aria-valuemin={0}
          aria-valuemax={Math.round(Math.max(0, total - (visible.end - visible.start)))}
          aria-valuenow={Math.round(visible.start - full.start)}
          aria-valuetext={rangeText(full, visible)}
          onKeyDown={keySlider(OverviewDrag.Move)}
        >
          <span
            className="tt-brush-edge"
            data-edge={OverviewDrag.Start}
            role="slider"
            tabIndex={0}
            aria-label="Start of the visible range"
            aria-valuemin={0}
            aria-valuemax={Math.round(total)}
            aria-valuenow={Math.round(visible.start - full.start)}
            aria-valuetext={elapsedFrom(full, visible.start)}
            onKeyDown={keySlider(OverviewDrag.Start)}
          />
          <span
            className="tt-brush-edge"
            data-edge={OverviewDrag.End}
            role="slider"
            tabIndex={0}
            aria-label="End of the visible range"
            aria-valuemin={0}
            aria-valuemax={Math.round(total)}
            aria-valuenow={Math.round(visible.end - full.start)}
            aria-valuetext={elapsedFrom(full, visible.end)}
            onKeyDown={keySlider(OverviewDrag.End)}
          />
        </div>
      </div>
      <p className="tt-ov-caption" aria-hidden="true">
        <span>0</span>
        <span>
          {activity
            ? 'Tool calls over the whole session. The band below shows how many agents ran at once.'
            : 'Agents at once over the whole session.'}
        </span>
        <span>{compactDuration(total)}</span>
      </p>
    </div>
  )
}

/**
 * The time ruler of the visible range, over the track column. It stays at the top while the rows scroll.
 * - `readoutRef`: the drawer writes the time under the pointer into this element, with no React render.
 */
export function TreeRuler({
  ruler,
  plotRef,
  readoutRef,
  shown,
  total,
  filtered,
}: {
  ruler: ReturnType<typeof timeRuler> | null
  plotRef: Ref<HTMLSpanElement>
  readoutRef: Ref<HTMLSpanElement>
  /** Rows that show, and rows in the tree. */
  shown: number
  total: number
  /** True when the filter hides rows. False: only closed families hide rows. */
  filtered: boolean
}) {
  const label = filtered
    ? `${formatNumber(shown)} of ${formatNumber(total)} rows match`
    : shown === total
      ? `${formatNumber(total)} ${total === 1 ? 'row' : 'rows'}`
      : `${formatNumber(shown)} rows, ${formatNumber(total - shown)} in closed families`
  return (
    <div className="tt-ruler" aria-hidden="true">
      <span className="tt-ruler-name">{label}</span>
      <span className="tt-ruler-scale" ref={plotRef}>
        {ruler?.ticks.map((tick) => (
          <span
            key={tick.at}
            className="tt-tick"
            data-align={tick.align}
            style={{ '--at': `${tick.at}%` } as CSSProperties}
          >
            {tick.label}
          </span>
        ))}
        <span className="tt-hover-time" ref={readoutRef} />
      </span>
    </div>
  )
}

/** One number of the range summary. */
function Stat({
  label,
  value,
  alert = false,
  hint,
}: {
  label: string
  value: string
  alert?: boolean
  hint?: string | undefined
}) {
  return (
    <div data-alert={alert || undefined}>
      <dt>{label}</dt>
      <dd>
        {value}
        {hint ? <span className="tt-stat-hint">{hint}</span> : null}
      </dd>
    </div>
  )
}

/**
 * What ran in the visible range: its length, the agents that ran, the most at once, tool calls, errors, fresh tokens and cache reads.
 * - "Cache reads" is the name of the Sessions list column for the same count (owner request, REQUEST.md follow-up 19).
 * - `totals.estimated`: a time bucket crosses an edge of the range, or the activity query is not loaded. The note says which.
 * - The note line shows in every state, also for exact counts. A note that came only with a zoom made the summary taller, and the rows moved under the pointer.
 */
export function RangeSummary({
  full,
  visible,
  agents,
  totals,
  source,
}: {
  full: Span
  visible: Span
  agents: RangeAgents
  totals: RangeTotals
  /** How the totals were made: from time buckets of this length in milliseconds, or from the node totals (null). */
  source: number | null
}) {
  const note =
    source === null
      ? 'Tool calls, errors and tokens are estimates from each run’s totals.'
      : totals.estimated
        ? `Counts near the edges are estimates within ${elapsedLabel(source)} time buckets.`
        : `Exact counts from ${elapsedLabel(source)} time buckets.`
  return (
    <section className="tt-summary" aria-label="Summary of the visible time range">
      <dl>
        <Stat label="Range" value={rangeText(full, visible)} hint={compactDuration(visible.end - visible.start)} />
        <Stat label="Agents that ran" value={formatNumber(agents.active)} />
        <Stat label="Most at once" value={formatNumber(agents.peak)} />
        <Stat label="Tool calls" value={formatNumber(totals.toolCalls)} />
        <Stat label="Errors" value={formatNumber(totals.toolErrors)} alert={totals.toolErrors > 0} />
        <Stat label="Fresh tokens" value={formatCompact(totals.freshTokens)} />
        <Stat label="Cache reads" value={formatCompact(totals.cacheReadTokens)} />
      </dl>
      <p className="tt-summary-note">{note}</p>
    </section>
  )
}

/** The labels of the "Show" filter. */
const SHOW_LABEL: Readonly<Record<TreeShow, string>> = {
  [TreeShow.Errors]: 'Rows with errors',
  [TreeShow.Clean]: 'Rows without errors',
  [TreeShow.InRange]: 'Rows in the visible range',
}

/** The labels of the family mode. */
const FAMILY_LABEL: Readonly<Record<TreeFamilies, string>> = {
  [TreeFamilies.Open]: 'Open all families',
  [TreeFamilies.Closed]: 'Close all families',
}

/** The value of the family select for the size rule (no `tfam` param). */
const FAMILY_DEFAULT = 'default'

/** The keys of the drawer, for the "Keys" popover. */
const KEYS: readonly [string, string][] = [
  ['Up, Down', 'Select the previous or next row'],
  ['Right, Left', 'Open or close a family, or go to its first child or its parent'],
  ['Enter', 'Select the row'],
  ['O', 'Open the selected session'],
  ['Z', 'Zoom to the selected run'],
  ['W, S', 'Zoom in or out'],
  ['A, D', 'Move the range earlier or later'],
  ['F', 'Fit the whole session'],
  ['/', 'Filter the rows'],
  ['Ctrl or ⌘ and the wheel', 'Zoom at the pointer'],
  ['Shift and the wheel', 'Move the range'],
]

/**
 * The toolbar above the overview: filter, family mode, zoom and Fit, legend and keys.
 * - The legend and the keys are popovers that the browser places next to their button (`popovertarget`, `position-area`).
 */
export function TreeToolbar({
  filter,
  onFilter,
  types,
  familyMode,
  onFamilyMode,
  onZoom,
  onFit,
  canZoomIn,
  canZoomOut,
  legend,
  filterRef,
}: {
  filter: TreeFilter
  onFilter: (next: TreeFilter) => void
  types: readonly TypeOption[]
  familyMode: TreeFamilies | null
  onFamilyMode: (next: TreeFamilies | null) => void
  /** Zooms around the middle of the range by this factor. */
  onZoom: (factor: number) => void
  onFit: () => void
  canZoomIn: boolean
  canZoomOut: boolean
  legend: ReactNode
  filterRef: Ref<HTMLInputElement>
}) {
  const id = useId()
  const legendId = `${id}-legend`
  const keysId = `${id}-keys`
  return (
    <div className="tt-toolbar" role="toolbar" aria-label="Session tree controls">
      <div className="tt-filters">
        <label className="tt-search">
          <SearchIcon aria-hidden="true" />
          <span className="visually-hidden">Filter the rows</span>
          <input
            ref={filterRef}
            type="search"
            value={filter.text}
            placeholder="Filter by name, type or model"
            onChange={(event) => onFilter({ ...filter, text: event.currentTarget.value })}
          />
        </label>
        <label className="tt-select">
          <span className="visually-hidden">Agent type</span>
          <select
            className="menu-select"
            value={filter.type}
            onChange={(event) => onFilter({ ...filter, type: event.currentTarget.value })}
          >
            <option value="">All types</option>
            {types.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label} ({formatNumber(option.count)})
              </option>
            ))}
          </select>
        </label>
        <label className="tt-select">
          <span className="visually-hidden">Show</span>
          <select
            className="menu-select"
            value={filter.show ?? ''}
            onChange={(event) =>
              onFilter({
                ...filter,
                show: (Object.values(TreeShow) as string[]).includes(event.currentTarget.value)
                  ? (event.currentTarget.value as TreeShow)
                  : null,
              })
            }
          >
            <option value="">All rows</option>
            {Object.values(TreeShow).map((show) => (
              <option key={show} value={show}>
                {SHOW_LABEL[show]}
              </option>
            ))}
          </select>
        </label>
        <label className="tt-select">
          <span className="visually-hidden">Families</span>
          <select
            className="menu-select"
            value={familyMode ?? FAMILY_DEFAULT}
            onChange={(event) =>
              onFamilyMode(
                (Object.values(TreeFamilies) as string[]).includes(event.currentTarget.value)
                  ? (event.currentTarget.value as TreeFamilies)
                  : null,
              )
            }
          >
            <option value={FAMILY_DEFAULT}>Close large families</option>
            {Object.values(TreeFamilies).map((mode) => (
              <option key={mode} value={mode}>
                {FAMILY_LABEL[mode]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="tt-zoom" role="group" aria-label="Timeline scale">
        <button
          type="button"
          className="tt-tool"
          aria-label="Zoom out"
          disabled={!canZoomOut}
          onClick={() => onZoom(1 / ZOOM_STEP)}
        >
          <MinusIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          className="tt-tool"
          aria-label="Zoom in"
          disabled={!canZoomIn}
          onClick={() => onZoom(ZOOM_STEP)}
        >
          <PlusIcon aria-hidden="true" />
        </button>
        <button type="button" className="tt-tool tt-tool-text" disabled={!canZoomOut} onClick={onFit}>
          <MaximizeIcon aria-hidden="true" />
          Fit
        </button>
      </div>
      <div className="tt-help">
        <button type="button" className="tt-tool tt-tool-text" popoverTarget={legendId}>
          Legend
        </button>
        <button type="button" className="tt-tool tt-tool-text" popoverTarget={keysId}>
          <KeyboardIcon aria-hidden="true" />
          Keys
        </button>
      </div>
      <div id={legendId} popover="auto" className="tt-popover overlay-surface" aria-label="Legend">
        {legend}
        <p>
          Red marks show buckets with tool errors. A closed family shows the times and the errors of all its sessions,
          also the hidden ones.
        </p>
      </div>
      <div id={keysId} popover="auto" className="tt-popover overlay-surface" aria-label="Keys">
        <dl className="tt-keys">
          {KEYS.map(([keys, action]) => (
            <div key={keys}>
              <dt>{keys}</dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
