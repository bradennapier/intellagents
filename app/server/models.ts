/** Reads the models visible to Ask's proxy credential. @packageDocumentation */
import { readFile } from 'node:fs/promises'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { createModel, extendAdapter, type AnyTextAdapter } from '@tanstack/ai'
import { z } from 'zod'
import type { ModelInfo } from '../shared/contract'
import { RequestError } from './errors'
import { HttpStatus, type ServerConfig } from './constants'

const proxyCatalogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      owned_by: z.string().optional(),
      display_name: z.string().optional(),
    }),
  ),
})
const previousDefault = 'claude-opus-5-5'

/**
 * The message when no model provider is set. The Ask dock shows it as it is (`app/src/ask/AskDock.tsx`).
 * - A local install sets the provider with `./intellagents ask` (`ASK_BASE_URL` and the key file).
 */
export const ASK_NOT_CONNECTED =
  'Ask is not connected to a model provider. Run ./intellagents ask in the project folder to connect one.'

async function proxyConnection(config: ServerConfig) {
  const apiKey = config.proxyBaseUrl && config.proxyKeyFile ? (await readFile(config.proxyKeyFile, 'utf8')).trim() : ''
  if (!apiKey) throw new RequestError(ASK_NOT_CONNECTED, HttpStatus.ServiceUnavailable)
  return { apiKey, baseURL: config.proxyBaseUrl.replace(/\/+$/, '') }
}

async function catalog(connection: Awaited<ReturnType<typeof proxyConnection>>): Promise<ModelInfo[]> {
  try {
    const response = await fetch(connection.baseURL + '/v1/models', {
      headers: { Authorization: 'Bearer ' + connection.apiKey },
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    })
    if (!response.ok) throw new Error('Proxy request failed.')
    const { data } = proxyCatalogSchema.parse(await response.json())
    const models = new Map<string, ModelInfo>()
    for (const raw of data) {
      const provider = raw.owned_by || 'proxy'
      const imageOnly = provider === 'openai' && raw.id.startsWith('gpt-image-')
      models.set(raw.id, {
        id: raw.id,
        label: raw.display_name || raw.id,
        provider,
        ...(imageOnly && { unavailableReason: 'Image generation only' }),
      })
    }
    // The proxy can return these rows in a different order on each request.
    return Array.from(models.values()).sort(
      (a, b) =>
        Number(!!a.unavailableReason) - Number(!!b.unavailableReason) ||
        Number(b.id === previousDefault) - Number(a.id === previousDefault) ||
        a.id.localeCompare(b.id),
    )
  } catch {
    throw new RequestError('The proxy model list is unavailable. Try again shortly.', HttpStatus.BadGateway)
  }
}

export async function listProxyModels(config: ServerConfig): Promise<ModelInfo[]> {
  return catalog(await proxyConnection(config))
}

export function requireChatModel(models: readonly ModelInfo[], id?: string): ModelInfo {
  const model =
    id === undefined ? models.find((item) => !item.unavailableReason) : models.find((item) => item.id === id)
  if (!model || model.unavailableReason) throw new RequestError('Choose an available chat model from the proxy list.')
  return model
}

export async function resolveModel(
  id: string,
  config: ServerConfig,
): Promise<{ info: ModelInfo; adapter: AnyTextAdapter }> {
  const connection = await proxyConnection(config)
  const info = requireChatModel(await catalog(connection), id)
  const { baseURL, apiKey } = connection
  const customModels = [createModel(info.id, ['text'])]
  const adapter =
    info.provider === 'anthropic'
      ? extendAdapter(createAnthropicChat, customModels)(info.id, apiKey, { baseURL, auth: 'api-key' })
      : extendAdapter(createOpenaiChatCompletions, customModels)(info.id, apiKey, { baseURL: baseURL + '/v1' })
  return { info, adapter }
}
