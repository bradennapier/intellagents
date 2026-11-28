/**
 * @packageDocumentation Measure, label, move and summarize the visible part of a session timeline (the session tree drawer, `SessionTree.tsx`).
 * <agent>Pure functions only: the drawer and `TreeTimeControls.tsx` call them, `tree-time-window.test.ts` covers them. A "window" is the visible time range, a "full" span is the whole tree.</agent>
 */

import { z } from 'zod'
import { parseTime } from '../../data/format'
import { type BarPosition, type Span, spanPosition, TickAlign, type TreeNode } from './tree-model'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

const NICE_STEPS = [
  1,
  2,
  5,
  10,
  20,
  50,
  100,
  200,
  500,
  SECOND,
  2 * SECOND,
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  WEEK,
  2 * WEEK,
  4 * WEEK,
] as const

function validSpan({ start, end }: Span): boolean {
  return Number.isFinite(start) && Number.isFinite(end - start) && end >= start
}

/** Durations use half-open bounds. A true point can still appear on either edge of the window. */
export function windowBarPosition(interval: Span, window: Span): BarPosition | null {
  if (!validSpan(interval) || !validSpan(window)) return null
  if (interval.start === interval.end) {
    if (interval.start < window.start || interval.start > window.end) return null
    return window.start === window.end ? { left: 0, width: 0 } : spanPosition(interval, window)
  }

  const start = Math.max(interval.start, window.start)
  const end = Math.min(interval.end, window.end)
  return start < end ? spanPosition({ start, end }, window) : null
}

/** Slide the window at either edge so it keeps its width. A zoomed view uses whole milliseconds. */
export function fitTimeWindow(full: Span, center: number, widthMs: number): Span {
  if (!validSpan(full)) {
    const start = Number.isFinite(full.start) ? Math.floor(full.start) : 0
    return { start, end: start }
  }

  const first = Math.ceil(full.start)
  const last = Math.floor(full.end)
  const total = last - first
  if (total <= 0) return { ...full }

  const width = Number.isFinite(widthMs) ? Math.min(total, Math.max(1, Math.floor(widthMs))) : total
  const midpoint = Number.isFinite(center) ? center : first + total / 2
  const start = Math.max(first, Math.min(last - width, Math.floor(midpoint - width / 2)))
  return { start, end: start + width }
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')

/** Keep milliseconds in labels when adjacent ticks are less than a second apart. */
export function elapsedLabel(ms: number): string {
  if (!Number.isFinite(ms)) return '—'

  const elapsed = Math.floor(Math.abs(ms))
  const sign = ms < 0 && elapsed > 0 ? '−' : ''
  if (elapsed < SECOND) return `${sign}${elapsed}ms`

  const days = Math.floor(elapsed / DAY)
  const hours = Math.floor(elapsed / HOUR) % 24
  const minutes = Math.floor(elapsed / MINUTE) % 60
  const seconds = Math.floor(elapsed / SECOND) % 60
  const fraction = elapsed % SECOND
  if (elapsed % DAY === 0) return `${sign}${days}d`
  if (days === 0 && elapsed % HOUR === 0) return `${sign}${hours}h`
  if (hours === 0 && days === 0) {
    const minuteLabel = minutes > 0 ? `${minutes}m` : ''
    const secondLabel =
      fraction === 0 ? String(seconds) : `${seconds}.${String(fraction).padStart(3, '0').replace(/0+$/, '')}`
    return seconds === 0 && fraction === 0 ? `${sign}${minuteLabel}` : `${sign}${minuteLabel}${secondLabel}s`
  }

  const clock = `${days > 0 ? twoDigits(hours) : hours}:${twoDigits(minutes)}:${twoDigits(seconds)}`
  const decimal = fraction > 0 ? `.${String(fraction).padStart(3, '0')}` : ''
  return `${sign}${days > 0 ? `${days}d ` : ''}${clock}${decimal}`
}

interface RulerTick {
  at: number
  label: string
  align: TickAlign
}

const LABEL_GAP = 8
// Leave a little more room than the trace's tabular digits need at its normal font size.
const labelWidth = (label: string): number => label.length * 8

/** Reserve room for the end label and space the grid by elapsed time from the recording's start. */
export function timeRuler(
  full: Span,
  window: Span,
  plotPx: number,
): { ticks: RulerTick[]; step: number; offset: number } {
  const ticks: RulerTick[] = []
  if (!validSpan(full) || !validSpan(window)) return { ticks, step: 100, offset: 0 }

  const start = window.start - full.start
  const end = window.end - full.start
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ticks, step: 100, offset: 0 }
  const duration = window.end - window.start
  const startLabel = start === 0 ? '0' : elapsedLabel(start)
  const endLabel = elapsedLabel(end)
  if (duration < 1 || startLabel === endLabel) {
    return { ticks: [{ at: 0, label: startLabel, align: TickAlign.Start }], step: 100, offset: 0 }
  }

  const width = Number.isFinite(plotPx) ? Math.max(0, plotPx) : 0
  const startWidth = labelWidth(startLabel)
  const endWidth = labelWidth(endLabel)
  const showStart = width >= startWidth + endWidth + LABEL_GAP
  if (showStart) ticks.push({ at: 0, label: startLabel, align: TickAlign.Start })

  const spacing = Math.max(84, startWidth + LABEL_GAP, endWidth + LABEL_GAP)
  const stepTarget = duration / Math.max(1, Math.min(12, Math.floor(width / spacing)))
  const stepWeeks = Math.ceil(stepTarget / WEEK) * WEEK
  const step =
    NICE_STEPS.find((candidate) => candidate >= stepTarget) ?? (Number.isFinite(stepWeeks) ? stepWeeks : duration)
  const remainder = start % step
  const offset = remainder > 0 ? step - remainder : -remainder
  const rightLimit = width - endWidth - LABEL_GAP
  let leftLimit = showStart ? startWidth + LABEL_GAP : 0

  for (let fromStart = offset || step; fromStart < duration; fromStart += step) {
    const at = (fromStart / duration) * 100
    const label = elapsedLabel(start + fromStart)
    const center = (at / 100) * width
    const half = labelWidth(label) / 2
    if (center - half < leftLimit || center + half > rightLimit) continue
    ticks.push({ at, label, align: TickAlign.Center })
    leftLimit = center + half + LABEL_GAP
  }
  ticks.push({ at: 100, label: endLabel, align: TickAlign.End })

  return { ticks, step: (step / duration) * 100, offset: offset === 0 ? 0 : (offset / duration) * 100 }
}

