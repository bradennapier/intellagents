import { describe, expect, it } from 'vitest'
import { ColumnKind } from '../../data/format'
import { readoutLabel, timeTicks, valueUnit } from './chart-model'

/** 30 calendar days from Oct 18, 2026, as a day axis holds them. */
const days = Array.from({ length: 30 }, (_, index) =>
  new Date(Date.UTC(2026, 9, 18 + index)).toISOString().slice(0, 10),
)

describe(timeTicks.name, () => {
  it('steps by whole weeks when every day does not fit', () => {
    const ticks = timeTicks(days, 6)
    expect(ticks?.values).toEqual(['2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15'])
    expect(ticks?.format('2026-10-18')).toBe('Oct 18')
  })

  it('keeps every label when they fit', () => {
    expect(timeTicks(days.slice(0, 5), 10)?.values).toHaveLength(5)
  })

  it('ignores an axis that is not dates', () => {
    expect(timeTicks(['storefront', 'docs-site'], 6)).toBeNull()
  })
})

describe(valueUnit.name, () => {
  it('names tokens and plain counts, and nothing for a format with its own unit', () => {
    expect(valueUnit(ColumnKind.Tokens, 'input_tokens')).toBe('tokens')
    expect(valueUnit(ColumnKind.Number, 'tool_calls')).toBe('tool calls')
    expect(valueUnit(ColumnKind.Rate, 'cache_hit_rate')).toBeNull()
  })
})

describe(readoutLabel.name, () => {
  it('writes a day in full and leaves other labels', () => {
    expect(readoutLabel('2026-11-16')).toBe('Nov 16, 2026')
    expect(readoutLabel('hey')).toBe('hey')
  })
})
