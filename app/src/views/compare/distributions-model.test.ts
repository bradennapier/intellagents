import { describe, expect, it } from 'vitest'
import { bucketLabel, bucketSessionsSearch, DistMetric, distBars } from './distributions-model'

describe('bucketLabel', () => {
  it('writes durations with one unit where both ends share it', () => {
    expect(bucketLabel(DistMetric.DurationS, 0, 60)).toBe('under 1 min')
    expect(bucketLabel(DistMetric.DurationS, 60, 300)).toBe('1 to 5 min')
    expect(bucketLabel(DistMetric.DurationS, 900, 3600)).toBe('15 min to 1 h')
    expect(bucketLabel(DistMetric.DurationS, 86_400, 259_200)).toBe('1 to 3 days')
    expect(bucketLabel(DistMetric.DurationS, 604_800, 0)).toBe('7 days or more')
  })

  it('writes token buckets in compact numbers, with "0" for zero', () => {
    expect(bucketLabel(DistMetric.FreshTokens, 0, 1)).toBe('0')
    expect(bucketLabel(DistMetric.CacheReadTokens, 1000, 10_000)).toBe('1K to 10K')
    expect(bucketLabel(DistMetric.FreshTokens, 10_000_000_000, 0)).toBe('10B or more')
  })

  it('writes counts with an inclusive upper end', () => {
    expect(bucketLabel(DistMetric.Subagents, 0, 1)).toBe('0')
    expect(bucketLabel(DistMetric.Subagents, 1, 2)).toBe('1')
    expect(bucketLabel(DistMetric.Subagents, 3, 6)).toBe('3 to 5')
    expect(bucketLabel(DistMetric.ToolCalls, 10_000, 0)).toBe('10,000 or more')
  })
})

describe('distBars', () => {
  const rows = [
    { metric: 'subagents', bucket: 1, lo: 0, hi: 1, trees: 30 },
    { metric: 'subagents', bucket: 2, lo: 1, hi: 2, trees: 10 },
    { metric: 'subagents', bucket: 3, lo: 2, hi: 3, trees: 0 },
    { metric: 'tool_calls', bucket: 1, lo: 0, hi: 1, trees: 99 },
  ]

  it('keeps the bucket order and gives each bar its share and its length against the largest bucket', () => {
    const { bars, total } = distBars(rows, DistMetric.Subagents)
    expect(total).toBe(40)
    expect(bars.map((bar) => [bar.label, bar.trees, bar.share, bar.length])).toEqual([
      ['0', 30, 0.75, 1],
      ['1', 10, 0.25, 10 / 30],
      ['2', 0, 0, 0],
    ])
  })

  it('gives empty bars for a metric without rows', () => {
    expect(distBars(rows, DistMetric.DurationS)).toEqual({ bars: [], total: 0 })
  })
})

describe('bucketSessionsSearch', () => {
  it('sorts by the metric and leaves out a zero bound', () => {
    expect(bucketSessionsSearch(DistMetric.FreshTokens, 0, 1)).toEqual({ sort: 'fresh_tokens', max_fresh_tokens: 1 })
    expect(bucketSessionsSearch(DistMetric.DurationS, 3600, 10_800)).toEqual({
      sort: 'duration_s',
      min_duration_s: 3600,
      max_duration_s: 10_800,
    })
    expect(bucketSessionsSearch(DistMetric.ToolCalls, 10_000, 0)).toEqual({
      sort: 'tool_calls',
      min_tool_calls: 10_000,
    })
  })
})