/** Each run adds a range of bins. A prefix sum counts overlaps without visiting each run in each bin. */
export function activityBuckets(nodes: readonly TreeNode[], full: Span, count: number): number[] {
  const bucketCount = Math.floor(count)
  if (!Number.isFinite(bucketCount) || bucketCount < 1 || bucketCount >= 2 ** 32) return []

  const buckets = Array<number>(bucketCount).fill(0)
  if (!validSpan(full)) return buckets

  const duration = full.end - full.start
  const bucketAt = (time: number): number => {
    const offset = time - full.start
    // Multiply first so a fractional bucket width still gives an exact integer at a shared boundary.
    const scaled = offset * bucketCount
    return Number.isFinite(scaled) ? scaled / duration : (offset / duration) * bucketCount
  }

  for (const node of nodes) {
    if (!node.tree_parent) continue
    const interval = { start: parseTime(node.first_ts), end: parseTime(node.last_ts) }
    if (!validSpan(interval)) continue

    let first: number
    let limit: number
    if (interval.start === interval.end) {
      if (interval.start < full.start || interval.start > full.end) continue
      first = duration === 0 ? 0 : Math.min(bucketCount - 1, Math.floor(bucketAt(interval.start)))
      limit = first + 1
    } else {
      const start = Math.max(interval.start, full.start)
      const end = Math.min(interval.end, full.end)
      if (start >= end) continue
      first = Math.min(bucketCount - 1, Math.floor(bucketAt(start)))
      limit = Math.min(bucketCount, Math.ceil(bucketAt(end)))
    }
    buckets[first] = (buckets[first] ?? 0) + 1
    if (limit < bucketCount) buckets[limit] = (buckets[limit] ?? 0) - 1
  }

  let active = 0
  for (let index = 0; index < bucketCount; index++) {
    active += buckets[index] ?? 0
    buckets[index] = active
  }
  return buckets
}

/** The shortest visible time range, in milliseconds. The chart does not zoom in further. */
export const MIN_WINDOW_MS = 50

/** The visible range is the whole tree when each edge is less than this many milliseconds from the tree's edge. */
const FULL_TOLERANCE_MS = 1

