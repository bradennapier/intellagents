import { getRouteApi, Link, useRouter } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  ListTreeIcon,
  MapPinIcon,
  PanelBottomCloseIcon,
  PanelBottomOpenIcon,
  WorkflowIcon,
  XIcon,
  ZoomInIcon,
} from 'lucide-react'
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useSavedQuery } from '../../data/client'
import { formatCompact, formatNumber, parseTime } from '../../data/format'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { useLightDismiss } from '../../shell/phone'
import { useMediaQuery } from '../../shell/useMediaQuery'
import { SessionQuery } from './data'
import { PreviewStatus, QuickLookPane } from './QuickLook'
import { parseRows } from './reader/transcript-model'
import { type SessionSearch, TREE_PARAMS } from './search'
import { formatTraceDuration, TraceErrorKey, useTraceScale } from './Trace'
import {
  OVERVIEW_BINS,
  RangeSummary,
  spanText,
  TreeOverview,
  TreeRuler,
  TreeToolbar,
  WHEEL_ZOOM_RATE,
  ZOOM_STEP,
} from './TreeTimeControls'
import {
  flattenTree,
  GridAction,
  gridKey,
  type GridRow,
  isEmptyFilter,
  overridesFromUrl,
  overridesToUrl,
  TreeFamilies,
  type TreeFilter,
  TreeShow,
  typeOptions,
} from './tree-grid-model'
import {
  activeTreePath,
  agentTypeColor,
  BadgeTone,
  childrenOf,
  countsLabel,
  errorCountText,
  isWorkflow,
  longestNodeId,
  MAIN_SESSION_COLOR,
  type NodeCounts,
  NodeKind,
  nodeColor,
  nodeCounts,
  nodeName,
  nodeSearch,
  OTHER_TYPE_COLOR,
  previewSchema,
  type Span,
  type TreeFamily,
  type TreeNode,
  type TypeLegend,
  treeFamilies,
  typeLegend,
  WORKFLOW_COLOR,
} from './tree-model'
import {
  activityRowSchema,
  activityStep,
  binActivity,
  compactDuration,
  elapsedLabel,
  errorTimes,
  estimateRangeTotals,
  familyErrorTimes,
  isFullWindow,
  MIN_WINDOW_MS,
  panWindow,
  placeWindow,
  rangeAgents,
  rangeTotals,
  timeRuler,
  windowBarPosition,
  windowFromOffsets,
  windowOffsets,
  zoomWindow,
} from './tree-time-window'
import './tree-timeline.css'

/** The id of the drawer `<dialog>`, for the button's `aria-controls`. */
export const TREE_DRAWER_ID = 'session-tree-drawer'
/** The id of the reader bar's "Session tree" button. The page moves focus to it after a pick remounts the reader. */
export const TREE_BUTTON_ID = 'session-tree-button'

/** A pointer that can hover with precision. The workflow Gantt and the lineage line give such a pointer hover cards; elsewhere they use info buttons. */
export const HOVER_POINTER = '(hover: hover) and (pointer: fine)'

/** A phone-width window: the details pane starts hidden. Keep in step with the `tt-drawer (width < 40rem)` container query. */
const PHONE_WIDTH = '(width < 40rem)'

/**
 * A narrow drawer: the details pane goes under the chart and gets its "Hide the details" toggle. Keep in step with the `tt-drawer (width < 60rem)` container query.
 * - The drawer is as wide as the window, so a media query on the window measures the drawer.
 */
const NARROW_DRAWER = '(width < 60rem)'

/** A pointer without precision: rows get 44 px touch targets. */
const COARSE_POINTER = '(pointer: coarse)'

/** The height of one treegrid row in pixels. Keep in step with `--tt-row-h` in `tree-timeline.css`. */
const ROW_PX = 32
/** The row height for a coarse pointer: a 44 px touch target. */
const ROW_PX_COARSE = 44

/** From this many rows the grid renders only the rows on screen (`@tanstack/react-virtual`). Below it, every row renders, so the browser's find in page sees them. */
const VIRTUAL_FROM = 150

/** The drawer writes its state to the URL this long after the last change, in milliseconds: a drag or held key writes once. */
const URL_SYNC_MS = 250

/** A pan key (A, D) or a pan step moves the range by this share of its width. */
const PAN_STEP = 0.1

/** The pointer must move this many pixels on a track before a press pans the chart. A shorter press selects the row. */
const PAN_THRESHOLD_PX = 4

/**
 * How long after a scroll or a wheel event the details pane ignores pointer moves, in milliseconds.
 * - The browser sends a pointer move for a row that scrolled under a pointer at rest. The preview must change only when the reader points at a row.
 */
const SCROLL_SETTLE_MS = 160

/**
 * How long the pointer must stay on a row before the details pane previews that row, in milliseconds.
 * - A pointer that crosses rows on its way to the pane must not change the pane for each of them.
 */
const INSPECT_DWELL_MS = 90

/** The share of room that "Zoom to this run" adds around a run: the run fills 80% of the visible range. */
const FOCUS_PADDING = 1.25

/** A run that ends before this share of the track has its label after the bar. A run that starts after the other share has it before the bar. */
const LABEL_AFTER_BEFORE = 72

/**
 * Exact matching for the rows' links. TanStack `Link` forces `aria-current="page"` on any link it finds active, and by default a partial search match counts.
 * The main session's link has no search params, so it would match every node. With `exact`, the explicit `aria-current` of the open row stays the only one.
 */
export const TREE_LINK_ACTIVE = { exact: true } as const

/** A plain primary click: the link navigates in this tab. A Cmd, Ctrl, Shift or Alt click, or another button, opens a new tab or window and this page stays as it is. */
export const isPlainClick = (
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): boolean => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/**
 * The `onClick` of a node link that calls `open` only on a plain click ({@link isPlainClick}).
 * - `open` is the page's `onOpenNode`: it arms the focus move to the tree button after the node remounts. A modified click changes no node in this tab, so it must not arm it.
 * - The drawer rows filter their own picks with {@link isPlainClick}; the rail's subagent and workflow icons and the Gantt rows use this.
 */
export const onPlainClick =
  (open: (() => void) | undefined) =>
  (event: MouseEvent): void => {
    if (open && isPlainClick(event)) open()
  }

/**
 * The reader bar's button that opens the drawer, with the subagent count.
 * - On a phone the bar shows only the icon and the total number of nodes below the top (`.tree-button-total`). The full count text stays in the accessible name (review m4).
 */
