/** Replay saved Ask events without starting a second model request. @packageDocumentation */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  EventType,
  RUN_CANCEL_REASON,
  StreamProcessor,
  resumeServerSentEventsResponse,
  type StreamChunk,
  type StreamDurability,
  type UIMessage,
} from '@tanstack/ai'
import { z } from 'zod'
import { AskHeartbeat } from '../shared/ask-stream'
import { pendingThreadInterrupts, readStoredMessage } from '../shared/history'
import { ClickHouseError, QuerySettings } from './clickhouse'
import { AiTable, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'
import { viewerAccount } from './account'
import type { AiStore } from './store'
import { tryStreamLock } from './stream-lock'

const runSchema = z.object({
  run_id: z.string(),
  thread_id: z.string(),
  model: z.string(),
  closed: z.number(),
  created_at: z.string(),
})
/**
 * One row of `ai.stream_runs` without its `base` column.
 * - `base` holds the JSON of the last input message and can be large. Only recovery and the replay of an open run read it ({@link runBase}).
 * <agent>The read loop of a viewer polls the run every 200 ms, and a thread lookup filters a table ordered by `run_id`: neither may read `base`.</agent>
 */
type Run = z.infer<typeof runSchema>
/** The columns of {@link Run}. */
const RUN_COLUMNS = 'run_id, thread_id, model, closed, created_at'
const chunkSchema = z.custom<StreamChunk>((value) => z.object({ type: z.enum(EventType) }).safeParse(value).success)
const interruptedTool = 'No result was saved for this call. Check its status before you try again.'
const restartMessage =
  'The Ask server restarted before the reply finished. Check any unfinished tool calls before you retry.'
export const replySaveFailure = 'The reply could not be saved. Reload this thread.'
const recoveredMessage =
  'Ask recovered the reply from its saved stream. Check any unfinished tool calls before you retry.'
const runIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\r\n]+$/)
const eventPageSize = 256

/** Proxies must pass through each saved event as soon as it is available. */
export const askStreamHeaders = { 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }

/** Retry quick transport failures once. Retried inserts use the same ClickHouse keys. */
async function retryWrite<T>(write: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try {
    return await write()
  } catch (error) {
    if (
      !(error instanceof ClickHouseError) ||
      error.status !== HttpStatus.BadGateway ||
      performance.now() - start >= 1000
    )
      throw error
    await delay(75)
    return write()
  }
}

// Local requests can cancel immediately. Other processes send a durable stop request.
const writers = new Map<string, { threadId: string; abort: AbortController }>()
const recoveries = new Map<string, Promise<boolean>>()

export async function reserveRun(threadId: string, runId: string) {
  runIdSchema.parse(runId)
  const thread = await tryStreamLock('thread', threadId)
  if (!thread) throw new RequestError('A reply is already in progress. Try again when it finishes.', 409)
  const run = await tryStreamLock('run', runId).catch(async (error) => {
    await thread.close()
    throw error
  })
  if (!run) {
    await thread.close()
    throw new RequestError('Another reply is using this run id. Try again.', 409)
  }
  const abort = new AbortController()
  writers.set(runId, { threadId, abort })
  return {
    abort,
    release: async () => {
      writers.delete(runId)
      await Promise.all([thread.close(), run.close()])
    },
  }
}

async function findRun(store: AiStore, where: { runId: string } | { threadId: string }, signal?: AbortSignal) {
  const clause = 'runId' in where ? 'run_id = {runId:String}' : 'thread_id = {threadId:String} AND closed = 0'
  const result = await store.clients.reader.query(
    `SELECT ${RUN_COLUMNS} FROM ${AiTable.StreamRuns} FINAL WHERE ${clause} ORDER BY created_at DESC LIMIT 1`,
    { params: where, signal, settings: QuerySettings.State },
  )
  return result.rows[0] ? runSchema.parse(result.rows[0]) : undefined
}

/** The `base` text of a run: empty once the run has closed. */
async function runBase(store: AiStore, runId: string): Promise<string> {
  const result = await store.clients.reader.query(
    `SELECT base FROM ${AiTable.StreamRuns} FINAL WHERE run_id = {runId:String} LIMIT 1`,
    { params: { runId }, settings: QuerySettings.State },
  )
  return z.string().catch('').parse(result.rows[0]?.base)
}

