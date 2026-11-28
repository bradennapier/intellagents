import { z } from 'zod'
import { apiPath } from '../data/api-path'
import { createThreadSchema, modelInfoSchema, type ModelInfo, type StoredMessage } from '../../shared/contract'
import { storedMessageSchema } from '../../shared/history'
import {
  scopedThreadSchema,
  updateScopedThreadSchema,
  type ScopedThread,
  type ThreadUpdate,
} from '../../shared/threads'
import { AskHttpError, readServerError, statusMessage } from './errors'

/** REST routes of the Ask server (`app/server/`). The explorer authenticates the request before it reaches Ask. */
export const AskRoute = {
  Threads: apiPath('/api/ai/threads'),
  Models: apiPath('/api/ai/models'),
  Chat: apiPath('/api/chat'),
  Cancel: apiPath('/api/ai/chat/cancel'),
  Schema: apiPath('/api/ai/schema'),
} as const

const threadRoute = (threadId: string) => `${AskRoute.Threads}/${encodeURIComponent(threadId)}`

/**
 * What the Ask page reads and writes. {@link createHttpApi} talks to the server; `demo.ts` serves fixtures with the same shapes.
 *
 * <agent>
 * - The thread list and TanStack chat client use this interface for both live and demo data.
 * - The chat handler saves each reply in ClickHouse before it sends the final stream event.
 * </agent>
 */
export interface AskApi {
  /** Newest first: the private threads of this account and every shared thread. Includes archived threads; the list adapter sorts them by `archived`. */
  listThreads(): Promise<ScopedThread[]>
  createThread(input: z.infer<typeof createThreadSchema>): Promise<ScopedThread>
  /** A `scope` change works only for the account that started the thread (HTTP 403 otherwise). */
  updateThread(threadId: string, patch: ThreadUpdate): Promise<void>
  /** Sets `deleted = 1` on the server. */
  deleteThread(threadId: string): Promise<void>
  /** Ordered by `seq`. */
  listMessages(threadId: string): Promise<StoredMessage[]>
  /** The first model is the default. */
  listModels(): Promise<ModelInfo[]>
}

export { AskHttpError } from './errors'

/**
 * Waits before each new try of a read that failed with a temporary error, in milliseconds: about 31 seconds in all.
 * - The same budget as Fable's data client (`data/client.ts` `RetryLimit.Gateway`), so Ask and the pages heal together after a server restart.
 */
export const READ_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16_000]

/** True when a failed request can work later with no change: a network fault or a temporary answer ({@link AskHttpError.temporary}). */
export function isRetryable(error: unknown): boolean {
  return error instanceof AskHttpError ? error.temporary : error instanceof TypeError
}

/**
 * Runs `attempt` again after each delay while it fails with a retryable error.
 * - Waits for the `online` event first when the browser is offline, so a delay is not spent with no network.
 */
export async function withReadRetry<T>(
  attempt: () => Promise<T>,
  delays: readonly number[] = READ_RETRY_DELAYS_MS,
  wait: (ms: number) => Promise<void> = waitForNetwork,
): Promise<T> {
  for (let index = 0; ; index++) {
    try {
      return await attempt()
    } catch (error) {
      const delay = delays[index]
      if (delay === undefined || !isRetryable(error)) throw error
      await wait(delay)
    }
  }
}

function waitForNetwork(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      removeEventListener('online', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (navigator.onLine === false) addEventListener('online', done, { once: true })
  })
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    const body = readServerError(response.status, text)
    throw new AskHttpError(response.status, body?.message ?? statusMessage(response.status), body?.temporary)
  }
  if (response.status === 204) return schema.parse(undefined)
  return schema.parse(await response.json())
}

/** A read with {@link withReadRetry}. Writes are never sent twice. */
const read = <T>(path: string, schema: z.ZodType<T>): Promise<T> => withReadRetry(() => request(path, schema))

const ignoreBody = z.unknown().transform(() => undefined)

export function createHttpApi(): AskApi {
  return {
    listThreads: () => read(AskRoute.Threads, z.array(scopedThreadSchema)),
    createThread: (input) =>
      request(AskRoute.Threads, scopedThreadSchema, {
        method: 'POST',
        body: JSON.stringify(createThreadSchema.parse(input)),
      }),
    updateThread: (threadId, patch) =>
      request(threadRoute(threadId), ignoreBody, {
        method: 'PATCH',
        body: JSON.stringify(updateScopedThreadSchema.parse(patch)),
      }),
    deleteThread: (threadId) => request(threadRoute(threadId), ignoreBody, { method: 'DELETE' }),
    listMessages: (threadId) => read(`${threadRoute(threadId)}/messages`, z.array(storedMessageSchema)),
    listModels: () => request(AskRoute.Models, z.array(modelInfoSchema)),
  }
}
