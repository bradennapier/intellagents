import { describe, expect, it } from 'vitest'
import { AnatomyKind, type Bin, binOfN, binSchema, findContextDrops } from './anatomy-model'

const bin = (first_n: number, last_n: number, max_context_tokens: number): Bin =>
  binSchema.parse({ first_n, last_n, requests: 1, max_context_tokens })

describe('anatomy', () => {
  const bins = [bin(1, 10, 120_000), bin(11, 20, 150_000), bin(21, 30, 40_000), bin(31, 40, 90_000)]

  it('finds the bar of a part', () => {
    expect(binOfN(bins, 1)).toBe(0)
    expect(binOfN(bins, 15)).toBe(1)
    expect(binOfN(bins, 40)).toBe(3)
  })

  it('marks a context drop of more than 40% from above 50,000 tokens', () => {
    expect(findContextDrops(bins, [])).toEqual([
      { kind: AnatomyKind.Compaction, n: 21, label: expect.stringContaining('context fell from') },
    ])
  })

  it('adds no drop next to a compaction marker from the query', () => {
    expect(findContextDrops(bins, [{ kind: AnatomyKind.Compaction, n: 18, label: 'summary' }])).toEqual([])
  })
})