export function closeUnfinished(messages: UIMessage[]): UIMessage[] {
  return messages.map((message) => {
    if (message.role !== 'assistant') return message
    const complete = new Set(message.parts.flatMap((part) => (part.type === 'tool-result' ? [part.toolCallId] : [])))
    const { askResume: _pending, ...metadata } = message.metadata ?? {}
    const parts = message.parts.flatMap((part): UIMessage['parts'] => {
      if (part.type !== 'tool-call' || complete.has(part.id) || part.output !== undefined) return [part]
      return [
        { ...part, state: 'error' },
        { type: 'tool-result', toolCallId: part.id, content: interruptedTool, error: interruptedTool, state: 'error' },
      ]
    })
    return { ...message, parts, metadata }
  })
}

/** The messages that a run started from. A run that closed between the lookup and this read has no base: then the stored transcript is the answer. */
async function baseMessages(store: AiStore, run: Run, stored?: UIMessage[]): Promise<UIMessage[]> {
  const text = await runBase(store, run.run_id)
  const transcript = async () => stored ?? (await store.listMessages(run.thread_id)).map((row) => row.message)
  if (!text) return transcript()
  const raw: unknown = JSON.parse(text)
  if (Array.isArray(raw)) return raw.map(readStoredMessage)
  const base = z.object({ prefix: z.array(z.string()), last: z.unknown() }).parse(raw)
  const rows = await transcript()
  const byId = new Map(rows.map((message) => [message.id, message]))
  const prefix = base.prefix.map((id) => {
    const message = byId.get(id)
    if (!message) throw new Error('A saved message is missing from the reply history.')
    return message
  })
  return base.last ? [...prefix, readStoredMessage(base.last)] : prefix
}

