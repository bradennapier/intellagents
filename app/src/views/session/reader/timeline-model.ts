import { z } from 'zod'
import { countOf } from '../plural'
import { formatNumber } from '../../../data/format'

/** The saved queries of the timeline rail (spec unified-explorer U13). Each takes `node`. */
export const TimelineQuery = {
  /** Compactions, Workflow calls, subagent starts, commits and tool errors, at most 400. */
  Events: 'session_events',
  /** One row per turn (a prompt and the work after it), with `texts=1` for the prompt and reply text. */
  Turns: 'session_turns',
  /** About 120 slices of neighbouring parts with counts per kind of work. */
  Activity: 'session_activity',
} as const
export type TimelineQuery = (typeof TimelineQuery)[keyof typeof TimelineQuery]

/** Slices of the activity lane (`session_activity.sql` `bins`) at most. */
export const ACTIVITY_BINS = 120
/** Parts per slice at least, so a short range does not draw one-part dots. */
export const MIN_PARTS_PER_BIN = 4

/**
 * The slice count for `parts` parts: {@link ACTIVITY_BINS}, fewer for short ranges.
 * <agent>The rail and the anatomy chart both call this with the tree node's `parts`, so their `session_activity` params, and so their query keys, match.</agent>
 */
export const binsFor = (parts: number): number =>
  Math.max(1, Math.min(ACTIVITY_BINS, Math.ceil(parts / MIN_PARTS_PER_BIN)))

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const count = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? 0)
const maybe = z
  .union([z.null(), z.coerce.number()])
  .optional()
  .transform((value) => value ?? null)
const strings = z
  .array(z.string())
  .nullish()
  .transform((values) => values ?? [])
const counts = z
  .array(z.coerce.number())
  .nullish()
  .transform((values) => values ?? [])
const maybes = z
  .array(z.union([z.null(), z.coerce.number()]))
  .nullish()
  .transform((values) => values ?? [])

/** `kind` values of `queries/session_events.sql`. */
export const EventKind = {
  /** Claude Code summarized the conversation. A purple line across the whole rail, the subagent column too, on top of every mark. */
  Compaction: 'compaction',
  /** An Agent or Task call: a bot icon in the subagent column ({@link agentColumn}), with a stem from the call to its result, in the agent type color. */
  Spawn: 'spawn',
  /**
   * A Workflow call: the launch or a resume of a Workflow run. A workflow icon in the subagent column, in the workflow color.
   * - A run with several calls (resumes) is one mark at its first call ({@link collapseRuns}); its stem runs to the last call's result.
   * - `text` is the launch summary from the call's result.
   */
  Workflow: 'workflow',
  /** A shell `git commit` or `gh pr create` with exit code 0: an amber diamond. */
  Commit: 'commit',
  /** A failed tool call: a red dot. Errors that would touch merge into one red bar. */
  Error: 'error',
} as const
export type EventKind = (typeof EventKind)[keyof typeof EventKind]

/** One row of `queries/session_events.sql`. */
export const eventRowSchema = z.object({
  kind: z.enum([EventKind.Compaction, EventKind.Spawn, EventKind.Workflow, EventKind.Commit, EventKind.Error]),
  n: z.coerce.number(),
  /** The n of the call's result: the end of a subagent run in this transcript. */
  end_n: count,
  ts: text,
  label: text,
  text,
  exit_code: maybe,
  tool_name: text,
  tool_call_id: text,
  total: count,
})
export type EventRow = z.infer<typeof eventRowSchema>

const activityFields = {
  tool_calls: count,
  reads: count,
  edits: count,
  runs: count,
  other_tools: count,
  thinking: count,
  talk: count,
}

/** One row of `queries/session_activity.sql`: a slice of neighbouring parts. */
export const binRowSchema = z.object({ bin: count, first_n: count, last_n: count, total: count, ...activityFields })
export type BinRow = z.infer<typeof binRowSchema>

/** One row of `queries/session_turns.sql`. */
export const turnRowSchema = z.object({
  turn: count,
  /** The prompt's part, else the turn's first part. The jump target. */
  n: count,
  first_n: count,
  last_n: count,
  total: count,
  ts: text,
  last_ts: text,
  /**
   * The time that the agent worked in the turn, in ms: the gaps between its parts, without each gap of 5 minutes or more that ends at a text from outside the agent.
   * - Null when the server's `session_turns.sql` has no such column yet. Then use the time from the prompt to the last part.
   */
  active_ms: maybe,
  /** The gaps of the turn that are not in `active_ms`, in ms: the session waited there, for example until a context handoff continued it. */
  idle_ms: count,
  ...activityFields,
  errors: count,
  spawn_ids: strings,
  fresh_tokens: count,
  files: strings,
  file_edits: counts,
  file_count: count,
  commands: strings,
  exit_codes: maybes,
  command_count: count,
  /** Empty unless the query ran with `texts=1`. */
  prompt: text,
  reply: text,
})
export type TurnRow = z.infer<typeof turnRowSchema>

