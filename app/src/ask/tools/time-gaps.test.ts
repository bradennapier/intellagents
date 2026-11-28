import { describe, expect, it } from 'vitest'
import { gridStep, lonePoints, withGaps } from './time-gaps'

const HOUR = 3_600_000
const at = (hours: number) => Date.parse('2026-11-13T21:00:00.000Z') + hours * HOUR
const point = (hours: number, y: number, series = '') => ({ key: `${series}${hours}`, xn: at(hours), y, series })

describe('time chart gaps', () => {
  it('finds the bucket grid of the x values, and no grid for months or events at any time', () => {
    expect(gridStep([at(0), at(3), at(6), at(54)])).toBe(3 * HOUR)
    expect(gridStep([at(0), at(3)])).toBeNull()
    expect(gridStep([Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1), Date.UTC(2026, 2, 1)])).toBeNull()
    expect(gridStep([at(0), at(1), at(2.5)])).toBeNull()
  })

  it('breaks the line between 553 and 38,631 parts two days apart, so the chart draws no ramp', () => {
    const rows = [point(-3, 325), point(0, 553), point(48, 38_631), point(51, 1_200)]
    const gapped = withGaps(rows, 3 * HOUR)
    expect(gapped.map((item) => [item.xn, item.y])).toEqual([
      [at(-3), 325],
      [at(0), 553],
      [at(3), Number.NaN],
      [at(48), 38_631],
      [at(51), 1_200],
    ])
    expect(withGaps(rows.slice(0, 2), 3 * HOUR)).toHaveLength(2)
  })

  it('checks each series on its own, and keeps a ratio series free of invented zeros', () => {
    const rows = [point(0, 0.5, 'a'), point(0, 0.2, 'b'), point(3, 0.4, 'b'), point(6, 0.6, 'a'), point(6, 0.1, 'b')]
    const gapped = withGaps(rows, 3 * HOUR)
    const gaps = gapped.filter((item) => Number.isNaN(item.y))
    expect(gaps).toEqual([expect.objectContaining({ series: 'a', xn: at(3) })])
    expect(gapped.filter((item) => item.y === 0)).toEqual([])
  })

  it('finds the points that stand alone between two gaps', () => {
    const gapped = withGaps([point(0, 1), point(3, 2), point(12, 5), point(24, 7), point(27, 8)], 3 * HOUR)
    expect(lonePoints(gapped).map((item) => item.y)).toEqual([5])
  })
})