/** True when `window` shows the whole of `full`, so the URL needs no range. */
export function isFullWindow(full: Span, window: Span): boolean {
  return Math.abs(window.start - full.start) < FULL_TOLERANCE_MS && Math.abs(window.end - full.end) < FULL_TOLERANCE_MS
}

/**
 * A range of `width` milliseconds that starts at `start`, moved inside `full` without a change of width.
 * - The width is at least {@link MIN_WINDOW_MS} and at most the whole tree.
 */
export function placeWindow(full: Span, start: number, width: number): Span {
  if (!validSpan(full)) return { ...full }
  const total = full.end - full.start
  const size = Math.min(total, Math.max(Math.min(MIN_WINDOW_MS, total), Number.isFinite(width) ? width : total))
  const first = Math.min(full.end - size, Math.max(full.start, Number.isFinite(start) ? start : full.start))
  return { start: first, end: first + size }
}

/**
 * Zooms by `factor` around the time `anchor`: below 1 zooms in, above 1 zooms out.
 * - The anchor keeps its place on the screen, as in the Chrome DevTools Performance panel. An anchor outside the range counts as the nearest edge.
 */
export function zoomWindow(full: Span, window: Span, anchor: number, factor: number): Span {
  if (!validSpan(full) || !validSpan(window) || !(factor > 0)) return window
  const width = window.end - window.start
  const total = full.end - full.start
  const next = Math.min(total, Math.max(Math.min(MIN_WINDOW_MS, total), width * factor))
  const at = Math.min(window.end, Math.max(window.start, Number.isFinite(anchor) ? anchor : window.start + width / 2))
  const ratio = width > 0 ? (at - window.start) / width : 0.5
  return placeWindow(full, at - ratio * next, next)
}

/** Moves the range by `deltaMs` (negative: earlier) and keeps its width. */
export function panWindow(full: Span, window: Span, deltaMs: number): Span {
  return placeWindow(full, window.start + (Number.isFinite(deltaMs) ? deltaMs : 0), window.end - window.start)
}

/**
 * The range between two times in either order, cut to `full`. A range shorter than {@link MIN_WINDOW_MS} grows around its middle.
 * - For the overview's drag selection and the URL's `tfrom` and `tto`.
 */
export function windowFromEdges(full: Span, a: number, b: number): Span {
  if (!validSpan(full)) return { ...full }
  const start = Math.max(full.start, Math.min(a, b))
  const end = Math.min(full.end, Math.max(a, b))
  const width = end - start
  if (width >= Math.min(MIN_WINDOW_MS, full.end - full.start)) return { start, end }
  return placeWindow(full, start + width / 2 - MIN_WINDOW_MS / 2, MIN_WINDOW_MS)
}

/** The range of the URL params `tfrom` and `tto` (milliseconds after the start of the tree). Null when either is missing: the whole tree. */
export function windowFromOffsets(full: Span, from: number | undefined, to: number | undefined): Span | null {
  if (from === undefined || to === undefined || !validSpan(full)) return null
  const window = windowFromEdges(full, full.start + from, full.start + to)
  return isFullWindow(full, window) ? null : window
}

/** The URL params of a range: whole milliseconds after the start of the tree. Null for the whole tree. */
export function windowOffsets(full: Span, window: Span): { from: number; to: number } | null {
  if (!validSpan(full) || !validSpan(window) || isFullWindow(full, window)) return null
  return { from: Math.round(window.start - full.start), to: Math.round(window.end - full.start) }
}

/** Bucket lengths of `session_tree_activity.sql`, from 1 second to 1 day. */
const ACTIVITY_STEPS = [
  SECOND,
  2 * SECOND,
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
] as const

/** About this many buckets cover the whole tree. With 231 nodes over 5 days, 5-minute buckets gave 3,028 rows; the server cuts at 10,000. */
const ACTIVITY_BUCKETS = 1_500

/**
 * The bucket length for `session_tree_activity.sql`: the first step of {@link ACTIVITY_STEPS} that gives at most {@link ACTIVITY_BUCKETS} buckets, times `coarser`.
 * - `coarser` grows when the server cut the result at its row limit (`SessionTree.tsx`).
 */
export function activityStep(spanMs: number, coarser = 1): number {
  const target = Number.isFinite(spanMs) && spanMs > 0 ? spanMs / ACTIVITY_BUCKETS : SECOND
  const step = ACTIVITY_STEPS.find((candidate) => candidate >= target) ?? Math.ceil(target / DAY) * DAY
  return step * Math.max(1, Math.floor(coarser))
}

const activityCount = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? 0)