/** The prompt and reply of one turn: the `texts=1` columns, loaded on the first hover. */
export interface TurnText {
  prompt: string
  reply: string
}

/** The counts of one slice or turn, as the queries return them. */
export type ActivityCounts = Pick<
  BinRow,
  'tool_calls' | 'reads' | 'edits' | 'runs' | 'other_tools' | 'thinking' | 'talk'
>

/**
 * The color groups of the activity lane. `timeline.css` paints each as `--tl-<value>`.
 * <agent>Three hues plus a neutral: the dataviz validator passes only the first three series hues on all pairs in both modes, and any two slices can be neighbours. Thinking, text and other tools share the neutral gray.</agent>
 */
export const Activity = {
  /** Read, Grep, Glob, web reads: `--series-1` blue, as the Read card. */
  Read: 'read',
  /** Edit, Write and patches: `--series-2` orange. */
  Edit: 'edit',
  /** Bash and the other shell tools: `--series-3` aqua, near the shell card's green. */
  Run: 'run',
  /** Thinking, prompts and replies, and every other tool: `--series-other` gray. */
  Quiet: 'quiet',
} as const
export type Activity = (typeof Activity)[keyof typeof Activity]

/** Fixed order of the groups in stacked bars and legends. */
export const ACTIVITY_ORDER: readonly Activity[] = [Activity.Read, Activity.Edit, Activity.Run, Activity.Quiet]

/** The color token of each activity group (dataviz validator: these three hues pass all pairs in light and dark; the neutral is the fold). */
export const ACTIVITY_COLOR: Readonly<Record<Activity, `--${string}`>> = {
  [Activity.Read]: '--series-1',
  [Activity.Edit]: '--series-2',
  [Activity.Run]: '--series-3',
  [Activity.Quiet]: '--series-other',
}

/** The key events of a node, on the rail and on the anatomy chart: a turn's prompt, then the {@link EventKind} values. */
export const MarkKind = {
  /** A user prompt, the start of a turn. */
  Turn: 'turn',
  ...EventKind,
} as const
export type MarkKind = (typeof MarkKind)[keyof typeof MarkKind]

/**
 * The legend text and color token of each mark kind: one source for the rail (`timeline.css` reads them as `--tl-<kind>`), the anatomy canvas and both legends (`TimelineCards.tsx` `MarkKey`).
 * <agent>
 * - The anatomy canvas reads these tokens with `getPropertyValue`, so each must be a plain color in `ui.css` or `session.css` (no `light-dark()`).
 * - A subagent takes its agent type color (`tree-model.ts` `agentTypeColor`). The spawn token is only the gray of its legend swatch.
 * - A Workflow run takes the workflow blue (`--type-workflow`, the tree drawer's run color), on every mark and swatch.
 * - The event colors (turn, compaction, commit, error) pass the dataviz normal-vision floor (15) on all pairs in light and dark. In dark, the brand cyan, the compaction purple and the commit amber sit above the dark lightness band on purpose: events are the loudest marks.
 * - Close pairs that only shape separates (U14 review): compaction purple and turn blue (deutan ΔE 3.8, light), commit amber and error red (deutan 4.4, light), commit amber and the general-purpose orange (normal 10.1, light), commit amber and the fork yellow (14.3), compaction purple and the claude-code-guide violet (14.9; protan 3.1, dark), workflow blue and the claude-code-guide violet (normal 10.5 light, 9.8 dark; deutan 4.5, protan 1.9). A workflow mark is an outlined badge with the workflow glyph, a subagent a filled badge with the bot glyph, so the last pair differs in fill and glyph. A compaction is a full-width line, a commit a diamond in the event lane, an error a dot or bar, a turn a lane segment, and a subagent a bot badge in its own column, so none of these pairs share a shape or a lane.
 * </agent>
 */
export const MARK_LOOK: Readonly<Record<MarkKind, { text: string; color: `--${string}` }>> = {
  [MarkKind.Turn]: { text: 'Each prompt starts a turn', color: '--accent' },
  /** Purple, the color of the compaction divider text (user steering). The transcript's compaction divider uses the same token. */
  [MarkKind.Compaction]: { text: 'Context compacted', color: '--mark-compact' },
  [MarkKind.Spawn]: { text: 'Subagent, colored by subagent type', color: '--mark-spawn' },
  /** The tree drawer's run color (`session.css` `--type-workflow`), a plain color for the anatomy canvas. */
  [MarkKind.Workflow]: { text: 'Workflow run', color: '--type-workflow' },
  /** Amber: never gray, so a commit does not read as a quiet mark, and apart from the compaction purple (dataviz normal-vision floor). */
  [MarkKind.Commit]: { text: 'Commit or pull request', color: '--mark-commit' },
  [MarkKind.Error]: { text: 'Tool error', color: '--mark-error' },
}

