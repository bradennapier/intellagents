/** Exercise stream joins, restart recovery and cancellation through HTTP. @packageDocumentation */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { EventType, type StreamChunk } from '@tanstack/ai'
import { fetchServerSentEvents } from '@tanstack/ai-react'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleChat } from './chat'
import { ClickHouseError } from './clickhouse'
import { openStream, readChatStream, stopChatRun } from './chat-streams'
import { AiTable, HttpStatus } from './constants'
import { RequestError } from './errors'
import { requireChatModel } from './models'
import { handleRest } from './rest'
import { FakeDatabase, invokeHandler, Models, TestId, userMessage } from './test-support'

const { Thread: threadId } = TestId
const runId = 'resumable-run'
const model = Models[1].id
const user = { id: 'q', role: 'user', content: 'Question' } as const
const run = { threadId, runId, messages: [user], tools: [], context: [], forwardedProps: { model } }
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const done of cleanup.splice(0)) await done()
})

async function fixture() {
  const db = new FakeDatabase()
  const adapter = createOpenaiChatCompletions(model, 'unused')
  let finish = () => {}
  const paused = new Promise<void>((resolve) => {
    finish = resolve
  })
  const generation = vi.spyOn(adapter, 'chatStream').mockImplementation(async function* (options) {
    yield { type: EventType.RUN_STARTED, threadId, runId }
    yield { type: EventType.TEXT_MESSAGE_START, messageId: 'answer', role: 'assistant' }
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'answer', delta: 'First.' }
    const signal = options.request?.signal
    if (!signal) throw new Error('The provider needs a cancel signal.')
    if (!signal.aborted) await Promise.race([paused, once(signal, 'abort')])
    if (signal.aborted) return
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'answer', delta: 'Second.' }
    yield { type: EventType.TEXT_MESSAGE_END, messageId: 'answer' }
    yield { type: EventType.RUN_FINISHED, runId, threadId, finishReason: 'stop' }
  })
  const log = { ...console, error: vi.fn() }
  const server = createServer((req, res) => {
    const route = async () => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname.endsWith('/messages')) {
        return handleRest(
          req,
          res,
          { pathname: url.pathname, method: req.method, body: undefined },
          db.store,
          async () => [...Models],
        )
      }
      if (req.method === 'GET' || req.headers['last-event-id']) return readChatStream(req, res, db.store)
      let json = ''
      for await (const part of req) json += part
      const body: unknown = JSON.parse(json)
      if (url.pathname === '/stop') return stopChatRun(body, res, db.store)
      return handleChat(req, res, body, db.store, async (id) => ({ info: requireChatModel(Models, id), adapter }), log)
    }
    void route().catch((error) => {
      if (!res.headersSent) res.writeHead(error instanceof RequestError ? error.status : 500)
      res.end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a local port.')
  const url = `http://127.0.0.1:${address.port}/api/chat`
  const post = (payload: unknown, path = url) =>
    fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const stopUrl = new URL('/stop', url).href
  const connection = fetchServerSentEvents(url, { cancelUrl: stopUrl })
  cleanup.push(async () => {
    finish()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { db, url, post, stopUrl, connection, generation, finish }
}

async function collect(events: AsyncIterable<StreamChunk>) {
  const result = []
  for await (const chunk of events) result.push(chunk)
  return result
}

async function firstText(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing stream body.')
  let text = ''
  while (!text.includes('First.')) {
    const { value, done } = await reader.read()
    if (done) throw new Error('The stream ended before the first text.')
    text += new TextDecoder().decode(value)
  }
  const cursor = text
    .match(/^id: (.+)$/gm)
    ?.at(-1)
    ?.slice(4)
  if (!cursor) throw new Error('The server did not send a cursor.')
  return { reader, cursor }
}
const textOf = (events: StreamChunk[]) =>
  events.flatMap((event) => (event.type === EventType.TEXT_MESSAGE_CONTENT ? [event.delta] : [])).join('')

describe('durable Ask delivery', () => {
  it('detaches a viewer, rejects concurrent generation, and lets a new tab replay the same reply', async () => {
    const { db, post, connection, generation, finish } = await fixture()
    const { reader } = await firstText(await post(run))
    await reader.cancel()
    expect((await post({ ...run, runId: 'second-run' })).status).toBe(409)
    const hydrated = await connection.hydrate?.(threadId)
    expect(hydrated?.activeRun).toEqual({ runId })
    expect(hydrated?.messages.map((message) => message.id)).toEqual([user.id])
    const replay = collect(connection.joinRun(runId))
    finish()
    expect(textOf(await replay)).toBe('First.Second.')
    expect((await connection.hydrate?.(threadId))?.activeRun).toBeNull()
    expect(JSON.stringify(await db.store.listMessages(threadId))).toContain('First.Second.')
    expect(generation).toHaveBeenCalledTimes(1)
  })

  it('automatically reconnects after a broken response using the last saved event id', async () => {
    const { url, finish, generation } = await fixture()
    let reconnects = 0
    const connection = fetchServerSentEvents(url, {
      fetchClient: async (input, init) => {
        if (new Headers(init?.headers).has('Last-Event-ID')) {
          reconnects += 1
          finish()
          return fetch(input, init)
        }
        const response = await fetch(input, init)
        const reader = response.body?.getReader()
        if (!reader) throw new Error('Expected the original stream.')
        return new Response(
          new ReadableStream({
            async pull(controller) {
              const part = await reader.read()
              if (part.done) {
                controller.close()
                return
              }
              controller.enqueue(part.value)
              if (new TextDecoder().decode(part.value).includes('First.')) {
                await reader.cancel()
                controller.close()
              }
            },
          }),
          { headers: response.headers },
        )
      },
    })
    const events = await collect(connection.connect([userMessage], { model }, undefined, { threadId, runId }))
    expect(reconnects).toBe(1)
    expect(textOf(events)).toBe('First.Second.')
    expect(generation).toHaveBeenCalledTimes(1)
  })

  it('stops detached generation only after an explicit Stop, and retains partial text', async () => {
    const { db, post, stopUrl, connection } = await fixture()
    const { reader, cursor } = await firstText(await post(run))
    await reader.cancel()
    await post({ threadId, runId }, stopUrl)
    const events = await collect(connection.joinRun(runId))
    expect(textOf(events)).toBe('First.')
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR)
    expect(JSON.stringify(await db.store.listMessages(threadId))).toContain('First.')
    expect((await connection.hydrate?.(threadId))?.activeRun).toBeNull()
    const badOffset = await fetch(new URL(`?runId=${runId}&offset=${cursor.replace(/^ask\./, 'other.')}`, stopUrl))
    expect(badOffset.status).toBe(400)
  })

  it('lets a second service join and stop the first service without taking its thread lock', async () => {
    const { db, post, generation, connection } = await fixture()
    const { reader } = await firstText(await post(run))
    await reader.cancel()
    // Separate module instances share the database and kernel locks, as the two services do.
    vi.resetModules()
    const other = await import('./chat-streams')
    const hydration = await invokeHandler(async (req, res) => {
      req.method = 'GET'
      await other.readChatStream(req, res, db.store)
    }, '/api/chat?threadId=' + threadId)
    expect(JSON.parse(hydration.text)).toMatchObject({ activeRun: { runId } })
    await expect(other.reserveRun(threadId, 'second-service-run')).rejects.toMatchObject({ status: 409 })
    await invokeHandler((_req, res) => other.stopChatRun({ threadId, runId }, res, db.store))
    expect(db.tables.get(AiTable.StreamChunks)?.some((row) => row.seq === 0)).toBe(true)
    const replay = await collect(connection.joinRun(runId))
    expect(textOf(replay)).toBe('First.')
    expect(replay.at(-1)?.type).toBe(EventType.RUN_ERROR)
    expect(generation).toHaveBeenCalledTimes(1)
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.base).toBe('')
    await (await other.reserveRun(threadId, 'second-service-run')).release()
  })

  it('recovers an orphan log from a history request without running the model or a tool again', async () => {
    const { db, url, connection, generation } = await fixture()
    // Only durable database rows cross the process boundary. There is no live producer in this instance.
    const journal = await openStream(db.store, threadId, runId, model, [userMessage], () => {})
    await journal.append([
      { type: EventType.RUN_STARTED, threadId, runId },
      { type: EventType.TEXT_MESSAGE_START, messageId: 'answer', role: 'assistant' },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'answer', delta: 'First.' },
    ])
    const response = await fetch(new URL(`/api/ai/threads/${encodeURIComponent(threadId)}/messages`, url))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('First.')
    const attached = await fetch(new URL(`?runId=${encodeURIComponent(runId)}&offset=-1`, url))
    expect(attached.headers.get('x-accel-buffering')).toBe('no')
    expect(await attached.text()).toContain('First.')
    const [events, hydrated] = await Promise.all([collect(connection.joinRun(runId)), connection.hydrate?.(threadId)])
    expect(textOf(events)).toBe('First.')
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: expect.stringContaining('restarted') })
    expect(hydrated?.activeRun).toBeNull()
    expect(JSON.stringify(hydrated?.messages)).toContain('First.')
    expect(JSON.stringify(hydrated?.messages)).toContain('restarted')
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.closed).toBe(1)
    expect(generation).not.toHaveBeenCalled()
    expect(db.command).not.toHaveBeenCalled()
  })

  it('keeps the journal open and recovers the reply if the final transcript insert fails', async () => {
    const { db, connection, finish, generation } = await fixture()
    const write = db.insert.getMockImplementation()!
    let fail = true
    db.insert.mockImplementation(async (table, rows) => {
      if (fail && table === AiTable.Messages && rows.some((row) => row.role === 'assistant'))
        throw new Error('Database write failed.')
      await write(table, rows)
    })
    const events = collect(connection.connect([userMessage], { model }, undefined, { threadId, runId }))
    finish()
    const output = await events
    expect(textOf(output)).toBe('First.Second.')
    expect(output.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: expect.stringContaining('could not be saved'),
    })
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.closed).toBe(0)
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.base).not.toBe('')
    expect((await db.store.listMessages(threadId)).map((row) => row.message.role)).toEqual(['user'])
    fail = false
    const hydrated = await connection.hydrate?.(threadId)
    expect(hydrated?.activeRun).toBeNull()
    expect(JSON.stringify(hydrated?.messages)).toContain('First.Second.')
    expect(JSON.stringify(hydrated?.messages)).toContain('recovered the reply')
    expect(db.tables.get(AiTable.StreamRuns)?.[0]).toMatchObject({ closed: 1, base: '' })
    expect(generation).toHaveBeenCalledTimes(1)
  })

  it('retries a lost insert response without writing new sequence numbers or generating again', async () => {
    const { db, connection, finish, generation } = await fixture()
    const write = db.insert.getMockImplementation()!
    let failed = false
    db.insert.mockImplementation(async (table, rows) => {
      await write(table, rows)
      if (!failed && table === AiTable.StreamChunks) {
        failed = true
        throw new ClickHouseError('The insert response was lost.', HttpStatus.BadGateway)
      }
    })
    const events = collect(connection.connect([userMessage], { model }, undefined, { threadId, runId }))
    finish()
    const received = await events
    const batches = db.insert.mock.calls.filter(([table]) => table === AiTable.StreamChunks)
    expect(batches[0]).toEqual(batches[1])
    expect(textOf(received)).toBe('First.Second.')
    expect(received.filter((event) => event.type === EventType.RUN_FINISHED)).toHaveLength(1)
    expect(generation).toHaveBeenCalledTimes(1)
  })

  it('recovers a committed transcript if the final thread metadata update fails', async () => {
    const { db, connection, finish } = await fixture()
    const write = db.insert.getMockImplementation()!
    let fail = true
    db.insert.mockImplementation(async (table, rows) => {
      if (
        fail &&
        table === AiTable.Threads &&
        db.tables.get(AiTable.Messages)?.some((row) => row.role === 'assistant')
      ) {
        throw new Error('Thread metadata could not be saved.')
      }
      await write(table, rows)
    })
    const events = collect(connection.connect([userMessage], { model }, undefined, { threadId, runId }))
    finish()
    expect((await events).at(-1)?.type).toBe(EventType.RUN_ERROR)
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.closed).toBe(0)
    const before = (await db.store.listMessages(threadId)).map((row) => row.message)
    expect(JSON.stringify(before)).toContain('First.Second.')
    fail = false
    expect(await connection.hydrate?.(threadId)).toMatchObject({ activeRun: null, messages: before })
    const replay = await collect(connection.joinRun(runId))
    expect(
      replay.filter((event) => event.type === EventType.RUN_ERROR || event.type === EventType.RUN_FINISHED),
    ).toEqual([
      expect.objectContaining({ type: EventType.RUN_ERROR, message: expect.stringContaining('could not be saved') }),
    ])
    expect(db.tables.get(AiTable.StreamRuns)?.[0]?.base).toBe('')
  })
})
