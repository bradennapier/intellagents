import { describe, expect, it } from 'vitest'
import { columnMeasure } from './values'

describe(columnMeasure.name, () => {
  it('maps known columns to a name with its unit', () => {
    expect(columnMeasure('cost_usd').label).toBe('Cost (USD)')
    expect(columnMeasure('tokens').label).toBe('Tokens')
  })

  it('turns other names into words and keeps the unit from the name ending', () => {
    expect(columnMeasure('top_level_sessions').label).toBe('Top level sessions')
    expect(columnMeasure('p95_latency_ms').label).toBe('P95 latency (ms)')
  })

  it('shows a share column of fractions as percent', () => {
    const share = columnMeasure('cache_read_share', [0.25, 0.9])
    expect(share.label).toBe('Cache read share (%)')
    expect(share.format(0.9)).toBe('90%')
    expect(columnMeasure('error_rate', [3, 12]).label).toBe('Error rate')
  })
})
