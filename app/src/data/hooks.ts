/**
 * The hook analysis routes (`app/server/hooks.ts`, spec ai-feature-followups M3): the settings, the analysis of chosen hook versions, the hooks with no analysis and the batch.
 * <agent>Each route except `GET` {@link HOOK_SETTINGS_PATH} answers 403 to an account that is not an owner. The error message is the server text. An analysis runs only after an owner click.</agent>
 * @packageDocumentation
 */
import {
  ANALYZE_BATCH_MAX,
  type AnalyzeAllResponse,
  analyzeAllResponseSchema,
  type AnalyzeResponse,
  analyzeResponseSchema,
  HOOK_ANALYZE_ALL_PATH,
  HOOK_ANALYZE_PATH,
  HOOK_PENDING_PATH,
  HOOK_SETTINGS_PATH,
  hookSettingsResponseSchema,
  type HookSettingsResponse,
  type PendingHooks,
  pendingHooksSchema,
} from '../../shared/hook-analysis'
import { AiFeature, type ProvidersAnswer } from '../../shared/providers'
import { requestJson } from './account'
import { apiPath } from './api-path'
import { featureProviderName } from './providers'

/** The query keys of the hook analysis controls. Invalidate {@link hookKeys.pending} after a batch. */
export const hookKeys = {
  settings: ['hook-settings'] as const,
  pending: ['hook-pending'] as const,
}

export const fetchHookSettings = (signal?: AbortSignal): Promise<HookSettingsResponse> =>
  requestJson(apiPath(HOOK_SETTINGS_PATH), hookSettingsResponseSchema, signal ? { signal } : {})

export const fetchPendingHooks = (signal?: AbortSignal): Promise<PendingHooks> =>
  requestJson(apiPath(HOOK_PENDING_PATH), pendingHooksSchema, signal ? { signal } : {})

/** Starts one `batch` work item for each hook key with no analysis. The server answers at once. */
export const startHookBatch = (): Promise<AnalyzeAllResponse> =>
  requestJson(apiPath(HOOK_ANALYZE_ALL_PATH), analyzeAllResponseSchema, { method: 'POST', body: '{}' })

/**
 * Analyzes up to {@link ANALYZE_BATCH_MAX} hook versions and waits for the results.
 * - With no `force`, the server returns the stored `done` analysis of a key and calls no model.
 */
export function analyzeHookVersions(versionIds: readonly string[], force: boolean): Promise<AnalyzeResponse> {
  return requestJson(apiPath(HOOK_ANALYZE_PATH), analyzeResponseSchema, {
    method: 'POST',
    body: JSON.stringify(force ? { versionIds, force } : { versionIds }),
  })
}

/** The line that says what an analysis sends to the model provider (spec ai-feature-followups M3 item 4). */
export function hookPrivacyLine(answer: ProvidersAnswer | undefined): string {
  const provider = featureProviderName(answer, AiFeature.HookAnalysis)
  return provider
    ? `Analyze sends each hook's command, file paths and folder names to ${provider}. Script text goes too only when 'Send script text' is on.`
    : 'Hook analysis has no model. Choose one in Settings, card AI features.'
}
