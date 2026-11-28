/**
 * @packageDocumentation
 * Turns every Ask failure into a plain message and one recovery action.
 * <agent>
 * - `describeAskError` is the only place that reads error types from TanStack AI. The chat client does not export `StreamHttpError` or `StreamReadError`, so this file checks `name` and `status`.
 * - A silent reply stream (a proxy kept the connection open after the server died, or the computer slept) is cut by {@link watchHeartbeat}. TanStack AI then reconnects with `Last-Event-ID`.
 * - Recovery: {@link AskAction.Reconnect} remounts the Ask runtime (`AskDock.tsx` `AskSession`), which hydrates the thread from the server and rejoins a reply that still runs. {@link AskAction.Retry} sends the last question again (`chat.reload()`). Never use Retry for a lost connection: the server can still run the first reply.
 * </agent>
 */
import { DurableStreamIncompleteError, StreamReconnectLimitError, StreamTruncatedError } from '@tanstack/ai-react'
import { AskHeartbeat } from '../../shared/ask-stream'
import { plainDatabaseText } from '../../shared/database-errors'

/** What the reader can do about a failure. The banner in `Thread.tsx` shows one button per action. */
export const AskAction = {
  /** Load the thread from the server again and rejoin the running reply. Nothing is sent again. */
  Reconnect: 'reconnect',
  /** Send the last question again: the model writes a new reply. */
  Retry: 'retry',
} as const
export type AskAction = (typeof AskAction)[keyof typeof AskAction]

/** Why Ask failed, as far as the browser can tell. */
export const AskFailure = {
  /** The browser has no network. Ask reconnects by itself when the network is back. */
  Offline: 'offline',
  /** The event stream of a reply stopped and did not come back within the reconnect budget. The reply can still run on the server. */
  Connection: 'connection',
  /** The server or the database cannot answer now (HTTP 502, 503 or 504, or a temporary database failure). The same action can work a little later. */
  Temporary: 'temporary',
  /** The saved thread changed in another tab or by another reply (HTTP 409). */
  Conflict: 'conflict',
  /** Any other failure: the model request, a refused question or an unknown error. */
  Other: 'other',
} as const
export type AskFailure = (typeof AskFailure)[keyof typeof AskFailure]

/** A failure in the words that the banner shows. */
export interface AskProblem {
  failure: AskFailure
  message: string
  action: AskAction
}

/** The HTTP statuses that a proxy or a restarting server sends. TanStack AI reconnects a reply on these too. */
const TEMPORARY_STATUSES: ReadonlySet<number> = new Set([408, 429, 502, 503, 504])

/** The body that the Ask server sends with an error (`server/entry.ts`). */
export interface ServerErrorBody {
  status: number
  message: string
  temporary: boolean
}

/** Reads `{ error, temporary }` from an error answer of the Ask server. A body that is not JSON gives `undefined`. */
export function readServerError(status: number, text: string): ServerErrorBody | undefined {
  try {
    const body: unknown = JSON.parse(text)
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' && body.error.trim()) {
      const plain = plainDatabaseText(body.error)
      const temporary = ('temporary' in body && body.temporary === true) || TEMPORARY_STATUSES.has(status)
      return { status, message: plain?.message ?? body.error.trim(), temporary }
    }
  } catch {
    /* A proxy page is HTML: the status alone describes it. */
  }
  return undefined
}

/** The message for an HTTP status with no readable body: a proxy answered for a server that is down or restarting. */
export function statusMessage(status: number): string {
  if (status === 401 || status === 403) return 'Your sign-in ended. Sign in again, then try again.'
  if (TEMPORARY_STATUSES.has(status))
    return `The Ask server did not answer (HTTP ${status}). It can be restarting. Ask tries again by itself. You can also try again now.`
  return `The Ask server refused the request (HTTP ${status}).`
}

const offline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false

/** True for the error of a `fetch` that got no answer at all (DNS, a refused connection, no network). */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError && /fetch|network|load failed/i.test(error.message)
}

/**
 * True for TanStack AI's `StreamReadError` (not exported by the package): the fetch got no answer, or the body of the event stream broke.
 * - TanStack AI reconnects on it after the first event id. Before the first event id it throws it to the chat, so the banner must offer Reconnect, never Retry.
 */
function isStreamReadError(error: unknown): boolean {
  return error instanceof Error && error.name === 'StreamReadError'
}

/** The status of a TanStack AI `StreamHttpError` (not exported by the package), else `undefined`. */
function streamStatus(error: unknown): number | undefined {
  return error instanceof Error &&
    error.name === 'StreamHttpError' &&
    'status' in error &&
    typeof error.status === 'number'
    ? error.status
    : undefined
}

/**
 * The plain message and the recovery action for an Ask failure.
 * - `lastServerError` is the body of the last error answer on this connection ({@link createErrorKeeper}). TanStack AI drops it and keeps only "HTTP error! status: 503".
 */