/** One row of `queries/session_tree_activity.sql`: one node's activity in one bucket. */
export const activityRowSchema = z.object({
  session_id: z.string(),
  /** The start of the bucket in Unix milliseconds. */
  bucket_ms: z.coerce.number(),
  tool_calls: activityCount,
  tool_errors: activityCount,
  fresh_tokens: activityCount,
  cache_read_tokens: activityCount,
})
export type ActivityRow = z.infer<typeof activityRowSchema>

/** Tool calls, tool errors, fresh tokens and cache reads in a time range. */
export interface RangeTotals {
  toolCalls: number
  toolErrors: number
  /** Uncached input, cache write and output tokens. */
  freshTokens: number
  /** Cache read tokens: the earlier context that each request read again from the prompt cache. */
  cacheReadTokens: number
  /**
   * True when a bucket crosses an edge of the range, so its counts were split by time.
   * - The numbers are then estimates within one bucket at each edge.
   */
  estimated: boolean
}

/**
 * The share of one bucket that falls in `window`.
 * - The bucket is first cut to `full`: the first and last buckets start before or end after the tree, and with the whole tree visible every share must be 1.
 */
function bucketShare(start: number, step: number, full: Span, window: Span): number {
  const first = Math.max(start, full.start)
  const last = Math.min(start + step, full.end)
  if (last <= first) return first >= window.start && first <= window.end ? 1 : 0
  const overlap = Math.min(last, window.end) - Math.max(first, window.start)
  return overlap <= 0 ? 0 : Math.min(1, overlap / (last - first))
}

/** Sums the activity rows in `window`. Optional `ids` limits the sum to those nodes. */
export function rangeTotals(
  rows: readonly ActivityRow[],
  step: number,
  full: Span,
  window: Span,
  ids?: ReadonlySet<string>,
): RangeTotals {
  const totals: RangeTotals = { toolCalls: 0, toolErrors: 0, freshTokens: 0, cacheReadTokens: 0, estimated: false }
  if (!validSpan(full) || !validSpan(window) || !(step > 0)) return totals
  for (const row of rows) {
    if (ids && !ids.has(row.session_id)) continue
    const share = bucketShare(row.bucket_ms, step, full, window)
    if (share === 0) continue
    if (share < 1) totals.estimated = true
    totals.toolCalls += row.tool_calls * share
    totals.toolErrors += row.tool_errors * share
    totals.freshTokens += row.fresh_tokens * share
    totals.cacheReadTokens += row.cache_read_tokens * share
  }
  return {
    ...totals,
    toolCalls: Math.round(totals.toolCalls),
    toolErrors: Math.round(totals.toolErrors),
    freshTokens: Math.round(totals.freshTokens),
    cacheReadTokens: Math.round(totals.cacheReadTokens),
  }
}

/**
 * Tool calls, tool errors, fresh tokens and cache reads in `window` from the node totals alone: each node's totals times the share of its run in the range.
 * - The fallback while `session_tree_activity.sql` loads or after it fails. Always an estimate.
 */
export function estimateRangeTotals(nodes: readonly TreeNode[], window: Span): RangeTotals {
  const totals: RangeTotals = { toolCalls: 0, toolErrors: 0, freshTokens: 0, cacheReadTokens: 0, estimated: true }
  if (!validSpan(window)) return totals
  for (const node of nodes) {
    const start = parseTime(node.first_ts)
    const end = parseTime(node.last_ts)
    if (!validSpan({ start, end })) continue
    const share =
      end === start
        ? start >= window.start && start <= window.end
          ? 1
          : 0
        : Math.max(0, Math.min(end, window.end) - Math.max(start, window.start)) / (end - start)
    totals.toolCalls += node.tool_calls * share
    totals.toolErrors += node.tool_errors * share
    totals.freshTokens += node.fresh_tokens * share
    totals.cacheReadTokens += node.cache_read_tokens * share
  }
  return {
    ...totals,
    toolCalls: Math.round(totals.toolCalls),
    toolErrors: Math.round(totals.toolErrors),
    freshTokens: Math.round(totals.freshTokens),
    cacheReadTokens: Math.round(totals.cacheReadTokens),
  }
}

/** The agents that ran in a range. */
export interface RangeAgents {
  /** Nodes below the top whose run overlaps the range. */
  active: number
  /** The most nodes below the top that ran at the same moment in the range. */
  peak: number
}