/** The rail's color custom properties from {@link ACTIVITY_COLOR} and {@link MARK_LOOK}, for its inline style. */
export function railColors(): Record<`--${string}`, string> {
  const colors: Record<`--${string}`, string> = {}
  for (const kind of ACTIVITY_ORDER) colors[`--tl-${kind}`] = `var(${ACTIVITY_COLOR[kind]})`
  for (const kind of Object.values(MarkKind)) colors[`--tl-${kind}`] = `var(${MARK_LOOK[kind].color})`
  return colors
}

/** The legend name and the count nouns of each group: `one` for a count of 1, `noun` for other counts (`countOf` in `views/session/plural.ts`). */
export const ACTIVITY_TEXT: Readonly<Record<Activity, { label: string; one: string; noun: string }>> = {
  [Activity.Read]: { label: 'Reading', one: 'read', noun: 'reads' },
  [Activity.Edit]: { label: 'Editing', one: 'edit', noun: 'edits' },
  [Activity.Run]: { label: 'Running', one: 'shell run', noun: 'shell runs' },
  [Activity.Quiet]: { label: 'Thinking, text and other tools', one: 'other part', noun: 'other parts' },
}

/** The count of each group. */
export function groupCounts(row: ActivityCounts): Record<Activity, number> {
  return {
    [Activity.Read]: row.reads,
    [Activity.Edit]: row.edits,
    [Activity.Run]: row.runs,
    [Activity.Quiet]: row.thinking + row.talk + row.other_tools,
  }
}

/** Ties go to the group earlier here: an edit says more about a slice than a read. */
const TIE_ORDER: readonly Activity[] = [Activity.Edit, Activity.Run, Activity.Read, Activity.Quiet]

/**
 * The color of a slice: the work group (read, edit, run) with the most tool calls; {@link Activity.Quiet} when the slice has none of those; null when nothing counted.
 * Thinking and text outnumber tool calls in most slices of a Claude session, so counting them would paint nearly every slice gray.
 */
export function dominantActivity(row: ActivityCounts): Activity | null {
  const groups = groupCounts(row)
  let best: Activity | null = null
  for (const kind of TIE_ORDER)
    if (kind !== Activity.Quiet && groups[kind] > 0 && (best === null || groups[kind] > groups[best])) best = kind
  return best ?? (groups[Activity.Quiet] > 0 ? Activity.Quiet : null)
}

/** The groups a turn card lists: the work groups with a count above 0, else the quiet group alone. */
function shownGroups(row: ActivityCounts): Activity[] {
  const groups = groupCounts(row)
  const work = ACTIVITY_ORDER.filter((kind) => kind !== Activity.Quiet && groups[kind] > 0)
  return work.length ? work : groups[Activity.Quiet] > 0 ? [Activity.Quiet] : []
}

/** The groups of a row, most first, at most `limit`. Thinking, text and other tools count only when the row has no reads, edits or shell runs. */
export function topActivities(row: ActivityCounts, limit: number): { kind: Activity; count: number }[] {
  const groups = groupCounts(row)
  return shownGroups(row)
    .map((kind) => ({ kind, count: groups[kind] }))
    .sort((a, b) => b.count - a.count || TIE_ORDER.indexOf(a.kind) - TIE_ORDER.indexOf(b.kind))
    .slice(0, limit)
}

/** The segments of a one-row stacked bar, in {@link ACTIVITY_ORDER}, over the same groups as {@link topActivities}. Empty when nothing counted. */
export function activityShares(row: ActivityCounts): { kind: Activity; share: number }[] {
  const groups = groupCounts(row)
  const shown = shownGroups(row)
  const sum = shown.reduce((total, kind) => total + groups[kind], 0)
  return sum ? shown.map((kind) => ({ kind, share: groups[kind] / sum })) : []
}

/**
 * A path cut in the middle to at most `max` characters, so the file name at the end always shows: `~/projects/a/…/reader/Timeline.tsx`.
 * Home folders become `~` first.
 */
export function middlePath(path: string, max: number): string {
  const short = path.replace(/^\/(home|Users)\/[^/]+/, '~')
  if (short.length <= max) return short
  const tail = short.slice(short.lastIndexOf('/', short.length - 2) + 1)
  if (tail.length >= max - 2) return `…${tail.slice(tail.length - max + 1)}`
  const head = short.slice(0, max - tail.length - 2)
  return `${head}…/${tail}`
}

