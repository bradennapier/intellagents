import { parseTime } from '../../data/format'
import {
  type BarPosition,
  barPosition,
  peakConcurrency,
  RunStatus,
  type Span,
  treeSpan,
  type WorkflowRun,
} from './tree-model'

/** A phase with more agents than this starts closed: its row shows a density strip, and a click opens its agent rows (spec unified-explorer U16). */
export const PHASE_OPEN_MAX = 30

/** The agent rows that an open phase renders first, in a transition. Each time the list end nears the window, this many more render (the largest run has a phase of 303 agents; 60 rows blocked the main thread for about 0.6 s, finding F17). */
export const ROW_CHUNK = 20

/** The slices of the density strip over the whole time axis. */
export const DENSITY_SLICES = 96

/** The shortest density column, as a part of the full height, so a slice with 1 agent stays visible beside the phase's busiest slice. */
export const MIN_DENSITY = 0.18

/** The agents of one phase, in start order. */
export interface PhaseGroup {
  /** The phase name; empty for agents of a run without journal phases. Also the group's key. */
  phase: string
  runs: WorkflowRun[]
}

/** The runs grouped by phase, in the run's phase order (`phase_order`), then agents without a phase. Agents keep their start order. */
export function phaseGroups(runs: readonly WorkflowRun[]): PhaseGroup[] {
  const groups = new Map<string, PhaseGroup>()
  const sorted = [...runs].sort(
    (a, b) =>
      (a.phase_order || Number.MAX_SAFE_INTEGER) - (b.phase_order || Number.MAX_SAFE_INTEGER) ||
      a.start_order - b.start_order,
  )
  for (const run of sorted) {
    const group = groups.get(run.workflow_phase) ?? { phase: run.workflow_phase, runs: [] }
    group.runs.push(run)
    groups.set(run.workflow_phase, group)
  }
  return [...groups.values()]
}

/** One column of a phase's density strip: a slice of the time axis in which some of the phase's agents ran. */
export interface DensitySlice {
  /** The slice start, 0 to 100 percent of the axis. */
  at: number
  /** The slice width, in percent of the axis. */
  width: number
  /** The phase's agents that ran during the slice, for part of it or all of it. */
  count: number
  /** The column height, {@link MIN_DENSITY} to 1 of the phase's busiest slice. */
  height: number
}

/** One phase row of the Gantt chart. */
export interface PhaseLane extends PhaseGroup {
  /** The phase's own span: its first agent start to its last agent end. Null when no agent has a time. */
  span: Span | null
  /** Where the phase span sits on the trace axis. */
  bar: BarPosition | null
  /** The most agents of this phase that ran at once. */
  peak: number
  /** The agents with a failed record in the journal. */
  failed: number
  /** Only the slices with at least 1 agent, in time order. Empty without a trace span. */
  density: DensitySlice[]
}

/**
 * The density strip of `runs` on the axis `span`, in `slices` equal slices of time.
 * - An agent counts in each slice that its run time [first, last] touches. An agent with no duration counts in the slice of its start.
 * - Heights are relative to the busiest slice of these runs, so a phase of 8 agents and a phase of 300 both fill their row. The phase row names its peak in words.
 */
export function densitySlices(
  runs: readonly WorkflowRun[],
  span: Span | null,
  slices = DENSITY_SLICES,
): DensitySlice[] {
  if (!span || slices < 1) return []
  const size = span.end - span.start
  const counts = new Array<number>(slices).fill(0)
  const sliceOf = (time: number) =>
    size <= 0 ? 0 : Math.min(slices - 1, Math.max(0, Math.floor(((time - span.start) / size) * slices)))
  for (const run of runs) {
    const first = parseTime(run.first_ts)
    const last = parseTime(run.last_ts)
    if (!Number.isFinite(first) || !Number.isFinite(last)) continue
    const from = sliceOf(first)
    const to = sliceOf(Math.max(first, last))
    for (let slice = from; slice <= to; slice += 1) counts[slice] = (counts[slice] ?? 0) + 1
  }
  const most = Math.max(0, ...counts)
  const width = 100 / slices
  const out: DensitySlice[] = []
  counts.forEach((count, slice) => {
    if (count > 0)
      out.push({
        at: slice * width,
        width,
        count,
        height: MIN_DENSITY + (1 - MIN_DENSITY) * (most > 1 ? (count - 1) / (most - 1) : 1),
      })
  })
  return out
}

