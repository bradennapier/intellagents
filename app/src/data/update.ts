/**
 * @packageDocumentation The update state of this install (spec in-app-updater, contract C2): `GET /api/update` and `POST /api/update`.
 * - The schemas hold only the fields that the screen reads. Zod drops the other fields of the server answer.
 * - Each enum field is a plain string: an old page and a new server, or the reverse, keep working during an update.
 * - A `report` that fails the schema becomes `null`, so the rest of the `Status` still shows.
 * <agent>
 * - The server: `explorer/lib/updates.mjs` (`status()`, `handleUpdate`). The screen rules: `shell/update/update-model.ts`.
 * - The query data is the page memory ({@link UpdateMemory}), not the raw `Status`. Each fetch result goes through `remember()`.
 * </agent>
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import {
  EMPTY_MEMORY,
  FetchResult,
  type Fetched,
  refetchMs,
  remember,
  type UpdateAction,
  type UpdateMemory,
} from '../shell/update/update-model'
import { accountHeaders, requestJson } from './account'
import { apiPath } from './api-path'
import { fetchJson, HttpError } from './client'

const UPDATE_PATH = apiPath('/api/update')

/** The query key of the update state. Each update control reads the same query. */
export const UPDATE_STATUS_KEY = ['update-status'] as const

/** A fetch that gets no answer in this time counts as failed, so connecting can end on time. */
const FETCH_TIMEOUT_MS = 10_000

const commitSchema = z.object({ sha: z.string(), date: z.string() })

const highlightSchema = z.object({
  title: z.string(),
  parts: z.array(z.string()),
  items: z.array(z.object({ title: z.string(), text: z.string() })),
})

/** `Report` (C3). */
const reportSchema = z.object({
  fetchedAt: z.number().nullable(),
  fetchError: z.string().nullable(),
  state: z.string(),
  reasonCode: z.string().nullable(),
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  current: commitSchema.nullable(),
  latest: commitSchema.nullable(),
  ahead: z.number(),
  changes: z.number(),
  conflicts: z.array(z.string()),
  highlights: z.array(highlightSchema),
  authors: z.number(),
  compareUrl: z.string().nullable(),
  impact: z.object({
    app: z.boolean(),
    database: z.boolean(),
    views: z.array(z.string()).nullable(),
    storedLines: z.number().nullable(),
    collector: z.object({ from: z.string().nullable(), to: z.string() }).nullable(),
  }),
})
export type Report = z.infer<typeof reportSchema>

/** The newest C1 event of one step, without `step`. */
const stepSchema = z.object({
  state: z.string(),
  message: z.string().optional(),
  done: z.number().optional(),
  total: z.number().optional(),
  to: z.string().optional(),
})
export type StepSnapshot = z.infer<typeof stepSchema>

/** `JobSnapshot` (C2): the last update job of the host updater. */
const jobSchema = z.object({
  id: z.string(),
  state: z.string(),
  steps: z.record(z.string(), stepSchema),
  error: z.string().nullable(),
  logTail: z.array(z.string()),
})
export type JobSnapshot = z.infer<typeof jobSchema>

/** `Request` (C2). */
const requestSchema = z.object({ id: z.string(), kind: z.string(), state: z.string() })
export type UpdateRequest = z.infer<typeof requestSchema>

/** `Status` (C2): `{ canUpdate: false }` for another account and before the first poll of the updater. */
export const statusSchema = z.discriminatedUnion('canUpdate', [
  z.object({ canUpdate: z.literal(false) }),
  z.object({
    canUpdate: z.literal(true),
    report: reportSchema.nullable().catch(null),
    updater: z.object({ online: z.boolean() }),
    job: jobSchema.nullable(),
    request: requestSchema.nullable(),
  }),
])
/** A `Status` with `canUpdate: true`: the owner, after the first poll of the updater. */
export type OwnerStatus = Extract<z.infer<typeof statusSchema>, { canUpdate: true }>

const postAnswerSchema = z.object({ request: requestSchema })

/** One fetch of `GET /api/update` as a {@link Fetched} result. A failure never throws, except a cancel of the query. */
async function fetchStatus(signal: AbortSignal): Promise<Fetched> {
  try {
    const status = await fetchJson(UPDATE_PATH, statusSchema, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
      cache: 'no-store',
    })
    return status.canUpdate ? { result: FetchResult.Owner, status } : { result: FetchResult.NoUpdate }
  } catch (error) {
    if (signal.aborted) throw error
    return { result: error instanceof HttpError && error.status === 401 ? FetchResult.SignedOut : FetchResult.Failed }
  }
}

/**
 * The page memory of the update state, refetched at the intervals of `refetchMs()`.
 * - `retry: false`: a failed fetch shows at once.
 * - `now` is the page time of this render. A fetch that changes nothing still renders again, so the ages stay current.
 */
export function useUpdateStatus(): { memory: UpdateMemory; now: number } {
  const queryClient = useQueryClient()
  const { data, dataUpdatedAt } = useQuery({
    queryKey: UPDATE_STATUS_KEY,
    queryFn: async ({ signal }) => {
      const fetched = await fetchStatus(signal)
      return remember(queryClient.getQueryData<UpdateMemory>(UPDATE_STATUS_KEY) ?? EMPTY_MEMORY, fetched, Date.now())
    },
    retry: false,
    refetchInterval: (query) => refetchMs(query.state.data ?? EMPTY_MEMORY, Date.now()),
  })
  return { memory: data ?? EMPTY_MEMORY, now: Math.max(Date.now(), dataUpdatedAt) }
}

/**
 * Asks the host updater for an update or a check (`POST /api/update`).
 * @throws {Error} with the `error` text of a refusal (403, 409 or 503), so the screen shows it as it is.
 */
export async function startUpdate(action: UpdateAction, accountId: string): Promise<UpdateRequest> {
  const answer = await requestJson(UPDATE_PATH, postAnswerSchema, {
    method: 'POST',
    headers: accountHeaders(accountId),
    body: JSON.stringify({ action }),
  })
  return answer.request
}