/** The offset identifies the run as well as the event, so a cursor cannot skip another run's events. */
class ClickHouseStream implements StreamDurability {
  private seq = 0
  private lastChunk: StreamChunk | undefined
  private appendError: Error | undefined
  private finalSave: Promise<StreamChunk> | undefined
  private readonly prefix: string
  constructor(
    private store: AiStore,
    readonly run: Run,
    private offset: string | null,
    private onClose?: () => Promise<void> | void,
  ) {
    this.prefix = `ask.${Buffer.from(run.run_id).toString('base64url')}.`
    if (offset !== null) this.sequence(offset)
  }
  resumeFrom = () => this.offset
  private sequence(offset: string): number {
    if (offset === '-1' || offset === 'now') return 0
    const text = offset.slice(this.prefix.length)
    if (!offset.startsWith(this.prefix) || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)))
      throw new RequestError('This stream position does not belong to this reply.')
    return Number(text)
  }
  async append(chunks: StreamChunk[]) {
    if (this.appendError) throw this.appendError
    const rows = chunks.map((chunk, i) => ({
      run_id: this.run.run_id,
      seq: this.seq + i + 1,
      chunk: JSON.stringify(chunk),
      created_at: this.run.created_at,
    }))
    try {
      await retryWrite(() => this.store.clients.agent.insert(AiTable.StreamChunks, rows))
    } catch {
      // The insert might have reached ClickHouse even when its response was lost.
      // Keep these sequence numbers reserved. Recovery reads the actual journal.
      this.appendError = new Error('Ask could not save the stream. Reload this thread.')
      writers.get(this.run.run_id)?.abort.abort(this.appendError)
      throw this.appendError
    }
    this.seq += rows.length
    this.lastChunk = chunks.at(-1) ?? this.lastChunk
    return rows.map((row) => this.prefix + row.seq)
  }
  private async page(after: number, signal?: AbortSignal) {
    const result = await this.store.clients.reader.query(
      `SELECT seq, chunk FROM ${AiTable.StreamChunks} FINAL WHERE run_id = {runId:String} AND seq > {after:UInt64} ORDER BY seq LIMIT ${eventPageSize}`,
      { params: { runId: this.run.run_id, after: String(after) }, signal, settings: QuerySettings.State },
    )
    return result.rows.map((row) => ({
      seq: z.number().int().positive().parse(row.seq),
      chunk: chunkSchema.parse(JSON.parse(z.string().parse(row.chunk))),
    }))
  }
  private async *storedEvents() {
    let after = 0
    for (;;) {
      const page = await this.page(after)
      for (const event of page) {
        after = event.seq
        yield event
      }
      if (page.length < eventPageSize) return
    }
  }
  async snapshot() {
    const entries: { offset: string; chunk: StreamChunk }[] = []
    for await (const event of this.storedEvents()) entries.push({ offset: this.prefix + event.seq, chunk: event.chunk })
    return entries
  }
  async *read(offset: string, signal?: AbortSignal) {
    let after = this.sequence(offset)
    if (offset === 'now') {
      const { rows } = await this.store.clients.reader.query(
        `SELECT max(seq) AS seq FROM ${AiTable.StreamChunks} WHERE run_id = {runId:String}`,
        { params: { runId: this.run.run_id }, signal, settings: QuerySettings.State },
      )
      after = z.number().int().nonnegative().parse(rows[0]?.seq)
    }
    let nextRecoveryCheck = Date.now() + 2000
    for (;;) {
      if (signal?.aborted) return
      // Read closure before reading chunks. A close always follows the final append.
      const current = await findRun(this.store, { runId: this.run.run_id }, signal)
      if (!current) throw new RequestError('The saved stream expired. Open the thread to read the reply.', 404)
      const page = await this.page(after, signal)
      for (const event of page) {
        after = event.seq
        yield { offset: this.prefix + after, chunk: event.chunk }
      }
      if (page.length >= eventPageSize) continue
      if (current.closed) return
      if (Date.now() >= nextRecoveryCheck && !writers.has(this.run.run_id)) {
        await recoverIfNeeded(this.store, current)
        nextRecoveryCheck = Date.now() + 2000
      }
      await delay(200, undefined, signal ? { signal } : {})
    }
  }
  async saveFinalMessages(messages: UIMessage[], terminal: StreamChunk) {
    if (this.appendError) throw this.appendError
    this.finalSave = retryWrite(() => this.store.persistMessages(this.run.thread_id, this.run.model, messages)).then(
      () => terminal,
    )
    await this.finalSave
  }
  async close() {
    try {
      // The SDK closes delivery on every exit, including a failed append or transcript save.
      // Only discard the base after the transcript and final journal event are recoverable.
      const terminal = await this.finalSave?.catch(() => undefined)
      if (!terminal || this.appendError) return
      // A viewer may already have received a failure. Keep that terminal stable on replay.
      const alreadyEnded =
        this.lastChunk?.type === EventType.RUN_ERROR || JSON.stringify(terminal) === JSON.stringify(this.lastChunk)
      if (!alreadyEnded) await this.append([terminal])
      await retryWrite(() =>
        this.store.clients.agent.insert(AiTable.StreamRuns, [{ ...this.run, closed: 1, base: '' }]),
      )
    } finally {
      await this.onClose?.()
    }
  }
  async recover() {
    const stored = (await this.store.listMessages(this.run.thread_id)).map((row) => row.message)
    const receipt = stored.at(-1)?.metadata?.askDelivery
    const verified = receipt?.runId === this.run.run_id ? chunkSchema.safeParse(receipt.terminal) : undefined
    const processor = verified?.success
      ? null
      : new StreamProcessor({ initialMessages: await baseMessages(this.store, this.run, stored) })
    for await (const event of this.storedEvents()) {
      this.seq = event.seq
      this.lastChunk = event.chunk
      processor?.processChunk(event.chunk)
    }
    if (verified?.success) {
      // The message insert can succeed before the thread metadata insert or final journal write fails.
      await this.saveFinalMessages(stored, verified.data)
    } else {
      if (!processor) throw new Error('Missing the stream recovery processor.')
      processor.finalizeStream()
      const message =
        this.lastChunk?.type === EventType.RUN_ERROR && this.lastChunk.message === replySaveFailure
          ? recoveredMessage
          : restartMessage
      const terminal: StreamChunk =
        this.lastChunk?.type === EventType.RUN_ERROR ? this.lastChunk : { type: EventType.RUN_ERROR, message }
      const messages = closeUnfinished(processor.getMessages())
      messages.push({
        id: `interrupted-${this.run.run_id}`,
        role: 'assistant',
        parts: [{ type: 'text', content: message }],
        metadata: { askDelivery: { runId: this.run.run_id, terminal } },
      })
      await this.saveFinalMessages(messages, terminal)
    }
    await this.close()
  }
}

