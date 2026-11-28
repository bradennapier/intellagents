import { fetchServerSentEvents } from '@tanstack/ai-react'
import { describe, expect, it } from 'vitest'
import { AskHeartbeat } from '../../shared/ask-stream'
import { AskAction, AskConnectionLost, AskFailure, createErrorKeeper, describeAskError, watchHeartbeat } from './errors'

const encoder = new TextEncoder()
const event = (id: string, chunk: object) => encoder.encode(`id: ${id}\ndata: ${JSON.stringify(chunk)}\n\n`)
/** A heartbeat interval of 20 ms: the watchdog cuts after 20 × {@link AskHeartbeat.MissedBeats} ms. */
const sse = (interval?: string) => ({
  'Content-Type': 'text/event-stream',
  ...(interval && { [AskHeartbeat.Header]: interval }),
})
/** An event stream that sends its first bytes and then nothing, as behind a proxy that kept the browser side open after the server died. */
const silentAfter = (...bytes: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of bytes) controller.enqueue(part)
    },
  })
const later = (ms: number) => new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms))

describe('Ask heartbeat watchdog', () => {
  it('cuts a silent stream from a server that sends heartbeats, with a lost connection', async () => {
    const stalls: string[] = []
    const response = watchHeartbeat(
      new Response(silentAfter(encoder.encode(': keep-alive\n\n')), { headers: sse('20') }),
      { onStall: () => stalls.push('stall'), onBytes: () => stalls.push('bytes') },
    )
    const reader = response.body!.getReader()
    await expect(reader.read()).resolves.toMatchObject({ done: false })
    await expect(reader.read()).rejects.toBeInstanceOf(AskConnectionLost)
    expect(stalls).toEqual(['bytes', 'stall'])
  })

  it('never cuts a stream without the heartbeat header, or an answer that is not an event stream', async () => {
    const quiet = watchHeartbeat(new Response(silentAfter(encoder.encode('data: {}\n\n')), { headers: sse() }), {
      onStall: () => {
        throw new Error('cut')
      },
      onBytes: () => {},
    })
    const reader = quiet.body!.getReader()
    await reader.read()
    await expect(Promise.race([reader.read(), later(150)])).resolves.toBe('pending')
    await reader.cancel()
    const json = new Response('{"messages":[]}', {
      headers: { 'Content-Type': 'application/json', [AskHeartbeat.Header]: '20' },
    })
    expect(watchHeartbeat(json, { onStall: () => {}, onBytes: () => {} })).toBe(json)
  })

  it('reconnects a silent reply with Last-Event-ID and clears the stall when bytes arrive', async () => {
    const requests: Headers[] = []
    const keeper = createErrorKeeper(async (_input, init) => {
      requests.push(new Headers(init?.headers))
      if (requests.length === 1)
        return new Response(silentAfter(event('e1', { type: 'RUN_STARTED', threadId: 't', runId: 'r' })), {
          headers: sse('20'),
        })
      return new Response(event('e2', { type: 'RUN_FINISHED', threadId: 't', runId: 'r', finishReason: 'stop' }), {
        headers: sse('20'),
      })
    })
    const stallSeen: boolean[] = []
    keeper.subscribe(() => stallSeen.push(keeper.stalled()))
    const connection = fetchServerSentEvents('/api/chat', {
      fetchClient: keeper.fetchClient,
      reconnect: { budgetMs: 5_000, initialDelayMs: 1, maxDelayMs: 5 },
    })
    const types: string[] = []
    for await (const chunk of connection.connect(
      [{ id: 'q', role: 'user', parts: [{ type: 'text', content: 'Question' }] }],
      undefined,
      undefined,
      { threadId: 't', runId: 'r' },
    ))
      types.push(chunk.type)
    expect(types).toEqual(['RUN_STARTED', 'RUN_FINISHED'])
    expect(requests).toHaveLength(2)
    expect(requests[1]?.get('Last-Event-ID')).toBe('e1')
    expect(stallSeen).toEqual([true, false])
  })

  it('offers Reconnect, never Retry, when the stream stops before its first event', () => {
    const beforeFirstEvent = Object.assign(
      new Error('Stream response body read failed', { cause: new AskConnectionLost() }),
      { name: 'StreamReadError' },
    )
    expect(describeAskError(beforeFirstEvent)).toMatchObject({
      failure: AskFailure.Connection,
      action: AskAction.Reconnect,
    })
    const fetchFailed = Object.assign(
      new Error('Stream response body read failed', { cause: new TypeError('Failed to fetch') }),
      { name: 'StreamReadError' },
    )
    expect(describeAskError(fetchFailed)).toMatchObject({ failure: AskFailure.Connection, action: AskAction.Reconnect })
  })
})
