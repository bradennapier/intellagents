import { describe, expect, it } from 'vitest'
import { isStale, SummaryButton, summaryButton } from './summary-model'

const written = { createdAt: '2026-12-08T10:00:00.000Z' }
const before = '2026-12-08 09:30:00.000'
const after = '2026-12-08 10:30:00.000'

describe('the session summary button', () => {
  it('uses the summary route when available', () => {
    expect(summaryButton(null, after, true)).toBe(SummaryButton.Write)
    expect(summaryButton(written, before, true)).toBe(SummaryButton.Again)
  })

  it('falls back to Ask', () => {
    expect(summaryButton(null, after, false)).toBe(SummaryButton.Ask)
    expect(summaryButton(written, after, false)).toBe(SummaryButton.None)
  })

  it('shows refresh when stale', () => {
    expect(isStale(written.createdAt, after)).toBe(true)
    expect(summaryButton(written, after, true)).toBe(SummaryButton.Refresh)
    expect(isStale(written.createdAt, before)).toBe(false)
    expect(isStale(written.createdAt, '')).toBe(false)
  })
})
