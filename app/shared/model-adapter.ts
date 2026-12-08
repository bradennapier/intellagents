/**
 * The text adapter of an Ask model: one rule for the Ask server (`app/server/models.ts` `resolveModel`) and the hook analysis eval.
 * <agent>Server code only: this module imports the provider SDKs. Client code must never import it. It imports packages only, so the eval launcher (`server/evals/launch.mjs`) can load it.</agent>
 * @packageDocumentation
 */
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { createModel, extendAdapter, type AnyTextAdapter } from '@tanstack/ai'

/**
 * The key that the SDKs get for a provider with no key: both SDKs refuse an empty key.
 * - The adapter removes the key header, so this value never leaves the server.
 */
const NO_KEY = 'no-key'

/**
 * The adapter of one model of a provider catalog.
 * - `provider` `anthropic`: the Anthropic Messages API at `baseURL`, with the key as an API key.
 * - Any other provider: the OpenAI-compatible chat completions API at `baseURL/v1`.
 * - An empty `apiKey` (a provider with no key): no `x-api-key` or `Authorization` header.
 * - A redirect fails the call: fetch keeps `x-api-key` on a redirect to another origin, so the key must not follow one.
 */
export function createTextAdapter(
  model: { id: string; provider: string },
  connection: { apiKey: string; baseURL: string },
): AnyTextAdapter {
  const customModels = [createModel(model.id, ['text'])]
  const apiKey = connection.apiKey || NO_KEY
  return model.provider === 'anthropic'
    ? extendAdapter(createAnthropicChat, customModels)(model.id, apiKey, {
        baseURL: connection.baseURL,
        auth: 'api-key',
        fetchOptions: { redirect: 'error' },
        ...(!connection.apiKey && { defaultHeaders: { 'x-api-key': null } }),
      })
    : extendAdapter(createOpenaiChatCompletions, customModels)(model.id, apiKey, {
        baseURL: connection.baseURL + '/v1',
        fetchOptions: { redirect: 'error' },
        ...(!connection.apiKey && { defaultHeaders: { Authorization: null } }),
      })
}