/* ---------- Rail positions: part order, not clock time ---------- */

/** The parts that the rail maps, `from` to `to` inclusive. */
export interface RailRange {
  from: number
  to: number
}

/** What the rail maps. The reader starts with {@link RailScope.Session}. */
export const RailScope = {
  /** The whole node, parts 1 to the total: every page. */
  Session: 'session',
  /** Only the parts of the reader's loaded pages. */
  Loaded: 'loaded',
} as const
export type RailScope = (typeof RailScope)[keyof typeof RailScope]

/** The parts of the loaded pages `first` to `last` (zero-based), cut at the node's total. */
export const loadedRange = (first: number, last: number, pageSize: number, total: number): RailRange => ({
  from: Math.max(1, first * pageSize + 1),
  to: Math.max(1, Math.min(total, (last + 1) * pageSize)),
})

const span = (range: RailRange): number => Math.max(1, range.to - range.from + 1)
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/**
 * Part `n` owns the slot from `(n - from) / span` to `(n - from + 1) / span` of the rail. 25% down the rail is 25% through the mapped parts.
 * - {@link slotStart} places a mark.
 */
export const slotStart = (n: number, range: RailRange): number => clamp01((n - range.from) / span(range))
export const slotEnd = (n: number, range: RailRange): number => clamp01((n - range.from + 1) / span(range))

/** True when the part range `n0`–`n1` and the range `lo`–`hi` overlap. */
export const inRange = (n0: number, n1: number, lo: number, hi: number): boolean => n0 <= hi && n1 >= lo

/* ---------- Activity lane ---------- */

/** The bar length of a slice with no tool calls but other parts: thin, but visible. */
export const MIN_BAR = 0.15

export interface BinBar {
  bin: BinRow
  start: number
  size: number
  /** Bar length, 0 to 1 of the lane width: the slice's tool calls on the scale of {@link binBars}. */
  length: number
  kind: Activity | null
}

/**
 * The bars of the activity lane. Busy slices are long; slices without tool calls get {@link MIN_BAR}.
 * - The scale runs from the fewest tool calls of a slice (at most a third of the most) to the most. Slices hold about the same number of parts, so a scale from 0 would make every bar about the same length; the third keeps a 1-call slice of a short range from looking empty.
 */
export function binBars(bins: readonly BinRow[], range: RailRange): BinBar[] {
  const calls = bins.filter((bin) => bin.tool_calls > 0).map((bin) => bin.tool_calls)
  const most = calls.length ? Math.max(...calls) : 0
  const floor = calls.length ? Math.min(Math.min(...calls), Math.floor(most / 3)) : 0
  const spread = most - floor
  return bins.map((bin) => {
    const kind = dominantActivity(bin)
    const length =
      kind === null
        ? 0
        : bin.tool_calls > 0
          ? spread > 0
            ? MIN_BAR + (1 - MIN_BAR) * ((bin.tool_calls - floor) / spread)
            : 1
          : MIN_BAR
    return {
      bin,
      start: slotStart(bin.first_n, range),
      size: slotEnd(bin.last_n, range) - slotStart(bin.first_n, range),
      length,
      kind,
    }
  })
}

/** The one-line hint of a slice: its part range and every count above 0. */
export function binHint(bin: BinRow): string {
  const items = [
    [bin.reads, 'read', 'reads'],
    [bin.edits, 'edit', 'edits'],
    [bin.runs, 'shell run', 'shell runs'],
    [bin.thinking, 'thinking part', 'thinking parts'],
    [bin.talk, 'text part', 'text parts'],
    [bin.other_tools, 'other tool', 'other tools'],
  ] as const
  const listed = items.filter(([value]) => value > 0).map(([value, one, many]) => countOf(value, one, many))
  const range =
    bin.first_n === bin.last_n
      ? `Part ${formatNumber(bin.first_n)}`
      : `Parts ${formatNumber(bin.first_n)} to ${formatNumber(bin.last_n)}`
  return listed.length ? `${range}: ${listed.join(', ')}` : `${range}: tool results only`
}

/* ---------- Turn lane ---------- */

export interface TurnMark {
  /** Index in the turn list. */
  index: number
  row: TurnRow
  start: number
  size: number
  /** 0 to 1: the square root of the turn's tool calls against the busiest turn, so mid-size turns still read. */
  weight: number
  /** One of the biggest turns: it shows its number. */
  badge: boolean
}

/** How many of the biggest turns get a number badge: none under 4 turns, then 3 to 5. */
export const badgeCount = (turns: number): number => (turns < 4 ? 0 : turns < 20 ? 3 : turns < 60 ? 4 : 5)