export function TreeButton({
  counts,
  expanded,
  onOpen,
}: {
  counts: NodeCounts
  expanded: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      id={TREE_BUTTON_ID}
      className="text-button tree-button"
      aria-haspopup="dialog"
      aria-controls={TREE_DRAWER_ID}
      aria-expanded={expanded}
      onClick={onOpen}
    >
      <ListTreeIcon aria-hidden />
      <span className="tree-button-text">Session tree</span>
      <span className="tree-button-count">{countsLabel(counts)}</span>
      <span className="tree-button-total" aria-hidden="true">
        {formatNumber(counts.subagents + counts.workflows + counts.sessions)}
      </span>
    </button>
  )
}

/** The bar colors: the main session, then each agent type in slot order, with its subagent count (dataviz: a legend for 2 or more series). */
function TraceLegend({ legend }: { legend: TypeLegend }) {
  return (
    <ul className="trace-legend" aria-label="Bar colors">
      <li style={{ '--span-color': MAIN_SESSION_COLOR } as CSSProperties}>
        <span className="tree-swatch" aria-hidden="true" />
        Main session
      </li>
      {legend.swatches.map((swatch) => (
        <li key={swatch.type} style={{ '--span-color': agentTypeColor(swatch.type) } as CSSProperties}>
          <span className="tree-swatch" aria-hidden="true" />
          {swatch.type} <span className="trace-legend-count">{formatNumber(swatch.nodes)}</span>
        </li>
      ))}
      {legend.workflows > 0 ? (
        <li style={{ '--span-color': WORKFLOW_COLOR } as CSSProperties} data-kind={NodeKind.Workflow}>
          <span className="tree-swatch" aria-hidden="true" />
          Workflow runs <span className="trace-legend-count">{formatNumber(legend.workflows)}</span>
        </li>
      ) : null}
      {legend.other.nodes > 0 ? (
        <li style={{ '--span-color': OTHER_TYPE_COLOR } as CSSProperties}>
          <span className="tree-swatch" aria-hidden="true" />
          {legend.other.types === 1 ? 'Other type' : `${formatNumber(legend.other.types)} other types`}{' '}
          <span className="trace-legend-count">{formatNumber(legend.other.nodes)}</span>
        </li>
      ) : null}
      <TraceErrorKey />
    </ul>
  )
}

/** The time range of one node from its first and last recorded event. Null when either time is missing or the end is before the start. */
function nodeInterval(node: Pick<TreeNode, 'first_ts' | 'last_ts'>): Span | null {
  const start = parseTime(node.first_ts)
  const end = parseTime(node.last_ts)
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? { start, end } : null
}

/** The time range of a row: its family's range when the family is closed, else its own. */
function rowInterval(row: GridRow, familySpan: Span | null | undefined): Span | null {
  return (row.collapsedFamily ? familySpan : null) ?? nodeInterval(row.node)
}

/** Where a row's run is against the visible range. */
const RunPlace = {
  /** At least part of the run is in the range. */
  Shown: 'shown',
  /** The run ended before the range. */
  Before: 'before',
  /** The run started after the range. */
  After: 'after',
  /** The run has no recorded time. */
  Missing: 'missing',
} as const
type RunPlace = (typeof RunPlace)[keyof typeof RunPlace]

/** What one row draws, beside the shared {@link GridContext}. Flat values, so {@link TreeGridRow} skips the render while none changes. */
interface RowView {
  row: GridRow
  index: number
  selected: boolean
  previewed: boolean
  focused: boolean
  open: boolean
  longest: boolean
  grid: GridContext
  top: number
  height: number
}

/** What every row of one drawer shares. */
interface GridContext {
  routeId: string
  defaultNode: string
  full: Span
  visible: Span
  families: ReturnType<typeof treeFamilies>
  errorsByNode: ReadonlyMap<string, number[]>
  /** The error times of each family ({@link familyErrorTimes}): a closed family row draws these. */
  familyErrors: ReadonlyMap<string, number[]>
  onPick: (event: MouseEvent, nodeId: string) => void
  onToggle: (row: GridRow) => void
}

/**
 * The text of a run's place for the track's accessible name.
 * - `buckets`: the error marks in the visible range. `hidden`: the errors of the hidden child sessions of a closed family, in words ({@link errorCountText}).
 */
function trackText(full: Span, interval: Span | null, place: RunPlace, buckets: number, hidden = ''): string {
  const children = hidden ? ` The hidden child sessions have ${hidden}.` : ''
  if (!interval || place === RunPlace.Missing) return `No recorded time.${children}`
  const length = formatTraceDuration((interval.end - interval.start) / 1000)
  const from =
    interval.start - full.start <= 0 ? 'the start' : `${elapsedLabel(interval.start - full.start)} after the start`
  const where =
    place === RunPlace.Before
      ? ' It ended before the visible range.'
      : place === RunPlace.After
        ? ' It started after the visible range.'
        : ''
  return `Ran ${length}, from ${from}.${where}${buckets ? ` ${formatNumber(buckets)} ${buckets === 1 ? 'bucket' : 'buckets'} with tool errors.` : ''}${children}`
}

/**
 * The error badge of a row: the visible number, and the text that a screen reader and the text tip give for it.
 * - An open row counts its own tool errors and failed agents.
 * - A closed family counts the hidden child sessions too, as its bar and its marks do. The text says how many are its own.
 */
function errorBadge(node: TreeNode, family: TreeFamily | undefined): { count: number; hidden: number; text: string } {
  const own = node.tool_errors + node.failed_agents
  const hidden = family ? family.descendantToolErrors + family.descendantFailedAgents : 0
  const ownText = errorCountText(node.tool_errors, node.failed_agents)
  const hiddenText = family ? errorCountText(family.descendantToolErrors, family.descendantFailedAgents) : ''
  const text = !hidden
    ? ownText
    : `${ownText ? `${ownText} in this session` : 'No errors in this session'}, and ${hiddenText} in the hidden child sessions`
  return { count: own + hidden, hidden, text }
}

/**
 * One treegrid row: the name cell (guides, family toggle, mark, title link, badges, duration) and the track cell (bars, label, error marks).
 * - A click on the row selects it. The title is a link: it opens the transcript, the only open action on the row.
 */