/** `slices` cut to the band `bar`: the slices follow a fixed grid over the axis, so the first and the last can start before or end after the phase. */
export function clipSlices(slices: readonly DensitySlice[], bar: BarPosition | null): DensitySlice[] {
  if (!bar) return [...slices]
  const end = bar.left + bar.width
  return slices.flatMap((slice) => {
    const at = Math.max(slice.at, bar.left)
    const width = Math.min(slice.at + slice.width, end) - at
    return width > 0 ? [{ ...slice, at, width }] : []
  })
}

/** The phase rows of a run: {@link phaseGroups}, each with its span on the trace axis `span`, its peak, its failed agents and its density strip inside its band. */
export function phaseLanes(runs: readonly WorkflowRun[], span: Span | null): PhaseLane[] {
  return phaseGroups(runs).map((group) => {
    const own = treeSpan(group.runs)
    const bar =
      own && span
        ? barPosition({ first_ts: new Date(own.start).toISOString(), last_ts: new Date(own.end).toISOString() }, span)
        : null
    return {
      ...group,
      span: own,
      bar,
      peak: peakConcurrency(group.runs),
      failed: group.runs.filter((run) => run.status === RunStatus.Failed).length,
      density: clipSlices(densitySlices(group.runs, span), bar),
    }
  })
}

/** The agent rows that the view-only preview (the transcript's run card) opens at most. */
export const PREVIEW_ROWS = 12

/**
 * The phases that the view-only preview opens: in start order, a phase opens when its agent rows fit the rows of `budget` that are still free.
 * - A phase that does not fit stays closed and shows its density strip. Later phases still try, so a small last phase (a report agent) shows its row.
 * - A run that grows can close a phase that no longer fits.
 */
export function previewOpen(lanes: readonly PhaseGroup[], budget: number = PREVIEW_ROWS): Set<string> {
  const open = new Set<string>()
  let free = budget
  for (const lane of lanes) {
    if (lane.runs.length > free) continue
    open.add(lane.phase)
    free -= lane.runs.length
  }
  return open
}

/** A phase starts open when it has at most {@link PHASE_OPEN_MAX} agents. */
export const startsOpen = (lane: PhaseGroup): boolean => lane.runs.length <= PHASE_OPEN_MAX

/** The name of a phase row: the phase, else "All agents" for a run without phases, else "Agents without a phase". */
export const phaseLabel = (lane: PhaseGroup, lanes: readonly PhaseGroup[]): string =>
  lane.phase || (lanes.length === 1 ? 'All agents' : 'Agents without a phase')

/** The rows that an open phase renders first, so that row `index` (0-based) is among them: whole steps of {@link ROW_CHUNK}, at most `total`. An index below 0 gives one step. */
export const rowsFor = (index: number, total: number): number =>
  Math.min(total, Math.max(ROW_CHUNK, Math.ceil((index + 1) / ROW_CHUNK) * ROW_CHUNK))

/** What a Gantt keeps per Workflow run while the page lives: the session page remounts the view on every node change, so Back would lose it. */
export interface GanttMemory {
  /** The phases that the user opened or closed: each one is the opposite of {@link startsOpen}. */
  toggled: ReadonlySet<string>
  /** The agent that the user opened last from the chart, and the history entry key (`__TSR_key`) of the chart's page at that click. */
  opened: { agent: string; entry: string } | null
}

/**
 * The memory of each Gantt, by Workflow run id, for the life of the page.
 * <agent>
 * - A module-level Map, not router history state: it needs no history write (TanStack Router owns `history.state`), and a page load starts empty.
 * - The phases restore on every mount. The opened agent restores only on a mount at the same history entry as its click, that is Back or Forward to it ({@link agentToRestore}), so a visit from the rail or the drawer never jumps down the chart.
 * </agent>
 */
const memory = new Map<string, GanttMemory>()

/** The memory of the Gantt of run `run`; empty for a run that this page has not shown. */
export const ganttMemory = (run: string): GanttMemory => memory.get(run) ?? { toggled: new Set(), opened: null }

/** Writes part of the memory of run `run`. */
export function rememberGantt(run: string, change: Partial<GanttMemory>): void {
  memory.set(run, { ...ganttMemory(run), ...change })
}

/** The agent to bring back on screen with focus on a mount at history entry `entry`: the last opened agent when its click happened on this entry, else null. */
export const agentToRestore = (memo: GanttMemory, entry: string): string | null =>
  memo.opened && entry !== '' && memo.opened.entry === entry ? memo.opened.agent : null