/** The turns that overlap `range`, each clipped to it. Badges go to the biggest turns among them. */
export function turnMarks(turns: readonly TurnRow[], range: RailRange): TurnMark[] {
  const shown = turns
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => inRange(row.first_n, row.last_n, range.from, range.to))
  const busiest = Math.max(1, ...shown.map(({ row }) => row.tool_calls))
  const badged = new Set(
    shown
      .filter(({ row }) => row.tool_calls > 0)
      .sort((a, b) => b.row.tool_calls - a.row.tool_calls || a.index - b.index)
      .slice(0, badgeCount(shown.length))
      .map((item) => item.index),
  )
  return shown.map(({ row, index }) => {
    const start = slotStart(Math.max(row.first_n, range.from), range)
    return {
      index,
      row,
      start,
      size: slotEnd(Math.min(row.last_n, range.to), range) - start,
      weight: Math.sqrt(row.tool_calls / busiest),
      badge: badged.has(index),
    }
  })
}

/**
 * The turn that "previous prompt" (-1) or "next prompt" (1) goes to from part `ref`, or -1.
 * - Next: the first turn whose prompt is after `ref`. Previous: the last turn whose prompt is before `ref`.
 */
export function adjacentTurn(turns: readonly Pick<TurnRow, 'n'>[], ref: number, dir: 1 | -1): number {
  if (dir > 0) return turns.findIndex((turn) => turn.n > ref)
  return turns.findLastIndex((turn) => turn.n < ref)
}

/* ---------- Event lane ---------- */

export interface EventMark {
  /** Stable React key: the kind and the first n. */
  key: string
  /** Subagent and workflow runs are in the subagent column ({@link AgentMark}), never in the event lane. */
  kind: Exclude<EventKind, typeof EventKind.Spawn | typeof EventKind.Workflow>
  /** One event, or the events of a cluster in part order. */
  events: EventRow[]
  /** First and last part: the jump target and the lit range. */
  n: number
  last: number
  start: number
  end: number
}

/**
 * Errors and commits of one kind closer than this many pixels merge into one mark: the mark's size plus a 2 px gap, so two marks never touch.
 * - A merged error is one red bar over its range, with the count in its card (U14 steering).
 */
export const MERGE_GAP_PX: Readonly<Record<typeof EventKind.Error | typeof EventKind.Commit, number>> = {
  /** The dot is 5 px. */
  [EventKind.Error]: 7,
  /** The diamond is about 8 px tall. */
  [EventKind.Commit]: 10,
}

/**
 * A column for each interval, so overlapping intervals sit side by side.
 * - Greedy in start order: the first column that is free again, else a new one, else (past `max`) the column that frees first.
 * - Returns the column of each interval in input order, and the number of columns used.
 */
export function packColumns(
  intervals: readonly { a: number; b: number }[],
  max: number,
): { columns: number[]; used: number } {
  const order = intervals.map((_, index) => index).sort((x, y) => intervals[x]!.a - intervals[y]!.a || x - y)
  const ends: number[] = []
  const columns = new Array<number>(intervals.length).fill(0)
  for (const index of order) {
    const { a, b } = intervals[index]!
    let column = ends.findIndex((end) => end < a)
    if (column < 0 && ends.length < max) column = ends.length
    if (column < 0) column = ends.indexOf(Math.min(...ends))
    ends[column] = b
    columns[index] = column
  }
  return { columns, used: Math.max(1, ends.length) }
}

/**
 * Chains neighbouring items into clusters: an item starts a new cluster when it is at least `gap` past the previous item.
 * `items` must be sorted by `at`.
 */
export function chainClusters<T>(items: readonly T[], at: (item: T) => number, gap: number): T[][] {
  const clusters: T[][] = []
  let last = Number.NEGATIVE_INFINITY
  for (const item of items) {
    const y = at(item)
    if (clusters.length && y - last < gap) clusters.at(-1)!.push(item)
    else clusters.push([item])
    last = y
  }
  return clusters
}

/**
 * Groups items into clusters that start at least `gap` apart: an item starts a new cluster when it is at least `gap` past the first item of the current cluster.
 * - Unlike {@link chainClusters}, a long run of close items splits into several clusters, so each cluster can sit at its first item and never overlap the next one.
 * - `items` must be sorted by `at`.
 */
export function anchorClusters<T>(items: readonly T[], at: (item: T) => number, gap: number): T[][] {
  const clusters: T[][] = []
  let anchor = Number.NEGATIVE_INFINITY
  for (const item of items) {
    const y = at(item)
    if (clusters.length && y - anchor < gap) clusters.at(-1)!.push(item)
    else {
      clusters.push([item])
      anchor = y
    }
  }
  return clusters
}

