import { describe, expect, it } from 'vitest'
import { ColumnKind } from '../../data/format'
import { buildMovers, buildPartMovers, changeText, MAX_COMPARE_MS, metricTotal, previousPeriod } from './trends-model'

const DAY = 86_400_000

describe('previousPeriod', () => {
  it('returns the period of the same length just before the range', () => {
    expect(previousPeriod('2026-11-10T00:00:00.000Z', '2026-11-17T00:00:00.000Z')).toEqual({
      from: '2026-11-03T00:00:00.000Z',
      to: '2026-11-10T00:00:00.000Z',
    })
  })

  it('does not compare All time, an empty range, or 400 days or more', () => {
    expect(previousPeriod('1970-01-01T00:00:00.000Z', '2026-11-17T00:00:00.000Z')).toBeNull()
    expect(previousPeriod('2026-11-17T00:00:00.000Z', '2026-11-17T00:00:00.000Z')).toBeNull()
    expect(previousPeriod('2026-11-17T00:00:00.000Z', '2026-11-10T00:00:00.000Z')).toBeNull()
    const start = Date.UTC(2025, 0, 1)
    expect(previousPeriod(new Date(start).toISOString(), new Date(start + MAX_COMPARE_MS).toISOString())).toBeNull()
    expect(
      previousPeriod(new Date(start).toISOString(), new Date(start + 365 * DAY + 60_000).toISOString()),
    ).not.toBeNull()
  })
})

describe('metricTotal', () => {
  it('weights the average context by requests', () => {
    const rows = [
      { avg_context_tokens: 100, requests: 1 },
      { avg_context_tokens: 400, requests: 3 },
    ]
    expect(metricTotal(rows, 'avg_context_tokens')).toBe(325)
    expect(metricTotal([], 'avg_context_tokens')).toBe(0)
  })

  it('sums a plain metric and the four token parts', () => {
    const rows = [
      { sessions: 2, input_tokens: 1, cache_write_tokens: 2, cache_read_tokens: 3, output_tokens: 4 },
      { sessions: '3', input_tokens: 10 },
    ]
    expect(metricTotal(rows, 'sessions')).toBe(5)
    expect(metricTotal(rows, 'token_parts')).toBe(20)
  })
})

describe('changeText', () => {
  it('writes a signed change with the percent of the earlier value', () => {
    expect(changeText(150, 100, ColumnKind.Number)).toBe('+50 (+50%)')
    expect(changeText(75, 100, ColumnKind.Number)).toBe('−25 (−25%)')
  })

  it('leaves out the percent when the earlier value is 0', () => {
    expect(changeText(12, 0, ColumnKind.Number)).toBe('+12')
  })
})

describe('buildMovers', () => {
  it('ranks values by the absolute change and counts a missing period as 0', () => {
    const current = [
      { key: 'a', sessions: 10 },
      { key: 'b', sessions: 1 },
      { key: 'c', sessions: 4 },
    ]
    const previous = [
      { key: 'a', sessions: 8 },
      { key: 'b', sessions: 9 },
      { key: 'd', sessions: 3 },
    ]
    const movers = buildMovers(current, previous, 'sessions')
    expect(movers.map((mover) => mover.key)).toEqual(['b', 'c', 'd', 'a'])
    expect(movers[0]).toEqual({ key: 'b', previous: 9, current: 1, change: -8, changeShare: -8 / 9 })
    expect(movers[1]?.changeShare).toBeNull()
    expect(movers[2]).toMatchObject({ key: 'd', current: 0, change: -3 })
  })

  it('keeps at most the limit and treats a null key as the empty value', () => {
    const current = [
      { key: null, sessions: 100 },
      ...Array.from({ length: 30 }, (_, index) => ({ key: `k${index}`, sessions: index })),
    ]
    const movers = buildMovers(current, [], 'sessions', 20)
    expect(movers).toHaveLength(20)
    expect(movers.some((mover) => mover.key === '')).toBe(true)
  })
})

describe('buildPartMovers', () => {
  it('ranks by the largest share of the change of any one part, not by the summed parts', () => {
    const parts = (input: number, cacheRead: number) => ({
      input_tokens: input,
      cache_write_tokens: 0,
      cache_read_tokens: cacheRead,
      output_tokens: 0,
    })
    const current = [
      { key: 'big-reads', ...parts(10, 1_000_000) },
      { key: 'more-reads', ...parts(0, 1_000_000) },
      { key: 'input-spike', ...parts(900, 10) },
    ]
    const previous = [
      { key: 'big-reads', ...parts(10, 900_000) },
      { key: 'more-reads', ...parts(0, 900_000) },
      { key: 'input-spike', ...parts(0, 10) },
    ]
    const currentTotal = [{ key: 'interactive', ...parts(910, 2_000_010) }]
    const previousTotal = [{ key: 'interactive', ...parts(10, 1_800_010) }]
    const movers = buildPartMovers(current, previous, currentTotal, previousTotal)
    expect(movers.map((mover) => mover.key)).toEqual(['input-spike', 'big-reads', 'more-reads'])
    expect(movers[0]?.share).toBe(1)
    expect(movers[0]?.change.input_tokens).toBe(900)
    expect(movers[1]?.share).toBe(0.5)
    expect(movers[1]?.change.cache_read_tokens).toBe(100_000)
  })

  it('gives a value with no change a share of 0, and a part with no total change adds nothing', () => {
    const row = { input_tokens: 5, cache_write_tokens: 5, cache_read_tokens: 5, output_tokens: 5 }
    const movers = buildPartMovers([{ key: 'same', ...row }], [{ key: 'same', ...row }], [row], [row])
    expect(movers[0]?.share).toBe(0)
  })
})
