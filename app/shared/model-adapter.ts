/**
 * The text adapter of an Ask model: one rule for the Ask server (`app/server/models.ts` `resolveModel`) and the hook analysis eval.
 * <agent>Server code only: this module imports the provider SDKs. Client code must never import it. It imports packages only, so the eval launcher (`server/evals/launch.mjs`) can load it.</agent>
 * @packageDocumentation
 */
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { createModel, extendAdapter, type AnyTextAdapter } from '@tanstack/ai'

/**
 * The adapter of one model of the proxy catalog.
 * - `provider` `anthropic`: the Anthropic Messages API at `baseURL`, with the key as an API key.
 * - Any other provider: the OpenAI-compatible chat completions API at `baseURL/v1`.
 */
export function createTextAdapter(
  model: { id: string; provider: string },
  connection: { apiKey: string; baseURL: string },
): AnyTextAdapter {
  const customModels = [createModel(model.id, ['text'])]
  return model.provider === 'anthropic'
    ? extendAdapter(createAnthropicChat, customModels)(model.id, connection.apiKey, {
        baseURL: connection.baseURL,
        auth: 'api-key',
      })
    : extendAdapter(createOpenaiChatCompletions, customModels)(model.id, connection.apiKey, {
        baseURL: connection.baseURL + '/v1',
      })
}