/** The smallest hit area of a rail mark, in px (reader audit R13). */
export const HIT_MIN_PX = 24

/** A mark's box on the rail, in px from the top of the plot. */
export interface MarkBox {
  top: number
  bottom: number
}

/** How far a mark's hit area reaches past its box, in px, above (`up`) and below (`down`). */
export interface HitExtent {
  up: number
  down: number
}

/**
 * The hit area of each mark of one lane (review B, M4): the box grows to {@link HIT_MIN_PX} px, centered, but never past the middle of the gap to the neighbor mark.
 * - So the visible center of every mark hits that mark. Boxes that touch or overlap get no growth on that side, and the later one in the DOM takes the overlap.
 * - `boxes` can come in any order. The result has the same order.
 */
export function hitExtents(boxes: readonly MarkBox[], min = HIT_MIN_PX): HitExtent[] {
  const order = boxes.map((_, index) => index).sort((a, b) => boxes[a]!.top - boxes[b]!.top)
  const out: HitExtent[] = boxes.map(() => ({ up: 0, down: 0 }))
  order.forEach((index, rank) => {
    const box = boxes[index]!
    const want = Math.max(0, (min - (box.bottom - box.top)) / 2)
    const before = rank > 0 ? boxes[order[rank - 1]!]! : null
    const after = rank < order.length - 1 ? boxes[order[rank + 1]!]! : null
    const roomUp = before ? (box.top - before.bottom) / 2 : want
    const roomDown = after ? (after.top - box.bottom) / 2 : want
    out[index] = { up: Math.max(0, Math.min(want, roomUp)), down: Math.max(0, Math.min(want, roomDown)) }
  })
  return out
}

/**
 * The marks of the event lane that fall in `range`, sorted by part.
 * - Errors and commits closer than {@link MERGE_GAP_PX} on a rail of `trackPx` pixels merge, kind by kind; a dense run of errors becomes one red bar.
 * - Compactions are one mark each.
 * - Subagent and Workflow calls are not here: they go to the subagent column ({@link agentColumn}).
 */
export function eventMarks(all: readonly EventRow[], range: RailRange, trackPx: number): EventMark[] {
  const events = all.filter((event) => !isRunEvent(event) && inRange(event.n, event.n, range.from, range.to))
  const marks: EventMark[] = []
  for (const event of events) {
    if (event.kind === EventKind.Compaction)
      marks.push({
        key: `compaction-${event.n}`,
        kind: event.kind,
        events: [event],
        n: event.n,
        last: event.n,
        start: slotStart(event.n, range),
        end: slotEnd(event.n, range),
      })
  }
  for (const kind of [EventKind.Error, EventKind.Commit] as const) {
    const ofKind = events.filter((event) => event.kind === kind)
    for (const cluster of chainClusters(ofKind, (event) => slotStart(event.n, range) * trackPx, MERGE_GAP_PX[kind])) {
      const first = cluster[0]!
      const last = cluster.at(-1)!
      marks.push({
        key: `${kind}-${first.n}`,
        kind,
        events: cluster,
        n: first.n,
        last: last.n,
        start: slotStart(first.n, range),
        end: slotEnd(last.n, range),
      })
    }
  }
  return marks.sort((a, b) => a.n - b.n || a.key.localeCompare(b.key))
}

/**
 * The event of a merged mark nearest to a click at `fraction` (0 = top, 1 = bottom) of the mark's height, so a click on a long error bar lands near the pointer (U14 review).
 * - The mark spans its events' part range; the click maps linearly into it.
 */
export function nearestEvent(events: readonly EventRow[], fraction: number): EventRow {
  const first = events[0]!
  const last = events.at(-1)!
  const target = first.n + Math.min(1, Math.max(0, fraction)) * (last.n - first.n)
  let best = first
  for (const event of events) if (Math.abs(event.n - target) < Math.abs(best.n - target)) best = event
  return best
}

/* ---------- Subagent column ---------- */

/** True for an event of the subagent column: an Agent or Task call, or a Workflow call. */
export const isRunEvent = (event: Pick<EventRow, 'kind'>): boolean =>
  event.kind === EventKind.Spawn || event.kind === EventKind.Workflow

/**
 * The events with one Workflow call per run: the first call of each run, with `end_n` the latest result of all its calls.
 * - `runOf` names the run of a call (the tree's `spawnMap`: every call of a resumed run maps to the run). A call with no run keeps its own mark.
 * - Every other event passes unchanged, in its order.
 */
