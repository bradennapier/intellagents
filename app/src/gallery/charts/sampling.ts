/**
 * Min-max sampling: splits the x range into `bins` equal ranges and keeps, in each, the point with the smallest y and the point with the largest y.
 * - The drawn envelope stays the same: the top edge (the main context) and the bottom edge (small side requests) of every range survive, so a scatter keeps its reading with at most `2 × bins` marks.
 * - Inputs with at most `2 × bins` points come back unchanged. The output is in x order.
 */
export function minMaxSample<T>(
  points: readonly T[],
  x: (point: T) => number,
  y: (point: T) => number,
  bins: number,
): T[] {
  if (points.length <= bins * 2) return [...points].sort((a, b) => x(a) - x(b))
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const point of points) {
    low = Math.min(low, x(point))
    high = Math.max(high, x(point))
  }
  const width = (high - low) / bins || 1
  const smallest: (T | undefined)[] = new Array(bins)
  const largest: (T | undefined)[] = new Array(bins)
  for (const point of points) {
    const bin = Math.min(bins - 1, Math.floor((x(point) - low) / width))
    const min = smallest[bin]
    const max = largest[bin]
    if (min === undefined || y(point) < y(min)) smallest[bin] = point
    if (max === undefined || y(point) > y(max)) largest[bin] = point
  }
  const kept = new Set<T>()
  for (let bin = 0; bin < bins; bin += 1) {
    const min = smallest[bin]
    const max = largest[bin]
    if (min !== undefined) kept.add(min)
    if (max !== undefined) kept.add(max)
  }
  return [...kept].sort((a, b) => x(a) - x(b))
}
