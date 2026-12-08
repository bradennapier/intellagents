/**
 * The AI call routes (`app/server/ai-calls.ts`): the call queue, the call log and the stop route.
 * <agent>Each route answers 403 with {@link AI_CALLS_OWNER_ONLY} to an account that is not an owner. `requestJson` throws that text as the error message.</agent>
 * @packageDocumentation
 */
import {
  AI_CALLS_OWNER_ONLY,
  type AiCallHistory,
  type AiCallHistoryQuery,
  aiCallHistorySchema,
  type AiCallLiveList,
  aiCallLiveListSchema,
  AiCallPath,
  type AiCallStopRequest,
  type AiCallStopResult,
  aiCallStopResultSchema,
} from '../../shared/ai-calls'
import { requestJson } from './account'
import { apiPath } from './api-path'

/** The query keys of the AI calls page. Invalidate {@link aiCallKeys.all} after a stop. */
export const aiCallKeys = {
  all: ['ai-calls'] as const,
  live: ['ai-calls', 'live'] as const,
  history: (feature: string, status: string) => ['ai-calls', 'history', feature, status] as const,
}

/** The refresh time of the live lists while the page is open (spec M1 item 6). */
export const LIVE_REFRESH_MS = 2_000

/** True for the 403 answer of an account that is not an owner. */
export const isOwnerOnly = (error: unknown): boolean => error instanceof Error && error.message === AI_CALLS_OWNER_ONLY

export const fetchLiveCalls = (signal?: AbortSignal): Promise<AiCallLiveList> =>
  requestJson(apiPath(AiCallPath.Live), aiCallLiveListSchema, signal ? { signal } : {})

/** One page of the call log. An empty value of `query` applies no filter. */
export function fetchCallHistory(query: AiCallHistoryQuery, signal?: AbortSignal): Promise<AiCallHistory> {
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== ''))
  return requestJson(
    `${apiPath(AiCallPath.History)}${params.size ? `?${params}` : ''}`,
    aiCallHistorySchema,
    signal ? { signal } : {},
  )
}

export const stopCalls = (target: AiCallStopRequest): Promise<AiCallStopResult> =>
  requestJson(apiPath(AiCallPath.Stop), aiCallStopResultSchema, { method: 'POST', body: JSON.stringify(target) })