export function collapseRuns(events: readonly EventRow[], runOf: (callId: string) => string | undefined): EventRow[] {
  const byRun = new Map<string, EventRow[]>()
  for (const event of events) {
    const run = event.kind === EventKind.Workflow ? runOf(event.tool_call_id) : undefined
    if (run) byRun.set(run, [...(byRun.get(run) ?? []), event])
  }
  /** The first call of each run by its call id, with the run's latest result. */
  const firsts = new Map<string, EventRow>()
  for (const calls of byRun.values()) {
    const first = calls.reduce((a, b) => (b.n < a.n ? b : a))
    firsts.set(first.tool_call_id, { ...first, end_n: Math.max(...calls.map((call) => Math.max(call.n, call.end_n))) })
  }
  return events.flatMap((event) => {
    if (event.kind !== EventKind.Workflow || !runOf(event.tool_call_id)) return [event]
    const first = firsts.get(event.tool_call_id)
    return first ? [first] : []
  })
}

/**
 * The calls that a merged icon's card lists, at most `limit`, in part order: the first calls, but with the first subagent and the first Workflow call always in, when the icon holds both kinds.
 * - A card lists at most 3 items (spec "Hover card design rules"), and a merged card must name both kinds.
 */
export function listedRuns<T extends Pick<EventRow, 'kind' | 'n'>>(events: readonly T[], limit: number): T[] {
  const firstOf = (workflow: boolean) => events.find((event) => (event.kind === EventKind.Workflow) === workflow)
  const must = [firstOf(false), firstOf(true)].filter((event): event is T => Boolean(event))
  if (must.length < 2 || limit < 2) return events.slice(0, limit)
  const rest = events.filter((event) => !must.includes(event)).slice(0, limit - must.length)
  return [...must, ...rest].sort((a, b) => a.n - b.n)
}

/** An icon of the subagent column is this many pixels tall. Icons whose starts are closer than {@link AGENT_GAP_PX} merge into one icon with a count. */
export const AGENT_ICON_PX = 15
/** The icon, the 5 px that a merged icon's count badge hangs below it (`timeline.css` `.tl-agent-count`), and a 1 px gap. */
export const AGENT_GAP_PX = AGENT_ICON_PX + 6
/** Stems of parallel runs sit side by side in at most this many columns. */
export const MAX_STEM_COLUMNS = 4

/** One subagent or workflow run: a thin stem from its call to its result. */
export interface AgentStem {
  key: string
  /** The Agent call. */
  event: EventRow
  /** Rail fractions (0 = top) of the call and of its result. */
  start: number
  end: number
  /** The stem's column, 0 to `columns - 1` of {@link AgentColumn}. */
  column: number
}

/** One icon: one subagent or workflow run, or several whose icons would overlap, at the first one's start. */
export interface AgentMark {
  key: string
  /** The Agent, Task and Workflow calls in part order. */
  events: EventRow[]
  /** The first call: the jump target of a merged icon. */
  n: number
  /** The latest result of the group: with `n`, the lit range. */
  last: number
  /** Rail fraction (0 = top) of the icon's top. */
  start: number
}

/** The subagent column of the rail. */
export interface AgentColumn {
  marks: AgentMark[]
  stems: AgentStem[]
  /** Stem columns in use, 1 to {@link MAX_STEM_COLUMNS}. */
  columns: number
}

/**
 * The subagent column for the Agent, Task and Workflow calls of `all` that fall in `range`, on a rail of `trackPx` pixels. Collapse a run's calls first ({@link collapseRuns}).
 * - Each run gets a stem from its call to its result. Parallel runs take side-by-side columns ({@link packColumns}).
 * - Icons sit at the call. Starts closer than {@link AGENT_GAP_PX} merge into one icon ({@link anchorClusters}), so icons never overlap.
 */
export function agentColumn(all: readonly EventRow[], range: RailRange, trackPx: number): AgentColumn {
  const spawns = all
    .filter((event) => isRunEvent(event) && inRange(event.n, Math.max(event.n, event.end_n), range.from, range.to))
    .sort((a, b) => a.n - b.n)
  const packed = packColumns(
    spawns.map((event) => ({ a: event.n, b: Math.max(event.n, event.end_n) })),
    MAX_STEM_COLUMNS,
  )
  const stems = spawns.map((event, index) => {
    const last = Math.max(event.n, event.end_n)
    return {
      key: `${event.n}-${event.tool_call_id}`,
      event,
      start: slotStart(Math.max(event.n, range.from), range),
      end: slotEnd(Math.min(last, range.to), range),
      column: packed.columns[index]!,
    }
  })
  const marks = anchorClusters(
    spawns,
    (event) => slotStart(Math.max(event.n, range.from), range) * trackPx,
    AGENT_GAP_PX,
  ).map((group) => {
    const first = group[0]!
    return {
      key: `agent-${first.n}-${first.tool_call_id}`,
      events: group,
      n: first.n,
      last: Math.max(...group.map((event) => Math.max(event.n, event.end_n))),
      start: slotStart(Math.max(first.n, range.from), range),
    }
  })
  return { marks, stems, columns: packed.used }
}