/** True when the run has closed. A live producer can belong to either service. */
async function recoverIfNeeded(store: AiStore, run: Run) {
  if (run.closed) return true
  if (writers.has(run.run_id)) return false
  let work = recoveries.get(run.run_id)
  if (!work) {
    work = (async () => {
      const lock = await tryStreamLock('thread', run.thread_id)
      if (!lock) return false
      try {
        const current = await findRun(store, { runId: run.run_id })
        if (current && !current.closed) await new ClickHouseStream(store, current, null).recover()
        return true
      } finally {
        await lock.close()
      }
    })().finally(() => recoveries.delete(run.run_id))
    recoveries.set(run.run_id, work)
  }
  return work
}

/** Restore saved messages if their producer has exited. Leave active runs with their current producer. */
export async function recoverSavedThread(store: AiStore, threadId: string): Promise<void> {
  const run = await findRun(store, { threadId })
  if (run) await recoverIfNeeded(store, run)
}

/** The caller holds the thread lock. A previous run still open in the database has lost its producer. */
export async function recoverThread(store: AiStore, threadId: string) {
  const run = await findRun(store, { threadId })
  if (run) await new ClickHouseStream(store, run, null).recover()
}

export async function openStream(
  store: AiStore,
  threadId: string,
  runId: string,
  model: string,
  messages: UIMessage[],
  release: () => Promise<void> | void,
) {
  if (await findRun(store, { runId }))
    throw new RequestError('This run id already belongs to a reply. Reload the thread.', 409)
  // Existing messages live in ai.messages. Only the final input or approval needs a snapshot before it changes.
  const base = JSON.stringify({ prefix: messages.slice(0, -1).map((message) => message.id), last: messages.at(-1) })
  const run: Run = { thread_id: threadId, run_id: runId, model, closed: 0, created_at: new Date().toISOString() }
  await retryWrite(() => store.clients.agent.insert(AiTable.StreamRuns, [{ ...run, base }]))
  const abort = writers.get(runId)?.abort
  let timer: NodeJS.Timeout | undefined
  let closed = false
  async function checkStop() {
    if (writers.get(runId)?.abort !== abort) return
    try {
      const stopped = await store.clients.reader.query(
        `SELECT seq FROM ${AiTable.StreamChunks} WHERE run_id = {runId:String} AND seq = 0 LIMIT 1`,
        { params: { runId }, settings: QuerySettings.State },
      )
      if (!closed && stopped.rows.length) abort?.abort(RUN_CANCEL_REASON)
    } catch {
      /* An unavailable database can be checked again on the next poll. */
    }
    if (!closed && !abort?.signal.aborted) timer = setTimeout(checkStop, 1000).unref()
  }
  if (abort) timer = setTimeout(checkStop, 1000).unref()
  return new ClickHouseStream(store, run, null, async () => {
    closed = true
    clearTimeout(timer)
    await release()
  })
}

const HEARTBEAT = new TextEncoder().encode(': keep-alive\n\n')

/** True when the bytes end a whole server-sent event (a blank line), so a comment line after them cannot split an event. */
function endsEvent(bytes: Uint8Array): boolean {
  return bytes.at(-1) === 0x0a && (bytes.at(-2) === 0x0a || (bytes.at(-2) === 0x0d && bytes.at(-3) === 0x0a))
}

/**
 * Adds a comment line ({@link AskHeartbeat}) when the event stream writes nothing for `intervalMs`.
 * - A heartbeat goes only between whole events. TanStack AI encodes one whole event per chunk, so this is the normal case.
 * - A cancel (the viewer left) goes on to the inner body: the viewer detaches, and the producer keeps running.
 * - The timer stops at the end, on an error and on a cancel.
 */
