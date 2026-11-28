/** A round step near `span / count`: 1, 2, 2.5 or 5 times a power of ten. Below 1 for a small span, so a caller that needs whole steps must round it up. */
export function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw || 1))
  return ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw) ?? 10) * power
}

/**
 * The request numbers that the x axis of the "Tokens per request" chart labels: request 1, then each whole round step up to `total`.
 * - The step is never below 1 and the loop only counts up. A step below 1 (1 to 4 requests) made the first version loop without end and froze the page (review B1).
 * @param total the count of requests on the axis. 0 or less gives no label.
 * @param count about this many labels.
 */
export function requestTicks(total: number, count: number): number[] {
  if (!(total >= 1)) return []
  const step = Math.max(1, Math.ceil(niceStep(total, count)))
  const ticks = [1]
  for (let request = step; request <= total; request += step) if (request > 1) ticks.push(request)
  return ticks
}

/**
 * The values that the y axis labels: 0, then each round step up to `max`.
 * @param max the tallest bar. 0 or less gives only the 0 label.
 */
export function valueTicks(max: number, count: number): number[] {
  if (!(max > 0)) return [0]
  const step = niceStep(max, count)
  const ticks: number[] = []
  for (let index = 0; index * step <= max; index += 1) ticks.push(index * step)
  return ticks
}
