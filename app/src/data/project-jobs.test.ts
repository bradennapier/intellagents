import { describe, expect, it } from 'vitest'
import { type AiCallHistory, type AiCallRow, AiCallStatus } from '../../shared/ai-calls'
import { AiFeature } from '../../shared/providers'
import { countMissedSummaries } from './project-jobs'

const row = (call_id: string, status: AiCallStatus): AiCallRow =>
  ({ call_id, status, feature: AiFeature.ProjectSummaries }) as AiCallRow

describe('countMissedSummaries', () => {
  it('counts the batch rows that are not done, across pages', async () => {
    const pages: Record<string, AiCallHistory> = {
      '': {
        calls: [row('a', AiCallStatus.Done), row('other', AiCallStatus.Failed), row('b', AiCallStatus.Failed)],
        next: 'p2',
      },
      p2: { calls: [row('c', AiCallStatus.Stopped), row('d', AiCallStatus.Timeout)], next: 'p3' },
    }
    const asked: string[] = []
    const missed = await countMissedSummaries(new Set(['a', 'b', 'c', 'd']), async (query) => {
      asked.push(query.before)
      expect(query.feature).toBe(AiFeature.ProjectSummaries)
      return pages[query.before]!
    })
    expect(missed).toBe(3)
    expect(asked).toEqual(['', 'p2'])
  })

  it('reads once more when a row is missing, then counts the rows that it found', async () => {
    let reads = 0
    let waits = 0
    const missed = await countMissedSummaries(
      new Set(['a', 'b']),
      async () => {
        reads += 1
        return { calls: [row('a', AiCallStatus.Failed)], next: null }
      },
      async () => {
        waits += 1
      },
    )
    expect({ missed, reads, waits }).toEqual({ missed: 1, reads: 2, waits: 1 })
  })
})