export function describeAskError(error: unknown, lastServerError?: ServerErrorBody): AskProblem {
  if (offline())
    return {
      failure: AskFailure.Offline,
      message: 'You are offline. Ask reconnects when the network is back. A reply keeps running on the server.',
      action: AskAction.Reconnect,
    }
  if (
    error instanceof StreamReconnectLimitError ||
    error instanceof DurableStreamIncompleteError ||
    error instanceof StreamTruncatedError ||
    error instanceof AskConnectionLost ||
    isStreamReadError(error)
  ) {
    return {
      failure: AskFailure.Connection,
      message: 'The connection to the reply was lost. The reply can still run on the server. Reconnect to load it.',
      action: AskAction.Reconnect,
    }
  }
  const status = streamStatus(error) ?? (error instanceof AskHttpError ? error.status : undefined)
  if (status !== undefined) {
    const body = lastServerError?.status === status ? lastServerError : undefined
    if (status === 409)
      return {
        failure: AskFailure.Conflict,
        message: body?.message ?? 'The saved thread changed. Load it again to see its current state.',
        action: AskAction.Reconnect,
      }
    const message = body?.message ?? (error instanceof AskHttpError ? error.message : statusMessage(status))
    if (body?.temporary || TEMPORARY_STATUSES.has(status))
      return { failure: AskFailure.Temporary, message, action: AskAction.Retry }
    return { failure: AskFailure.Other, message, action: AskAction.Retry }
  }
  if (isNetworkError(error))
    return {
      failure: AskFailure.Connection,
      message: 'Ask could not reach the server. Check the network, then reconnect.',
      action: AskAction.Reconnect,
    }
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const plain = plainDatabaseText(text)
  if (plain) return { failure: AskFailure.Temporary, message: plain.message, action: AskAction.Retry }
  return {
    failure: AskFailure.Other,
    message: text.trim() || 'Ask could not finish the reply. Try again.',
    action: AskAction.Retry,
  }
}

/**
 * An error answer of an Ask REST route (`api.ts`, `saved/api.ts`), with the server's plain message.
 * - `temporary`: the same request can work a little later ({@link readServerError}).
 * - HTTP 503 with "The Ask agent is not deployed." comes from the explorer when the Ask module is missing (`explorer/lib/app.mjs`).
 */
export class AskHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly temporary: boolean = TEMPORARY_STATUSES.has(status),
  ) {
    super(message)
    this.name = 'AskHttpError'
  }
}

/** The connection broke while a reply streamed, with no error from TanStack AI (for example a browser that went offline). */
export class AskConnectionLost extends Error {
  constructor() {
    super('The connection to the reply was lost.')
    this.name = 'AskConnectionLost'
  }
}

/**
 * Cuts an Ask event stream that sends no byte for {@link AskHeartbeat.MissedBeats} heartbeat intervals, with {@link AskConnectionLost}.
 * - Only a `text/event-stream` answer with the header {@link AskHeartbeat.Header} is watched. A server without heartbeats, the thread JSON and error answers pass through unchanged.
 * - The clock runs only while the stream waits for the network. A reader that is busy with earlier bytes never trips it.
 * - The cut is an error, not a cancel: TanStack AI reads a cancel as a clean end, and an error as `StreamReadError`, which reconnects with `Last-Event-ID`.
 * - `onStall` runs at the cut. `onBytes` runs on each byte that arrives.
 */
export function watchHeartbeat(response: Response, hooks: { onStall: () => void; onBytes: () => void }): Response {
  const interval = Number(response.headers.get(AskHeartbeat.Header))
  const body = response.body
  if (!body || !(interval > 0) || !response.headers.get('content-type')?.includes('text/event-stream')) return response
  const limit = interval * AskHeartbeat.MissedBeats
  const reader = body.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  let waitingSince: number | undefined
  let cut = false
  const watched = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        waitingSince = Date.now()
        const check = () => {
          if (cut || waitingSince === undefined) return
          const waited = Date.now() - waitingSince
          if (waited < limit) {
            timer = setTimeout(check, limit - waited)
            return
          }
          cut = true
          hooks.onStall()
          controller.error(new AskConnectionLost())
          reader.cancel(new AskConnectionLost()).catch(() => {})
        }
        timer = setTimeout(check, limit)
        try {
          const { done, value } = await reader.read()
          clearTimeout(timer)
          waitingSince = undefined
          if (cut) return
          if (done) {
            controller.close()
            return
          }
          hooks.onBytes()
          controller.enqueue(value)
        } catch (error) {
          clearTimeout(timer)
          waitingSince = undefined
          if (!cut) controller.error(error)
        }
      },
      cancel(reason) {
        clearTimeout(timer)
        cut = true
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(watched, { status: response.status, statusText: response.statusText, headers: response.headers })
}

/**
 * A `fetch` for the chat connection that keeps the body of the last error answer and watches each reply stream ({@link watchHeartbeat}).
 * - TanStack AI throws "HTTP error! status: 503 …" for any error answer and drops the body. The server's plain message ("The database does not have enough memory …", "A reply is already in progress …") lives in that body.
 * - `stalled()` is true from a cut of a silent stream until the next byte of any reply stream, or until `clear()`. `subscribe` tells a view when it changes.
 */
export function createErrorKeeper(base: typeof fetch = (...args) => fetch(...args)) {
  let last: ServerErrorBody | undefined
  let stalled = false
  const listeners = new Set<() => void>()
  const setStalled = (value: boolean) => {
    if (stalled === value) return
    stalled = value
    for (const listener of listeners) listener()
  }
  const hooks = { onStall: () => setStalled(true), onBytes: () => setStalled(false) }
  const fetchClient: typeof fetch = async (input, init) => {
    const response = await base(input, init)
    if (response.ok) return watchHeartbeat(response, hooks)
    const text = await response
      .clone()
      .text()
      .catch(() => '')
    last = readServerError(response.status, text) ?? {
      status: response.status,
      message: statusMessage(response.status),
      temporary: TEMPORARY_STATUSES.has(response.status),
    }
    return response
  }
  return {
    fetchClient,
    last: () => last,
    clear: () => {
      last = undefined
      setStalled(false)
    },
    stalled: () => stalled,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