/** The length that a run with one recorded instant gets in {@link rangeAgents}, so it overlaps the runs around it. */
const POINT_RUN_MS = 1e-6

/**
 * Counts the nodes below the top that ran in `window`, and the most at the same moment (a sweep over the run edges).
 * - An end sorts before a start at the same time: a run that ends when another starts does not overlap it.
 */
export function rangeAgents(nodes: readonly TreeNode[], window: Span): RangeAgents {
  if (!validSpan(window)) return { active: 0, peak: 0 }
  const edges: [number, number][] = []
  let active = 0
  for (const node of nodes) {
    if (!node.tree_parent) continue
    const start = parseTime(node.first_ts)
    const end = parseTime(node.last_ts)
    if (!validSpan({ start, end })) continue
    const first = Math.max(start, window.start)
    const last = Math.min(end, window.end)
    if (end === start ? start < window.start || start > window.end : first >= last) continue
    active++
    edges.push([first, 1], [last > first ? last : first + POINT_RUN_MS, -1])
  }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let running = 0
  let peak = 0
  for (const [, delta] of edges) {
    running += delta
    peak = Math.max(peak, running)
  }
  return { active, peak: Math.max(peak, active > 0 ? 1 : 0) }
}

/** Activity of the whole tree in equal bins, for the overview strip. */
export interface ActivityBins {
  toolCalls: number[]
  toolErrors: number[]
  freshTokens: number[]
}

/** Puts each activity row in the bin of the middle of its bucket (cut to `full`). */
export function binActivity(rows: readonly ActivityRow[], step: number, full: Span, count: number): ActivityBins {
  const size = Math.max(0, Math.floor(count))
  const bins: ActivityBins = {
    toolCalls: Array<number>(size).fill(0),
    toolErrors: Array<number>(size).fill(0),
    freshTokens: Array<number>(size).fill(0),
  }
  if (!validSpan(full) || size === 0) return bins
  const total = full.end - full.start
  for (const row of rows) {
    const first = Math.max(row.bucket_ms, full.start)
    const last = Math.min(row.bucket_ms + step, full.end)
    const middle = (first + Math.max(first, last)) / 2
    const index = total === 0 ? 0 : Math.min(size - 1, Math.max(0, Math.floor(((middle - full.start) / total) * size)))
    bins.toolCalls[index] = (bins.toolCalls[index] ?? 0) + row.tool_calls
    bins.toolErrors[index] = (bins.toolErrors[index] ?? 0) + row.tool_errors
    bins.freshTokens[index] = (bins.freshTokens[index] ?? 0) + row.fresh_tokens
  }
  return bins
}

/** The times of one node's buckets with tool errors, for the error marks on its track. */
export function errorTimes(rows: readonly ActivityRow[], step: number): Map<string, number[]> {
  const byNode = new Map<string, number[]>()
  for (const row of rows) {
    if (row.tool_errors <= 0) continue
    const times = byNode.get(row.session_id) ?? []
    times.push(row.bucket_ms + step / 2)
    byNode.set(row.session_id, times)
  }
  return byNode
}

/**
 * The error times of each family: the node's own and those of all its descendants, sorted, each bucket once.
 * - Only nodes with children get an entry. A closed family row draws these marks, so the errors of its hidden child sessions stay visible.
 * - Two nodes with errors in one bucket share one time ({@link errorTimes} puts every mark at the middle of its bucket), so a `Set` removes the copies.
 */
export function familyErrorTimes(
  root: TreeNode,
  children: ReadonlyMap<string, readonly TreeNode[]>,
  byNode: ReadonlyMap<string, readonly number[]>,
): Map<string, number[]> {
  const families = new Map<string, number[]>()
  const visit = (node: TreeNode): readonly number[] => {
    const own = byNode.get(node.session_id) ?? []
    const kids = children.get(node.session_id) ?? []
    if (kids.length === 0) return own
    const times = [...new Set([...own, ...kids.flatMap(visit)])].sort((a, b) => a - b)
    families.set(node.session_id, times)
    return times
  }
  visit(root)
  return families
}

/**
 * A short duration for a narrow column: "36s", "5m 29s", "2h 17m", "5d 4h". Below one second: "0.4s".
 * - The rows use it beside the name. The pane and the bar labels use the longer `formatTraceDuration`.
 */
export function compactDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < SECOND) return `${(ms / SECOND).toFixed(1).replace(/\.0$/, '')}s`
  const seconds = Math.round(ms / SECOND)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`
}
