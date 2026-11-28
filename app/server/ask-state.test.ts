import { describe, expect, it } from 'vitest'
import { recoverSavedThread } from './chat-streams'
import { QuerySettings } from './clickhouse'
import { AiTable } from './constants'
import { FakeDatabase, Models, TestId, TestTime, userMessage } from './test-support'

const reply = {
  id: 'reply-1',
  role: 'assistant' as const,
  parts: [{ type: 'text' as const, content: 'Ten requests.' }],
}

/** The rows of `ai.messages` that the store wrote in its inserts, in order. */
function writtenMessages(db: FakeDatabase) {
  return db.insert.mock.calls.filter(([table]) => table === AiTable.Messages).flatMap(([, rows]) => rows)
}

describe('Ask state reads and writes', () => {
  it('writes only new or changed messages when it saves a thread again', async () => {
    const db = new FakeDatabase()
    await db.store.persistMessages(TestId.Thread, Models[0].id, [userMessage, reply])
    expect(writtenMessages(db).map((row) => row.message_id)).toEqual([TestId.UserMessage, 'reply-1'])

    db.insert.mockClear()
    await db.store.persistMessages(TestId.Thread, Models[0].id, [userMessage, reply])
    expect(writtenMessages(db)).toEqual([])
    expect(db.insert.mock.calls.some(([table]) => table === AiTable.Threads)).toBe(true)

    db.insert.mockClear()
    const edited = { ...reply, parts: [{ type: 'text' as const, content: 'Eleven requests.' }] }
    await db.store.persistMessages(TestId.Thread, Models[0].id, [
      userMessage,
      edited,
      { id: 'user-2', role: 'user', parts: [{ type: 'text', content: 'And today?' }] },
    ])
    expect(writtenMessages(db).map((row) => [row.message_id, row.seq])).toEqual([
      ['reply-1', 1],
      ['user-2', 2],
    ])
    const kept = db.tables.get(AiTable.Messages)?.find((row) => row.message_id === TestId.UserMessage)
    expect(kept?.created_at).toBe(kept?.updated_at)
  })

  it('marks a message that left the branch as deleted, and moves a message whose position changed', async () => {
    const db = new FakeDatabase()
    await db.store.persistMessages(TestId.Thread, Models[0].id, [userMessage, reply])
    db.insert.mockClear()
    await db.store.persistMessages(TestId.Thread, Models[0].id, [reply])
    expect(writtenMessages(db).map((row) => [row.message_id, row.seq, row.deleted])).toEqual([
      ['reply-1', 0, 0],
      [TestId.UserMessage, 0, 1],
    ])
  })

  it('reads threads, messages and stream runs with the state limits, and never reads the run base to find a run', async () => {
    const db = new FakeDatabase()
    db.tables.set(AiTable.StreamRuns, [
      {
        run_id: 'run-1',
        thread_id: TestId.Thread,
        model: Models[0].id,
        base: '{"prefix":[],"last":null}',
        closed: 1,
        created_at: TestTime,
      },
    ])
    await db.store.listMessages(TestId.Thread)
    await recoverSavedThread(db.store, TestId.Thread)
    const reads = db.query.mock.calls.filter(([sql]) => /FROM ai\.(threads|messages|stream_runs) /.test(sql))
    expect(reads.length).toBeGreaterThanOrEqual(3)
    for (const [, options] of reads) expect(options?.settings).toEqual(QuerySettings.State)
    const runReads = reads.map(([sql]) => sql).filter((sql) => sql.includes(AiTable.StreamRuns))
    expect(runReads).toHaveLength(1)
    expect(runReads[0]).not.toMatch(/SELECT \*|\bbase\b/)
  })
})