export function withHeartbeat(
  body: ReadableStream<Uint8Array>,
  intervalMs: number = AskHeartbeat.IntervalMs,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let timer: NodeJS.Timeout | undefined
  let lastWrite = Date.now()
  let atBoundary = true
  let ended = false
  const stop = () => {
    ended = true
    clearTimeout(timer)
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const beat = () => {
        if (ended) return
        if (atBoundary && Date.now() - lastWrite >= intervalMs) {
          try {
            controller.enqueue(HEARTBEAT.slice())
          } catch {
            stop()
            return
          }
          lastWrite = Date.now()
        }
        timer = setTimeout(beat, Math.max(intervalMs - (Date.now() - lastWrite), 10)).unref()
      }
      timer = setTimeout(beat, intervalMs).unref()
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (ended) return
        if (done) {
          stop()
          controller.close()
          return
        }
        lastWrite = Date.now()
        atBoundary = endsEvent(value)
        controller.enqueue(value)
      } catch (error) {
        if (ended) return
        stop()
        controller.error(error)
      }
    },
    async cancel(reason) {
      stop()
      await reader.cancel(reason)
    },
  })
}

/**
 * Sends one Ask event stream with heartbeats ({@link withHeartbeat}) and the header {@link AskHeartbeat.Header}.
 * - Cancelling the delivery body detaches this viewer. Only the explicit Stop route aborts the producer.
 */
export async function sendStream(res: ServerResponse, response: Response) {
  if (!response.body) throw new Error('The reply has no event stream.')
  if (res.destroyed) {
    await response.body.cancel()
    return
  }
  res.writeHead(response.status, {
    ...Object.fromEntries(response.headers),
    [AskHeartbeat.Header]: String(AskHeartbeat.IntervalMs),
  })
  res.flushHeaders()
  try {
    await pipeline(withHeartbeat(response.body), res)
  } catch (error) {
    if (!res.destroyed) throw error
  }
}

export async function readChatStream(req: IncomingMessage, res: ServerResponse, store: AiStore) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const runId = req.headers['x-run-id'] ?? url.searchParams.get('runId')
  const offset = req.headers['last-event-id'] ?? url.searchParams.get('offset')
  if (runId || offset) {
    if (typeof runId !== 'string' || typeof offset !== 'string')
      throw new RequestError('Provide a run id and a stream position.')
    const run = await findRun(store, { runId })
    if (!run) throw new RequestError('The saved stream is unavailable. Open the thread to read the reply.', 404)
    await store.visibleThread(run.thread_id, viewerAccount(req))
    const adapter = new ClickHouseStream(store, run, offset)
    await recoverIfNeeded(store, run)
    await sendStream(res, resumeServerSentEventsResponse({ adapter, headers: askStreamHeaders }))
  } else {
    const threadId = url.searchParams.get('threadId')
    if (!threadId || req.method !== 'GET') throw new RequestError('Provide a thread id to load its reply.')
    await store.visibleThread(threadId, viewerAccount(req))
    const run = await findRun(store, { threadId })
    if (run && !(await recoverIfNeeded(store, run))) {
      return jsonResponse(res, {
        messages: await baseMessages(store, run),
        activeRun: { runId: run.run_id },
        interrupts: null,
      })
    }
    const messages = (await store.listMessages(threadId)).map((row) => row.message)
    jsonResponse(res, { messages, activeRun: null, interrupts: pendingThreadInterrupts(messages) ?? null })
  }
}

/** Stops a run of a thread that `account` may read (`store.ts` `visibleThread`). `account` is `undefined` for a machine request. */
export async function stopChatRun(body: unknown, res: ServerResponse, store: AiStore, account?: string) {
  const { threadId, runId } = z.object({ threadId: z.string().min(1), runId: runIdSchema }).parse(body)
  await store.visibleThread(threadId, account)
  const writer = writers.get(runId)
  if (writer?.threadId === threadId) writer.abort.abort(RUN_CANCEL_REASON)
  else {
    const run = await findRun(store, { runId })
    if (run && !run.closed && run.thread_id === threadId) {
      // Event numbers start at 1. A row at zero requests Stop and is never replayed to the viewer.
      await store.clients.agent.insert(AiTable.StreamChunks, [
        { run_id: runId, seq: 0, chunk: '', created_at: run.created_at },
      ])
    }
  }
  jsonResponse(res, { ok: true })
}
