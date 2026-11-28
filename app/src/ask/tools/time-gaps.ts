/**
 * @packageDocumentation
 * Gaps in a time line or area chart: a bucket with no row breaks the line, so the chart never draws a straight ramp across a time with no data.
 * - A gap is one datum with `y: NaN` after a point whose next point in the same series is more than 1.5 steps later. TanStack `lineY` and `areaY` start a new segment at a y that is not finite (`@tanstack/charts` `line.js`, `area.js`).
 * - Zero is not the gap value: a 0 is wrong for an average, a ratio or a percentile. A count widget can fill its own zeros in SQL (`WITH FILL`, `shared/dashboard.ts` `TIME_FILL_SQL`).
 *
 * <agent>`ResultChart` applies this only when its caller passes `gapStepMs` (dashboard widgets do, `views/dashboards/model.ts` `widgetGapStep`). Ask charts join every point.</agent>
 */

/**
 * A step is a grid step when a gap is this close to a whole multiple of it, in milliseconds.
 */
const GRID_TOLERANCE_MS = 1

/**
 * The bucket step of `times`, in milliseconds: the smallest gap between two distinct times, when every gap is a whole multiple of it.
 * - Null for fewer than three distinct times, or for times that are not on one grid (calendar months, events at any time).
 */
export function gridStep(times: readonly number[]): number | null {
  const distinct = [...new Set(times.filter(Number.isFinite))].sort((a, b) => a - b)
  if (distinct.length < 3) return null
  const gaps = distinct.slice(1).map((time, index) => time - (distinct[index] as number))
  const step = Math.min(...gaps)
  if (!(step > 0)) return null
  return gaps.every((gap) => isMultiple(gap, step)) ? step : null
}

/**
 * True when `gap` is a whole multiple of `step`, within {@link GRID_TOLERANCE_MS}.
 */
export function isMultiple(gap: number, step: number): boolean {
  const rest = gap % step
  return rest <= GRID_TOLERANCE_MS || step - rest <= GRID_TOLERANCE_MS
}

/**
 * The fields of a chart datum that the gap check reads.
 */
interface TimePoint {
  key: string
  /**
   * Epoch milliseconds.
   */
  xn: number
  y: number
  series: string
}

/**
 * `sorted` (by `xn`) with one gap datum (`y: NaN`, one step after the point) after each point whose next point in its series is more than 1.5 × `stepMs` later. Returned sorted by `xn`.
 */
export function withGaps<T extends TimePoint>(sorted: readonly T[], stepMs: number): T[] {
  if (!(stepMs > 0)) return [...sorted]
  const last = new Map<string, T>()
  const gaps: T[] = []
  for (const point of sorted) {
    const before = last.get(point.series)
    if (before && point.xn - before.xn > stepMs * 1.5)
      gaps.push({ ...before, key: `${before.key}:gap`, xn: before.xn + stepMs, y: Number.NaN })
    last.set(point.series, point)
  }
  if (gaps.length === 0) return [...sorted]
  return [...sorted, ...gaps].sort((a, b) => a.xn - b.xn)
}

/**
 * The points that stand alone between two gaps or the chart edges. A line segment of one point draws nothing, so the chart shows these as dots.
 */
export function lonePoints<T extends TimePoint>(gapped: readonly T[]): T[] {
  const bySeries = new Map<string, T[]>()
  for (const point of gapped) bySeries.set(point.series, [...(bySeries.get(point.series) ?? []), point])
  const lone: T[] = []
  for (const points of bySeries.values()) {
    points.forEach((point, index) => {
      if (!Number.isFinite(point.y)) return
      const previous = points[index - 1]
      const next = points[index + 1]
      if ((!previous || !Number.isFinite(previous.y)) && (!next || !Number.isFinite(next.y))) lone.push(point)
    })
  }
  return lone
}