/* ---------- Keyboard ---------- */

/** A tab stop of the rail: a turn, an event mark or a subagent icon. */
export type RailStop =
  | { lane: typeof RailLane.Turn; mark: TurnMark }
  | { lane: typeof RailLane.Event; mark: EventMark }
  | { lane: typeof RailLane.Agent; mark: AgentMark }

/** The lanes with marks that take focus, in their order at the same part. The activity lane is pointer only. */
export const RailLane = {
  Turn: 'turn',
  Event: 'event',
  Agent: 'agent',
} as const
export type RailLane = (typeof RailLane)[keyof typeof RailLane]

const LANE_ORDER: readonly RailLane[] = [RailLane.Turn, RailLane.Event, RailLane.Agent]

/**
 * Turns, event marks and subagent icons in one list, in part order; at the same part, turns, then events, then subagents.
 * <agent>The rail renders its marks in this order, because `focusgroup` moves focus in DOM order: Up and Down then walk down the session.</agent>
 */
export function railStops(
  turns: readonly TurnMark[],
  events: readonly EventMark[],
  agents: readonly AgentMark[] = [],
): RailStop[] {
  const stops: RailStop[] = [
    ...turns.map((mark) => ({ lane: RailLane.Turn, mark }) as const),
    ...events.map((mark) => ({ lane: RailLane.Event, mark }) as const),
    ...agents.map((mark) => ({ lane: RailLane.Agent, mark }) as const),
  ]
  const nOf = (stop: RailStop) => (stop.lane === RailLane.Turn ? stop.mark.row.n : stop.mark.n)
  return stops.sort((a, b) => nOf(a) - nOf(b) || LANE_ORDER.indexOf(a.lane) - LANE_ORDER.indexOf(b.lane))
}

/* ---------- Timeline sheet: the rail as a list on touch ---------- */

/** The kinds of row of the timeline sheet (`TimelineSheet.tsx`). */
export const ListRowKind = {
  /** One turn: its number, time, prompt start and counts. A tap jumps to its prompt. */
  Turn: 'turn',
  /** A compaction: a divider between the turns. A tap jumps to it. */
  Compaction: 'compaction',
} as const
export type ListRowKind = (typeof ListRowKind)[keyof typeof ListRowKind]

/** One row of the timeline sheet, from the same turns and events as the rail. */
export type ListRow =
  | {
      kind: typeof ListRowKind.Turn
      /** The turn's index in the node's turn list, the key of its card. */
      index: number
      row: TurnRow
      /** Commits and pull requests in the turn's parts. */
      commits: number
      /** Subagents (Agent or Task calls) started in the turn's parts. */
      subagents: number
      /** Workflow runs started in the turn's parts. Give events with one call per run ({@link collapseRuns}). */
      workflows: number
    }
  | { kind: typeof ListRowKind.Compaction; event: EventRow }

/**
 * The rows of the timeline sheet: the turns in `range` in part order, with each compaction in `range` as a divider before the first turn that starts after it.
 * - A compaction inside a turn therefore follows that turn.
 * - `events` must hold one Workflow call per run ({@link collapseRuns}), so a resumed run counts once.
 */
export function listRows(turns: readonly TurnRow[], events: readonly EventRow[], range: RailRange): ListRow[] {
  const compactions = events
    .filter((event) => event.kind === EventKind.Compaction && event.n >= range.from && event.n <= range.to)
    .sort((a, b) => a.n - b.n)
  const within = (event: EventRow, row: TurnRow) => event.n >= row.first_n && event.n <= row.last_n
  const rows: ListRow[] = []
  let next = 0
  turns.forEach((row, index) => {
    if (!inRange(row.first_n, row.last_n, range.from, range.to)) return
    while (next < compactions.length && compactions[next]!.n < row.n)
      rows.push({ kind: ListRowKind.Compaction, event: compactions[next++]! })
    rows.push({
      kind: ListRowKind.Turn,
      index,
      row,
      commits: events.filter((event) => event.kind === EventKind.Commit && within(event, row)).length,
      subagents: events.filter((event) => event.kind === EventKind.Spawn && within(event, row)).length,
      workflows: events.filter((event) => event.kind === EventKind.Workflow && within(event, row)).length,
    })
  })
  while (next < compactions.length) rows.push({ kind: ListRowKind.Compaction, event: compactions[next++]! })
  return rows
}