const TreeGridRow = memo(function TreeGridRow({
  row,
  index,
  selected,
  previewed,
  focused,
  open,
  longest,
  grid,
  top,
  height,
}: RowView) {
  const { node } = row
  const id = node.session_id
  const name = nodeName(node)
  const family = grid.families.get(id)
  const interval = rowInterval(row, family?.span)
  const parts = row.collapsedFamily && family?.intervals.length ? family.intervals : interval ? [interval] : []
  const bars = parts.map((part) => windowBarPosition(part, grid.visible)).filter((bar) => bar !== null)
  const place: RunPlace = !interval
    ? RunPlace.Missing
    : bars.length
      ? RunPlace.Shown
      : interval.end < grid.visible.start
        ? RunPlace.Before
        : RunPlace.After
  const marks = (
    (row.collapsedFamily ? grid.familyErrors.get(id) : undefined) ??
    grid.errorsByNode.get(id) ??
    []
  ).filter((time) => time >= grid.visible.start && time <= grid.visible.end)
  const span = grid.visible.end - grid.visible.start
  const first = bars.length ? Math.min(...bars.map((bar) => bar.left)) : 0
  const last = bars.length ? Math.max(...bars.map((bar) => bar.left + bar.width)) : 0
  const elapsed = interval ? (interval.end - interval.start) / 1000 : null
  const label =
    elapsed === null
      ? ''
      : [
          formatTraceDuration(elapsed),
          node.tool_calls ? `${formatCompact(node.tool_calls)} ${node.tool_calls === 1 ? 'call' : 'calls'}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
  const labelPlace = last <= LABEL_AFTER_BEFORE ? 'after' : first >= 100 - LABEL_AFTER_BEFORE ? 'before' : 'none'
  const errors = errorBadge(node, row.collapsedFamily ? family : undefined)
  const style = {
    transform: `translateY(${top}px)`,
    blockSize: `${height}px`,
    '--depth': row.depth,
    '--span-color': nodeColor(node),
    '--label-at': `${labelPlace === 'before' ? first : last}%`,
  } as CSSProperties
  return (
    <div
      role="row"
      className="tt-row"
      aria-level={row.depth + 1}
      aria-posinset={row.posInSet}
      aria-setsize={row.setSize}
      aria-rowindex={index + 1}
      aria-selected={selected}
      aria-expanded={row.hasKids ? row.expanded : undefined}
      aria-current={open ? 'page' : undefined}
      tabIndex={focused ? 0 : -1}
      data-index={index}
      data-node={id}
      data-kind={node.node_kind}
      data-family={row.collapsedFamily || undefined}
      data-context={row.context || undefined}
      data-previewed={previewed || undefined}
      style={style}
    >
      <div role="gridcell" className="tt-name">
        <span className="tt-guides" aria-hidden="true">
          {row.guides.map((draw, level) =>
            draw ? <span key={level} className="tt-guide" style={{ '--level': level + 1 } as CSSProperties} /> : null,
          )}
          {row.depth > 0 ? <span className="tt-elbow" data-last={row.last || undefined} /> : null}
        </span>
        {row.hasKids ? (
          <button
            type="button"
            className="tt-toggle"
            tabIndex={-1}
            aria-label={
              !row.togglable
                ? `The children of ${name} stay visible`
                : `${row.expanded ? 'Hide' : 'Show'} ${formatNumber(row.descendants)} child ${row.descendants === 1 ? 'session' : 'sessions'} of ${name}`
            }
            aria-disabled={!row.togglable || undefined}
            onClick={() => {
              if (row.togglable) grid.onToggle(row)
            }}
          >
            <ChevronRightIcon aria-hidden="true" />
          </button>
        ) : (
          <span className="tt-toggle" aria-hidden="true" />
        )}
        <span className="tt-mark" aria-hidden="true">
          {isWorkflow(node) ? <WorkflowIcon /> : <HarnessMark harness={node.harness} model={node.model} />}
        </span>
        <Link
          className="tt-title"
          tabIndex={-1}
          to="/session/$id"
          params={{ id: grid.routeId }}
          search={nodeSearch(id, grid.defaultNode)}
          activeOptions={TREE_LINK_ACTIVE}
          onClick={(event) => grid.onPick(event, id)}
        >
          {name}
        </Link>
        {errors.count > 0 ? (
          <span className="badge tt-badge" data-tone={BadgeTone.Error} title={errors.text}>
            <span aria-hidden="true">{formatNumber(errors.count)}</span>
            <span className="visually-hidden">{errors.text}</span>
          </span>
        ) : null}
        {row.collapsedFamily ? (
          <span className="tt-family-count" data-tone={errors.hidden > 0 ? BadgeTone.Error : undefined}>
            +{formatNumber(row.descendants)}
            <span className="visually-hidden">
              {errors.hidden > 0 ? ' hidden child sessions, some with errors' : ' hidden child sessions'}
            </span>
          </span>
        ) : null}
        <span className="tt-duration" aria-hidden="true">
          {elapsed !== null ? compactDuration(elapsed * 1000) : ''}
        </span>
      </div>
      <div
        role="gridcell"
        className="tt-track"
        aria-label={trackText(
          grid.full,
          interval,
          place,
          marks.length,
          row.collapsedFamily && family
            ? errorCountText(family.descendantToolErrors, family.descendantFailedAgents)
            : '',
        )}
      >
        {bars.map((bar, at) => (
          <span
            key={at}
            className="tt-bar"
            data-instant={bar.width === 0 || undefined}
            style={{ '--left': `${bar.left}%`, '--width': `${bar.width}%` } as CSSProperties}
          />
        ))}
        {marks.map((time) => (
          <span
            key={time}
            className="tt-error-mark"
            style={{ '--at': `${((time - grid.visible.start) / span) * 100}%` } as CSSProperties}
          />
        ))}
        {place === RunPlace.Shown && labelPlace !== 'none' ? (
          <span className="tt-label" data-place={labelPlace} aria-hidden="true">
            {label}
            {longest ? <span className="trace-flag">Longest</span> : null}
          </span>
        ) : null}
        {place === RunPlace.Before || place === RunPlace.After ? (
          <span className="tt-outside" data-place={place} aria-hidden="true">
            {place === RunPlace.Before ? 'Ran earlier' : 'Runs later'}
          </span>
        ) : null}
      </div>
    </div>
  )
})

/** The drawer's state that the URL keeps. */
interface DrawerState {
  selectedId: string
  /** The visible range, or null for the whole tree. */
  range: Span | null
  familyMode: TreeFamilies | null
  overrides: ReadonlyMap<string, boolean>
  filter: TreeFilter
}

const sessionRoute = getRouteApi('/session/$id')

/** What the drawer state needs from the tree to go to and from the URL. */
interface DrawerTree {
  /** The whole tree on the time axis, or null for a tree with no recorded time. */
  span: Span | null
  nodes: readonly TreeNode[]
  byId: ReadonlyMap<string, TreeNode>
  families: ReturnType<typeof treeFamilies>
  /** The open node: its row is the selection when the URL has no `tsel`. */
  activeId: string
}

/** The drawer state that the URL describes. A `tsel` that names no row selects the open node. */
function drawerStateFromUrl(search: SessionSearch, tree: DrawerTree): DrawerState {
  return {
    selectedId: search.tsel && tree.byId.has(search.tsel) ? search.tsel : tree.activeId,
    range: tree.span ? windowFromOffsets(tree.span, search.tfrom, search.tto) : null,
    familyMode: search.tfam ?? null,
    overrides: overridesFromUrl(tree.nodes, search.topen, search.tfold),
    filter: { text: search.tq ?? '', type: search.ttype ?? '', show: search.tshow ?? null },
  }
}

/** The `t…` search params of a drawer state. An undefined value removes its param. */
function drawerSearch(state: DrawerState, tree: DrawerTree) {
  const offsets = tree.span && state.range ? windowOffsets(tree.span, state.range) : null
  const folds = overridesToUrl(state.overrides, tree.nodes, { families: tree.families, familyMode: state.familyMode })
  return {
    tsel: state.selectedId === tree.activeId ? undefined : state.selectedId,
    tfrom: offsets?.from,
    tto: offsets?.to,
    tfam: state.familyMode ?? undefined,
    topen: folds.open,
    tfold: folds.closed,
    tq: state.filter.text.trim() || undefined,
    ttype: state.filter.type || undefined,
    tshow: state.filter.show ?? undefined,
  } satisfies Partial<SessionSearch>
}

/** The drawer params of a URL and the open node as one string. `tsel` is relative to the open node, so the node is part of it. */
function treeUrlKey(search: Partial<SessionSearch>, activeId: string): string {
  return JSON.stringify([activeId, ...TREE_PARAMS.map((key) => search[key] ?? null)])
}

/**
 * The body of the open drawer. It mounts when the drawer opens, so its state starts from the URL each time.
 * <agent>
 * - State: local first, written to the URL after {@link URL_SYNC_MS} with `replace` and `resetScroll: false`.
 * - A URL change that the drawer did not write (Back or Forward between two entries with the drawer open, a link) sets the state from the URL again, and moves focus to the selected row. `urlSync.pending` holds the keys of writes that the router has not committed yet.
 * - A plain pick writes the state to the current entry at once, then calls `router.history.flush()`: @tanstack/history merges a replace and a push in one microtask into one `pushState`, and the old entry would keep its old selection. Back then returns to the picked row and range.
 * </agent>
 */
function TreeDrawerBody({
  dialog,
  titleId,
  onPick,
  nodes,
  root,
  routeId,
  activeId,
  defaultNode,
}: {
  dialog: HTMLDialogElement | null
  titleId: string
  onPick: (nodeId: string) => void
  nodes: readonly TreeNode[]
  root: TreeNode
  routeId: string
  activeId: string
  defaultNode: string
}) {
  const search = sessionRoute.useSearch()
  const navigate = sessionRoute.useNavigate()
  /** The latest URL params, for the URL write: it skips a write that changes nothing. */
  const searchRef = useRef(search)
  searchRef.current = search
  const children = useMemo(() => childrenOf(nodes, root), [nodes, root])
  const families = useMemo(() => treeFamilies(root, children), [root, children])
  const activePath = useMemo(() => activeTreePath(root, children, activeId), [root, children, activeId])
  const byId = useMemo(() => new Map(nodes.map((node) => [node.session_id, node])), [nodes])
  const legend = useMemo(() => typeLegend(nodes), [nodes])
  const types = useMemo(() => typeOptions(nodes), [nodes])
  const longestId = useMemo(() => longestNodeId(nodes), [nodes])
  const { span } = useTraceScale(nodes)
  /** The whole tree on the time axis. A tree with no recorded time gets one millisecond at 0, and no time controls. */
  const full = useMemo<Span>(() => span ?? { start: 0, end: 1 }, [span])
  const timed = span !== null && span.end > span.start

  const tree = useMemo<DrawerTree>(
    () => ({ span, nodes, byId, families, activeId }),
    [span, nodes, byId, families, activeId],
  )
  const [state, setState] = useState<DrawerState>(() => drawerStateFromUrl(search, tree))
  /**
   * Set on open and when the state comes from the URL again: scroll the selected row to the middle and give it focus, so the arrow keys work at once.
   * - The virtualizer renders no row before it measures the scroll box, so the focus effect runs again until the row exists.
   */
  const focusOnOpen = useRef(true)
  /** Grows each time the state comes from the URL again, so the focus effect runs even when the selected row keeps its index. */
  const [focusTurn, setFocusTurn] = useState(0)
  const visible = state.range ?? full
  const filter = useDeferredValue(state.filter)
  const selected = byId.get(state.selectedId) ?? root

  /** The latest values for native listeners, timers and stable callbacks, which React does not rebind on each render. */
  const latest = useRef({ full, visible, state, tree })
  latest.current = { full, visible, state, tree }

  /** One state change per animation frame for the range: a drag or a pinch sends many events per frame. */
  const frame = useRef<{ next: Span | null; id: number }>({ next: null, id: 0 })
  const setWindow = useCallback((next: Span) => {
    frame.current.next = next
    if (frame.current.id) return
    frame.current.id = requestAnimationFrame(() => {
      const value = frame.current.next
      frame.current = { next: null, id: 0 }
      if (value)
        setState((previous) => ({ ...previous, range: isFullWindow(latest.current.full, value) ? null : value }))
    })
  }, [])
  useEffect(() => () => cancelAnimationFrame(frame.current.id), [])

  /**
   * `seen`: the URL key that the state last matched. `pending`: the keys of URL writes, in order, that the router has not committed yet.
   * `leaving`: set by a pick. The page then leaves this entry, so no timer may write to the next one.
   */
  const urlSync = useRef({ seen: treeUrlKey(search, activeId), pending: [] as string[], timer: 0, leaving: false })
  /** Writes the drawer params to the current history entry with `replace`. False when the URL already has them. */
  const writeUrl = useCallback(
    (next: ReturnType<typeof drawerSearch>): boolean => {
      const current = searchRef.current as Record<string, unknown>
      if (Object.entries(next).every(([key, value]) => current[key] === value)) return false
      urlSync.current.pending.push(treeUrlKey({ ...searchRef.current, ...next }, latest.current.tree.activeId))
      void navigate({ search: (previous) => ({ ...previous, ...next }), replace: true, resetScroll: false })
      return true
    },
    [navigate],
  )
  useEffect(() => {
    const sync = urlSync.current
    sync.timer = window.setTimeout(() => {
      if (dialog?.open && !sync.leaving) writeUrl(drawerSearch(state, tree))
    }, URL_SYNC_MS)
    return () => clearTimeout(sync.timer)
  }, [state, dialog, tree, writeUrl])

  /**
   * A URL change that this drawer did not write sets the state from the URL: Back and Forward between two entries with the drawer open restore that entry's row, range, folds and filter.
   * - A layout effect: the stale state never paints.
   */
  useLayoutEffect(() => {
    const sync = urlSync.current
    const key = treeUrlKey(search, activeId)
    if (key === sync.seen) return
    sync.seen = key
    const own = sync.pending.indexOf(key)
    if (own >= 0) {
      sync.pending = sync.pending.slice(own + 1)
      return
    }
    sync.pending = []
    sync.leaving = false
    clearTimeout(sync.timer)
    setState(drawerStateFromUrl(search, tree))
    focusOnOpen.current = true
    setFocusTurn((turn) => turn + 1)
  }, [search, activeId, tree])

  /** The range that the "in range" filter reads. Null for the other filters, so a zoom does not rebuild the rows. */
  const filterRange = filter.show === TreeShow.InRange ? visible : null
  const rows = useMemo(
    () =>
      flattenTree({
        root,
        children,
        families,
        activePath,
        familyMode: state.familyMode,
        overrides: state.overrides,
        filter,
        window: filterRange,
      }),
    [root, children, families, activePath, state.familyMode, state.overrides, filter, filterRange],
  )
  const selectedIndex = rows.findIndex((row) => row.node.session_id === state.selectedId)
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0

  /** Activity in time buckets. `coarser` grows when the server cut the rows at its limit. */
  const [coarser, setCoarser] = useState(1)
  const step = activityStep(full.end - full.start, coarser)
  const activityParams = useMemo(() => ({ session: root.session_id, step }), [root.session_id, step])
  const activityQuery = useSavedQuery(SessionQuery.TreeActivity, { params: activityParams, enabled: timed })
  const truncated = activityQuery.data?.truncated === true
  useEffect(() => {
    if (truncated && coarser < 256) setCoarser((value) => value * 4)
  }, [truncated, coarser])
  const activity = useMemo(
    () =>
      activityQuery.data && !activityQuery.isPlaceholderData && !truncated
        ? parseRows(activityQuery.data.rows, activityRowSchema)
        : null,
    [activityQuery.data, activityQuery.isPlaceholderData, truncated],
  )
  const bins = useMemo(
    () => (activity ? binActivity(activity, step, full, OVERVIEW_BINS) : null),
    [activity, step, full],
  )
  const errorsByNode = useMemo(
    () => (activity ? errorTimes(activity, step) : new Map<string, number[]>()),
    [activity, step],
  )
  const agents = useMemo(() => rangeAgents(nodes, visible), [nodes, visible])
  const totals = useMemo(
    () => (activity ? rangeTotals(activity, step, full, visible) : estimateRangeTotals(nodes, visible)),
    [activity, step, full, visible, nodes],
  )

  const previewParams = useMemo(() => ({ session: root.session_id }), [root.session_id])
  const previewQuery = useSavedQuery(SessionQuery.Previews, { params: previewParams })
  const previewRows = previewQuery.isPlaceholderData ? undefined : previewQuery.data?.rows
  const previews = useMemo(
    () => new Map(parseRows(previewRows ?? [], previewSchema).map((row) => [row.session_id, row])),
    [previewRows],
  )
  const previewStatus = previewQuery.isError
    ? PreviewStatus.Failed
    : previewRows
      ? PreviewStatus.Ready
      : PreviewStatus.Loading

  const coarse = useMediaQuery(COARSE_POINTER)
  const rowPx = coarse ? ROW_PX_COARSE : ROW_PX
  const bodyRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const readoutRef = useRef<HTMLSpanElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const [plot, setPlot] = useState<HTMLSpanElement | null>(null)
  const [plotWidth, setPlotWidth] = useState(0)
  const [gridOffset, setGridOffset] = useState(0)
  useLayoutEffect(() => {
    if (!plot) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPlotWidth(Math.round(entry.contentRect.width))
      if (gridRef.current) setGridOffset(gridRef.current.offsetTop)
    })
    observer.observe(plot)
    return () => observer.disconnect()
  }, [plot])
  const ruler = useMemo(() => (timed ? timeRuler(full, visible, plotWidth) : null), [timed, full, visible, plotWidth])

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => bodyRef.current,
    estimateSize: () => rowPx,
    overscan: rows.length > VIRTUAL_FROM ? 12 : rows.length,
    scrollMargin: gridOffset,
  })
  useEffect(() => {
    virtualizer.measure()
  }, [rowPx, virtualizer])

  /** Opens the dialog the first time this body renders, before the effects below focus a row. */
  useLayoutEffect(() => {
    if (dialog && !dialog.open) dialog.showModal()
  }, [dialog])

  const items = virtualizer.getVirtualItems()
  const firstItem = items[0]?.index ?? -1
  useEffect(() => {
    if (!focusOnOpen.current || items.length === 0) return
    const element = gridRef.current?.querySelector<HTMLElement>(`[data-index="${focusIndex}"]`)
    if (!element) {
      virtualizer.scrollToIndex(focusIndex, { align: 'center' })
      return
    }
    focusOnOpen.current = false
    if (focusIndex > 0) virtualizer.scrollToIndex(focusIndex, { align: 'center' })
    else bodyRef.current?.scrollTo({ top: 0 })
    element.focus({ preventScroll: true })
  }, [items.length, firstItem, focusIndex, focusTurn, virtualizer])

  const select = useCallback(
    (nodeId: string) =>
      setState((previous) => (previous.selectedId === nodeId ? previous : { ...previous, selectedId: nodeId })),
    [],
  )
  /** Moves focus and the selection to row `index`, and scrolls it into view. */
  const moveTo = (index: number) => {
    const row = rows[index]
    if (!row) return
    select(row.node.session_id)
    virtualizer.scrollToIndex(index, { align: 'auto' })
    requestAnimationFrame(() =>
      gridRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus({ preventScroll: true }),
    )
  }
  const toggle = useCallback(
    (row: GridRow) =>
      setState((previous) => ({
        ...previous,
        overrides: new Map(previous.overrides).set(row.node.session_id, !row.expanded),
      })),
    [],
  )
  /** The range that "Zoom to this run" shows for a run: the run fills 80% of it ({@link FOCUS_PADDING}), inside the whole tree. */
  const runWindow = (interval: Span): Span => {
    const size = Math.max(interval.end - interval.start, MIN_WINDOW_MS) * FOCUS_PADDING
    return placeWindow(full, (interval.start + interval.end) / 2 - size / 2, size)
  }
  const focusRun = (node: TreeNode) => {
    const row = rows.find((item) => item.node.session_id === node.session_id)
    const interval = row ? rowInterval(row, families.get(node.session_id)?.span) : nodeInterval(node)
    if (interval && timed) setWindow(runWindow(interval))
  }
  const fit = () => setState((previous) => ({ ...previous, range: null }))
  /** The time under the pointer in the chart, or null: W and S zoom around it. */
  const hoverTime = useRef<number | null>(null)
  const zoomBy = (factor: number) =>
    setWindow(zoomWindow(full, visible, hoverTime.current ?? (visible.start + visible.end) / 2, factor))
  const panBy = (share: number) => setWindow(panWindow(full, visible, (visible.end - visible.start) * share))

  /** The page's pick callback changes on each page render: the rows read the latest through this ref, so they need no new render for it. */
  const pickRef = useRef(onPick)
  pickRef.current = onPick
  const router = useRouter()
  /**
   * A plain click on a title link or on "Open session": the link then pushes the node's entry.
   * - First the current entry gets the drawer state with the picked row selected, so Back returns to that row and range. The grid's own select runs after this handler, too late for the URL.
   */
  const pick = useCallback(
    (event: MouseEvent, nodeId: string) => {
      if (!isPlainClick(event)) return
      const sync = urlSync.current
      clearTimeout(sync.timer)
      sync.leaving = true
      const { state: now, tree: current } = latest.current
      if (writeUrl(drawerSearch({ ...now, selectedId: nodeId }, current))) router.history.flush()
      pickRef.current(nodeId)
    },
    [router, writeUrl],
  )
  const familyErrors = useMemo(() => familyErrorTimes(root, children, errorsByNode), [root, children, errorsByNode])
  const grid = useMemo<GridContext>(
    () => ({
      routeId,
      defaultNode,
      full,
      visible,
      families,
      errorsByNode,
      familyErrors,
      onPick: pick,
      onToggle: toggle,
    }),
    [routeId, defaultNode, full, visible, families, errorsByNode, familyErrors, pick, toggle],
  )

  /** The row under the pointer that the pane previews, after {@link INSPECT_DWELL_MS}. */
  const [previewId, setPreviewId] = useState<string | null>(null)
  const dwell = useRef<{ id: string | null; timer: number }>({ id: null, timer: 0 })
  const scrolledAt = useRef(0)
  useEffect(() => () => clearTimeout(dwell.current.timer), [])
  const clearPreview = () => {
    clearTimeout(dwell.current.timer)
    dwell.current = { id: null, timer: 0 }
    setPreviewId(null)
  }

  /** Writes the hover line and the time under the pointer as CSS properties and text: a pointer move renders nothing in React. */
  const showHover = (clientX: number) => {
    const stage = stageRef.current
    const main = bodyRef.current?.parentElement
    if (!stage || !plot || !main || !timed) return
    const rect = plot.getBoundingClientRect()
    const x = clientX - rect.left
    if (x < 0 || x > rect.width || rect.width === 0) {
      hideHover()
      return
    }
    const time = visible.start + (x / rect.width) * (visible.end - visible.start)
    hoverTime.current = time
    stage.style.setProperty('--tt-hover-x', `${x}px`)
    stage.style.setProperty('--tt-hover-line', `${clientX - main.getBoundingClientRect().left}px`)
    stage.style.setProperty('--tt-hover-full', `${((time - full.start) / (full.end - full.start)) * 100}%`)
    stage.dataset.hovering = ''
    if (readoutRef.current)
      readoutRef.current.textContent = time - full.start <= 0 ? '0' : elapsedLabel(time - full.start)
  }
  const hideHover = () => {
    hoverTime.current = null
    if (stageRef.current) delete stageRef.current.dataset.hovering
  }

  /** A press on a track: a drag pans the chart, a click selects the row (the row's own click handler). */
  const pan = useRef<{ pointer: number; x: number; start: Span; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  /**
   * Each press starts with no pan and no click suppression.
   * - A press that left the body before {@link PAN_THRESHOLD_PX} has no pointer capture, so its release can happen outside the body and never end the pan.
   * - A touch pan gets no click after it, so its suppression would eat the next tap. A mouse pan's click comes before the next press, so it is still suppressed.
   */
  const onBodyPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    pan.current = null
    suppressClick.current = false
    delete event.currentTarget.dataset.panning
    if (event.button !== 0 || !timed || !(event.target as Element).closest('.tt-track')) return
    pan.current = { pointer: event.pointerId, x: event.clientX, start: visible, moved: false }
  }
  /**
   * A drag on a track pans the chart. Any other move hovers: the hover line, and after {@link INSPECT_DWELL_MS} the pane preview.
   * - A move with the primary button up ends a pan whose release the body did not see, so a later hover cannot pan.
   */
  const onBodyPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    showHover(event.clientX)
    if (pan.current && (event.buttons & 1) === 0) {
      pan.current = null
      delete event.currentTarget.dataset.panning
    }
    const drag = pan.current
    if (drag && drag.pointer === event.pointerId) {
      const dx = event.clientX - drag.x
      if (!drag.moved && Math.abs(dx) < PAN_THRESHOLD_PX) return
      if (!drag.moved) {
        drag.moved = true
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.dataset.panning = ''
      }
      const width = plot?.getBoundingClientRect().width || 1
      setWindow(panWindow(full, drag.start, (-dx / width) * (drag.start.end - drag.start.start)))
      return
    }
    if (event.pointerType === 'touch' || performance.now() - scrolledAt.current < SCROLL_SETTLE_MS) return
    const id = (event.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node ?? null
    if (id === dwell.current.id) return
    clearTimeout(dwell.current.timer)
    dwell.current = { id, timer: id ? window.setTimeout(() => setPreviewId(id), INSPECT_DWELL_MS) : 0 }
    if (!id) setPreviewId(null)
  }
  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    const drag = pan.current
    if (!drag || drag.pointer !== event.pointerId) return
    pan.current = null
    if (drag.moved) {
      suppressClick.current = true
      delete event.currentTarget.dataset.panning
    }
  }

  /** Ctrl or Cmd and the wheel (and a trackpad pinch) zoom at the pointer. Shift and the wheel, or a sideways scroll, pan. A plain wheel scrolls the rows. */
  useEffect(() => {
    const body = bodyRef.current
    if (!body || !timed) return
    const onWheel = (event: WheelEvent) => {
      const { full: whole, visible: range } = latest.current
      const rect = plot?.getBoundingClientRect()
      if (!rect || rect.width === 0) return
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        const anchor =
          range.start + Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * (range.end - range.start)
        setWindow(zoomWindow(whole, range, anchor, Math.exp(event.deltaY * scale * WHEEL_ZOOM_RATE)))
        return
      }
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      if (!event.shiftKey && !sideways) {
        scrolledAt.current = performance.now()
        return
      }
      event.preventDefault()
      const delta = (sideways ? event.deltaX : event.deltaY) * scale
      setWindow(panWindow(whole, range, (delta / rect.width) * (range.end - range.start)))
    }
    body.addEventListener('wheel', onWheel, { passive: false })
    return () => body.removeEventListener('wheel', onWheel)
  }, [plot, timed, setWindow])

  /** The keys of the treegrid rows ({@link gridKey}), Enter and Space to select, O to open, Z to zoom to the run. */
  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const rowElement = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
    if (!rowElement || event.altKey) return
    const index = Number(rowElement.dataset.index)
    const row = rows[index]
    if (!row) return
    if (event.ctrlKey || event.metaKey) {
      if (event.key !== 'Enter') return
      event.preventDefault()
      rowElement.querySelector<HTMLAnchorElement>('.tt-title')?.click()
      return
    }
    const result = gridKey(rows, index, event.key)
    if (result) {
      event.preventDefault()
      if (result.action === GridAction.Move) moveTo(result.index)
      else toggle(row)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      select(row.node.session_id)
    } else if (event.key === 'o' || event.key === 'O') {
      event.preventDefault()
      rowElement.querySelector<HTMLAnchorElement>('.tt-title')?.click()
    } else if (event.key === 'z' || event.key === 'Z') {
      event.preventDefault()
      focusRun(row.node)
    }
  }

  /** W, S, A, D, F and / in the chart and the overview (not in a text field): DevTools-style zoom and pan, Fit, and the filter. */
  const onStageKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    if ((event.target as Element).matches(':read-write, select, input')) return
    const key = event.key.toLowerCase()
    if (key === '/') {
      event.preventDefault()
      filterRef.current?.focus()
      return
    }
    if (!timed) return
    if (key === 'w') zoomBy(ZOOM_STEP)
    else if (key === 's') zoomBy(1 / ZOOM_STEP)
    else if (key === 'a') panBy(-PAN_STEP)
    else if (key === 'd') panBy(PAN_STEP)
    else if (key === 'f') fit()
    else return
    event.preventDefault()
  }

  const shown = previewId && byId.has(previewId) ? byId.get(previewId)! : selected
  const shownRow = rows.find((row) => row.node.session_id === shown.session_id)
  const shownInterval = shownRow ? rowInterval(shownRow, families.get(shown.session_id)?.span) : nodeInterval(shown)
  const previewing = previewId !== null && previewId !== state.selectedId
  /** The shown row is the open node: the pane says so in place of an open action. */
  const shownIsOpen = shown.session_id === activeId
  /** "Zoom to this run" only where it changes the range: a run that spans the whole tree (the main session) zooms to the whole tree, which Fit does. */
  const runRange = timed && shownInterval ? runWindow(shownInterval) : null
  const canZoomToRun = runRange !== null && !isFullWindow(full, runRange)
  /** On a phone the details start hidden, so the rows get the height. The pane head with the open action stays. */
  const [paneHidden, setPaneHidden] = useState(() => globalThis.matchMedia?.(PHONE_WIDTH).matches ?? false)
  /** The toggle shows only in a narrow drawer. A wide drawer always shows the details, also after a window that grew from phone width. */
  const narrow = useMediaQuery(NARROW_DRAWER)
  const detailsHidden = paneHidden && narrow
  const totalRows = nodes.length
  const filtered = !isEmptyFilter(filter)

  return (
    <>
      <header className="tt-head">
        <h2 id={titleId}>
          <ListTreeIcon aria-hidden className="event-icon" />
          Session tree
          {root.title ? <span className="tt-subject">{root.title}</span> : null}
        </h2>
        <p className="tt-about">
          The main session and {countsLabel(nodeCounts(nodes))}. Select a row to see its details. Select a name, or
          “Open session”, to open its transcript.
        </p>
        <button
          type="button"
          className="icon-button tt-close"
          aria-label="Close the session tree"
          onClick={() => dialog?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      <TreeToolbar
        filter={state.filter}
        onFilter={(next) => setState((previous) => ({ ...previous, filter: next }))}
        types={types}
        familyMode={state.familyMode}
        onFamilyMode={(next) => setState((previous) => ({ ...previous, familyMode: next, overrides: new Map() }))}
        onZoom={zoomBy}
        onFit={fit}
        canZoomIn={timed && visible.end - visible.start > MIN_WINDOW_MS}
        canZoomOut={timed && !isFullWindow(full, visible)}
        legend={<TraceLegend legend={legend} />}
        filterRef={filterRef}
      />
      <div className="tt-stage" ref={stageRef} onKeyDown={onStageKey}>
        {timed ? (
          <TreeOverview full={full} visible={visible} onChange={setWindow} nodes={nodes} activity={bins} />
        ) : null}
        {timed ? (
          <RangeSummary full={full} visible={visible} agents={agents} totals={totals} source={activity ? step : null} />
        ) : null}
        <div className="tt-main" data-pane-hidden={detailsHidden || undefined}>
          <div className="tt-chart">
            <div
              className="tt-body"
              ref={bodyRef}
              data-wheel-latch="off"
              style={
                { '--tick-step': `${ruler?.step ?? 100}%`, '--tick-offset': `${ruler?.offset ?? 0}%` } as CSSProperties
              }
              onScroll={() => {
                scrolledAt.current = performance.now()
              }}
              onPointerDown={onBodyPointerDown}
              onPointerMove={onBodyPointerMove}
              onPointerUp={endPan}
              onPointerCancel={endPan}
              onPointerLeave={() => {
                hideHover()
                clearPreview()
              }}
              onClickCapture={(event) => {
                if (!suppressClick.current) return
                suppressClick.current = false
                event.preventDefault()
                event.stopPropagation()
              }}
            >
              <TreeRuler
                ruler={ruler}
                plotRef={setPlot}
                readoutRef={readoutRef}
                shown={filtered ? rows.filter((row) => !row.context).length : rows.length}
                total={totalRows}
                filtered={filtered}
              />
              <div
                ref={gridRef}
                role="treegrid"
                className="tt-grid"
                aria-labelledby={titleId}
                aria-rowcount={rows.length}
                aria-multiselectable="false"
                style={{ blockSize: `${virtualizer.getTotalSize()}px` }}
                onKeyDown={onGridKey}
                onClick={(event) => {
                  const id = (event.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node
                  if (id) select(id)
                }}
              >
                {items.map((item) => {
                  const row = rows[item.index]
                  if (!row) return null
                  const id = row.node.session_id
                  return (
                    <TreeGridRow
                      key={id}
                      row={row}
                      index={item.index}
                      selected={id === state.selectedId}
                      previewed={id === previewId && id !== state.selectedId}
                      focused={item.index === focusIndex}
                      open={id === activeId}
                      longest={id === longestId}
                      grid={grid}
                      top={item.start - gridOffset}
                      height={rowPx}
                    />
                  )
                })}
              </div>
              {filtered && rows.length <= 1 ? <p className="tt-empty">No row matches the filter.</p> : null}
            </div>
            <span className="tt-hover-line" aria-hidden="true" />
          </div>
          <aside
            className="tt-pane"
            aria-label={previewing ? 'Preview of the row under the pointer' : 'Details of the selected row'}
          >
            <div className="tt-pane-head">
              <p className="tt-pane-state">
                {previewing ? <span className="tt-pane-mark">Preview</span> : null}
                {detailsHidden ? (
                  <strong className="tt-pane-name" title={nodeName(shown)}>
                    {nodeName(shown)}
                  </strong>
                ) : null}
                {timed && shownInterval ? (
                  <span className="tt-pane-span">From {spanText(full, shownInterval)}</span>
                ) : null}
              </p>
              <div className="tt-pane-actions">
                {canZoomToRun ? (
                  <button
                    type="button"
                    className="text-button tt-zoom-run"
                    aria-label="Zoom to this run"
                    title="Zoom to this run"
                    onClick={() => focusRun(shown)}
                  >
                    <ZoomInIcon aria-hidden="true" />
                    <span className="tt-action-text">Zoom to this run</span>
                  </button>
                ) : null}
                {shownIsOpen ? (
                  <span className="tt-here">
                    <MapPinIcon aria-hidden="true" />
                    You are here
                  </span>
                ) : (
                  <Link
                    className="text-button tt-open"
                    to="/session/$id"
                    params={{ id: routeId }}
                    search={nodeSearch(shown.session_id, defaultNode)}
                    activeOptions={TREE_LINK_ACTIVE}
                    onClick={(event) => pick(event, shown.session_id)}
                  >
                    <ExternalLinkIcon aria-hidden="true" />
                    {isWorkflow(shown) ? 'Open workflow run' : 'Open session'}
                  </Link>
                )}
              </div>
              <button
                type="button"
                className="icon-button tt-pane-toggle"
                aria-expanded={!detailsHidden}
                aria-label={detailsHidden ? 'Show the details' : 'Hide the details'}
                title={detailsHidden ? 'Show the details' : 'Hide the details'}
                onClick={() => setPaneHidden((value) => !value)}
              >
                {detailsHidden ? (
                  <PanelBottomOpenIcon aria-hidden="true" />
                ) : (
                  <PanelBottomCloseIcon aria-hidden="true" />
                )}
              </button>
            </div>
            {detailsHidden ? null : (
              <QuickLookPane
                key={shown.session_id}
                node={shown}
                parent={byId.get(shown.tree_parent)}
                color={nodeColor(shown)}
                preview={previews.get(shown.session_id)}
                status={previewStatus}
                span={span}
                family={shownRow?.collapsedFamily ? families.get(shown.session_id) : undefined}
                descendants={families.get(shown.session_id)?.descendants ?? 0}
              />
            )}
          </aside>
        </div>
      </div>
    </>
  )
}

/**
 * The session tree as a full-screen drawer over the page, drawn as a timeline after the Chrome DevTools Performance panel (spec unified-explorer U9 and U12, REQUEST.md "Agent Tree").
 * - A modal `<dialog>`. Escape, a backdrop click ({@link useLightDismiss}) and the Close button close it. The page keeps it open with `tree=open` in the URL, with its state in the `t…` params (`search.ts` `TREE_PARAMS`).
 * - Rows: a treegrid with roving focus ({@link gridKey}). A click, Up and Down, or Enter selects a row; the details pane shows it. A pointer that rests on a row previews it there.
 * - Opening a transcript is explicit: the row's title link or "Open session" in the pane. Both are the same link, so they open the node that the row or the pane shows. For the open node the pane shows "You are here" in place of the link.
 * - Time: the overview strip with its brush, zoom at the pointer (Ctrl or Cmd and the wheel, a pinch), pan (Shift and the wheel, a drag on a track), W, S, A, D and F, Fit, and "Zoom to this run". The summary counts what ran in the visible range.
 * - Many agents: families open and close (Right and Left), a filter by text, type and status, and from {@link VIRTUAL_FROM} rows only the rows on screen render.
 *
 * <agent>The session page renders this outside the reader, which remounts per node: a pick unmounts the reader and its button, so the page moves focus to the new {@link TREE_BUTTON_ID} itself. The body mounts only while the drawer is open.</agent>
 */
export function SessionTreeDrawer({
  open,
  onClose,
  onPick,
  nodes,
  root,
  routeId,
  activeId,
  defaultNode,
}: {
  open: boolean
  onClose: () => void
  /** Called with the node id on a plain click on a title link or "Open session", before the page navigates. */
  onPick: (nodeId: string) => void
  nodes: readonly TreeNode[]
  root: TreeNode
  routeId: string
  activeId: string
  defaultNode: string
}) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const titleId = useId()
  useEffect(() => {
    if (!open && dialog?.open) dialog.close()
  }, [open, dialog])
  const dismiss = useLightDismiss(() => dialog?.close())
  return (
    <dialog
      ref={setDialog}
      id={TREE_DRAWER_ID}
      className="tt-drawer"
      aria-labelledby={titleId}
      onClose={onClose}
      {...dismiss}
    >
      {open ? (
        <TreeDrawerBody
          dialog={dialog}
          titleId={titleId}
          onPick={onPick}
          nodes={nodes}
          root={root}
          routeId={routeId}
          activeId={activeId}
          defaultNode={defaultNode}
        />
      ) : null}
    </dialog>
  )
}
