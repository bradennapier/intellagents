import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { ChartKind, NoteKind } from '../shared/contract'
import { AiTable, ApiPath, HttpMethod, HttpStatus } from './constants'
import { handleRest } from './rest'
import { Models, FakeDatabase, invokeHandler, TestId, TestTime, userMessage } from './test-support'
import { nextTimestamp } from './store'

async function request(
  db: FakeDatabase,
  pathname: string,
  method: string = HttpMethod.Get,
  body: unknown = {},
  url = pathname,
) {
  const response = await invokeHandler(
    (req, res) => handleRest(req, res, { pathname, method, body }, db.store, async () => [...Models]),
    url,
  )
  const data: unknown = JSON.parse(response.text)
  return { status: response.status, data }
}

describe('REST handlers with a fake database', () => {
  it('lists models with the default first', async () => {
    const response = await request(new FakeDatabase(), ApiPath.Models)
    expect(response).toEqual({ status: HttpStatus.Ok, data: Models })
  })
  it('creates, lists, renames, archives, and deletes threads', async () => {
    const db = new FakeDatabase()
    const created = await request(db, ApiPath.Threads, HttpMethod.Post, {
      threadId: 'new-thread',
      title: 'New question',
    })
    expect(created.status).toBe(HttpStatus.Created)
    expect(created.data).toMatchObject({
      threadId: 'new-thread',
      title: 'New question',
      model: Models[0].id,
      archived: false,
    })
    expect((await request(db, ApiPath.Threads)).data).toHaveLength(2)
    const path = `${ApiPath.Threads}/new-thread`
    expect((await request(db, path, HttpMethod.Patch, { title: 'Renamed', archived: true })).data).toMatchObject({
      title: 'Renamed',
      archived: true,
    })
    await request(db, path, HttpMethod.Delete)
    expect((await request(db, ApiPath.Threads)).data).toHaveLength(1)
    expect(db.tables.get(AiTable.Threads)?.find((row) => row.thread_id === 'new-thread')?.deleted).toBe(1)
  })
  it('initializes a client id once', async () => {
    const db = new FakeDatabase()
    await request(db, ApiPath.Threads, HttpMethod.Post, { threadId: TestId.Thread })
    expect(db.insert).not.toHaveBeenCalled()
  })
  it('merges a rename with a reply save and never reopens a deleted thread on retry', async () => {
    const db = new FakeDatabase()
    const write = db.insert.getMockImplementation()!
    let markWriting = () => {}
    let releaseInsert = () => {}
    const writing = new Promise<void>((resolve) => {
      markWriting = resolve
    })
    const proceed = new Promise<void>((resolve) => {
      releaseInsert = resolve
    })
    db.insert.mockImplementation(async (table, rows) => {
      if (table === AiTable.Messages) {
        markWriting()
        await proceed
      }
      await write(table, rows)
    })
    const save = db.store.persistMessages(TestId.Thread, Models[1].id, [userMessage])
    await writing
    const rename = db.store.updateThread(TestId.Thread, { title: 'Renamed during save', archived: true }, undefined)
    try {
      await delay(70)
      expect(db.insert.mock.calls.some(([table]) => table === AiTable.Threads)).toBe(false)
    } finally {
      releaseInsert()
    }
    await Promise.all([save, rename])
    expect((await request(db, ApiPath.Threads)).data).toMatchObject([
      { title: 'Renamed during save', archived: true, model: Models[1].id },
    ])
    await request(db, `${ApiPath.Threads}/${TestId.Thread}`, HttpMethod.Delete)
    await expect(request(db, ApiPath.Threads, HttpMethod.Post, { threadId: TestId.Thread })).rejects.toMatchObject({
      status: 409,
    })
    await expect(db.store.persistMessages(TestId.Thread, Models[0].id, [userMessage])).rejects.toMatchObject({
      status: 404,
    })
    expect((await request(db, ApiPath.Threads)).data).toEqual([])
  })
  it('returns native messages in sequence order, then saves an old thread in the current format', async () => {
    const db = new FakeDatabase()
    const legacy = {
      id: 'm1',
      role: 'user',
      parts: [{ type: 'text', text: 'Which model was busiest?', state: 'done' }],
    }
    const current = {
      id: 'm2',
      role: 'assistant',
      parts: [{ type: 'text', content: 'The query counted 10 requests.' }],
      createdAt: TestTime,
      metadata: { billing: 'test' },
    }
    db.tables.set(
      AiTable.Messages,
      [current, legacy].map((message, reverseIndex) => ({
        thread_id: TestId.Thread,
        message_id: message.id,
        seq: 1 - reverseIndex,
        role: message.role,
        content: JSON.stringify(message),
        deleted: 0,
        created_at: TestTime,
        updated_at: TestTime,
      })),
    )
    const converted = { id: 'm1', role: 'user', parts: [{ type: 'text', content: legacy.parts[0]?.text }] }
    const response = await request(db, `${ApiPath.Threads}/${TestId.Thread}/messages`)
    expect(response.data).toEqual([
      { messageId: 'm1', seq: 0, message: converted },
      { messageId: 'm2', seq: 1, message: current },
    ])
    expect(db.insert).not.toHaveBeenCalled()
    const messages = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    expect(messages[1]?.createdAt).toEqual(new Date(TestTime))
    await db.store.persistMessages(TestId.Thread, Models[0].id, messages)
    const row = db.tables.get(AiTable.Messages)?.find((item) => item.message_id === 'm1')
    expect(JSON.parse(String(row?.content))).toEqual(converted)
    expect(row?.created_at).toBe(TestTime)
    expect((await db.store.listMessages(TestId.Thread)).map((item) => item.message)).toEqual(messages)
  })
  it('lists tags, filters notes by session, and decodes panel charts', async () => {
    const db = new FakeDatabase()
    db.tables.set(AiTable.TagLinks, [
      { tag: 'review', session_id: TestId.Session, part_uid: '', deleted: 0 },
      { tag: 'review', session_id: TestId.Session, part_uid: 'part-1', deleted: 0 },
    ])
    db.tables.set(AiTable.Notes, [
      {
        note_id: 'n1',
        kind: NoteKind.Answer,
        session_id: TestId.Session,
        part_uid: '',
        thread_id: TestId.Thread,
        title: 'Answer',
        body: 'Body',
        model: Models[0].id,
        deleted: 0,
        created_at: TestTime,
      },
      {
        note_id: 'n2',
        kind: NoteKind.Answer,
        session_id: 'other',
        part_uid: '',
        thread_id: TestId.Thread,
        title: 'Other',
        body: 'Body',
        model: Models[0].id,
        deleted: 0,
        created_at: TestTime,
      },
    ])
    const chart = { kind: ChartKind.Bar, x: 'x', y: 'y' }
    db.tables.set(AiTable.Panels, [
      {
        panel_id: 'p1',
        dashboard: 'Main',
        title: 'Panel',
        sql: 'SELECT 1',
        chart: JSON.stringify(chart),
        thread_id: TestId.Thread,
        deleted: 0,
        created_at: TestTime,
      },
    ])
    expect((await request(db, ApiPath.Tags)).data).toEqual([{ tag: 'review', sessions: 1, parts: 1 }])
    expect(
      (await request(db, ApiPath.Notes, HttpMethod.Get, {}, `${ApiPath.Notes}?session_id=${TestId.Session}`)).data,
    ).toMatchObject([{ noteId: 'n1', sessionId: TestId.Session }])
    expect((await request(db, ApiPath.Panels)).data).toMatchObject([{ panelId: 'p1', chart }])
    for (const [sql] of db.query.mock.calls)
      if (/FROM ai\./.test(sql)) {
        expect(sql).toContain(' FINAL ')
        expect(sql).toContain('deleted = 0')
      }
  })
  it('refuses invalid request fields and missing threads', async () => {
    const db = new FakeDatabase()
    await expect(request(db, ApiPath.Threads, HttpMethod.Post, { model: 'unknown' })).rejects.toThrow(
      'Choose an available chat model',
    )
    await expect(request(db, `${ApiPath.Threads}/missing`, HttpMethod.Patch)).rejects.toThrow('does not exist')
    await expect(
      request(db, `${ApiPath.Threads}/${TestId.Thread}`, HttpMethod.Patch, { archived: 'yes' }),
    ).rejects.toThrow()
    await expect(request(db, '/api/ai/unknown')).rejects.toThrow('does not exist')
  })
  it('always advances a stored timestamp', () =>
    expect(Date.parse(nextTimestamp(['2099-01-01T00:00:00.000Z']))).toBe(Date.parse('2099-01-01T00:00:00.001Z')))
})
