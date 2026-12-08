/** Reads the model lists of the providers and makes the adapter of one model choice. @packageDocumentation */
import { readFile } from 'node:fs/promises'
import type { AnyTextAdapter } from '@tanstack/ai'
import { z } from 'zod'
import type { ModelInfo } from '../shared/contract'
import { createTextAdapter } from '../shared/model-adapter'
import { INSTALLER_PROVIDER, ProviderKind, type ModelChoice } from '../shared/providers'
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
/** The `anthropic-version` header of the Anthropic API. */
export const ANTHROPIC_VERSION = '2023-06-01'
/** The name of {@link INSTALLER_PROVIDER} in model pickers and in Settings. */
export const INSTALLER_NAME = 'Installer'

/**
 * The message when no model provider is set. The Ask dock shows it as it is (`app/src/ask/AskDock.tsx`).
 * - An owner adds a provider in Settings, or runs `./intellagents ask` (`ASK_BASE_URL` and the key file).
 */
export const ASK_NOT_CONNECTED =
  'Ask is not connected to a model provider. An owner can add one in Settings, AI providers, or run ./intellagents ask in the project folder.'

/**
 * One provider with its key. Server code only: no answer, log or ClickHouse row gets `apiKey`.
 * <agent>The browser gets a provider through `providerView` in `providers.ts` only. It never gets `baseURL` of a provider with a key.</agent>
 */
export interface ProviderConnection {
  id: string
  name: string
  kind: ProviderKind
  /** The base address with no `/v1` and no `/` at the end. */
  baseURL: string
  /** Empty for a provider with no key. */
  apiKey: string
}

/** The `./intellagents ask` connection. It needs an address and a key, as before providers. */
export async function installerConnection(config: ServerConfig): Promise<ProviderConnection | undefined> {
  if (!config.proxyBaseUrl || !config.proxyKeyFile) return undefined
  const apiKey = (await readFile(config.proxyKeyFile, 'utf8')).trim()
  if (!apiKey) return undefined
  return {
    id: INSTALLER_PROVIDER,
    name: INSTALLER_NAME,
    kind: ProviderKind.OpenAiCompatible,
    baseURL: config.proxyBaseUrl.replace(/\/+$/, ''),
    apiKey,
  }
}

/** The headers of `GET {base}/v1/models` for each provider kind. With no key, no key header. */
export function catalogHeaders(kind: ProviderKind, apiKey: string): Record<string, string> {
  if (kind === ProviderKind.AnthropicCompatible)
    return { 'anthropic-version': ANTHROPIC_VERSION, ...(apiKey && { 'x-api-key': apiKey }) }
  return apiKey ? { Authorization: 'Bearer ' + apiKey } : {}
}

/**
 * One `GET {base}/v1/models` call. It throws on a network failure and after `timeoutMs`.
 * - An Anthropic-compatible provider gets `limit=1000`, because its list has pages of 20 by default.
 */
export function requestCatalog(
  connection: Pick<ProviderConnection, 'kind' | 'baseURL' | 'apiKey'>,
  timeoutMs = 5000,
): Promise<Response> {
  const query = connection.kind === ProviderKind.AnthropicCompatible ? '?limit=1000' : ''
  return fetch(connection.baseURL + '/v1/models' + query, {
    headers: catalogHeaders(connection.kind, connection.apiKey),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  })
}

/** The model rows of a `/v1/models` answer. It throws when the body is not a model list. */
export const catalogRows = (body: unknown) => proxyCatalogSchema.parse(body).data

async function catalog(connection: ProviderConnection): Promise<ModelInfo[]> {
  try {
    const response = await requestCatalog(connection)
    if (!response.ok) throw new Error('Proxy request failed.')
    const models = new Map<string, ModelInfo>()
    for (const raw of catalogRows(await response.json())) {
      const provider = connection.kind === ProviderKind.AnthropicCompatible ? 'anthropic' : raw.owned_by || 'proxy'
      const imageOnly = provider === 'openai' && raw.id.startsWith('gpt-image-')
      models.set(raw.id, {
        id: raw.id,
        label: raw.display_name || raw.id,
        provider,
        providerId: connection.id,
        providerName: connection.name,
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
    throw new RequestError(
      `The model list of ${connection.name} is unavailable. Try again shortly.`,
      HttpStatus.BadGateway,
    )
  }
}

/**
 * The models of every provider, for `GET /api/ai/models`.
 * - A provider that fails is left out, and the log gets its ID only. When every provider fails, it throws 502.
 * - `askModel` (the Ask feature model) comes first, because the client takes the first available model as the default.
 */
export async function listModels(
  connections: readonly ProviderConnection[],
  askModel: ModelChoice | null = null,
  log: Pick<Console, 'warn'> = console,
): Promise<ModelInfo[]> {
  if (!connections.length) throw new RequestError(ASK_NOT_CONNECTED, HttpStatus.ServiceUnavailable)
  const results = await Promise.allSettled(connections.map(catalog))
  const lists = results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return [result.value]
    log.warn('A model provider did not give its model list.', connections[index]?.id)
    return []
  })
  if (!lists.length) throw (results[0] as PromiseRejectedResult).reason
  const models = lists.flat()
  const first = askModel
    ? models.findIndex(
        (item) => item.providerId === askModel.provider && item.id === askModel.model && !item.unavailableReason,
      )
    : -1
  return first > 0 ? [models[first]!, ...models.slice(0, first), ...models.slice(first + 1)] : models
}

/** The model `id` of `provider`, or of any provider when `provider` is absent. No `id`: the first available model. */
export function requireChatModel(models: readonly ModelInfo[], id?: string, provider?: string): ModelInfo {
  const model =
    id === undefined
      ? models.find((item) => !item.unavailableReason)
      : models.find((item) => item.id === id && (provider === undefined || item.providerId === provider))
  if (!model || model.unavailableReason) throw new RequestError('Choose an available chat model from the model list.')
  return model
}

/**
 * The adapter of one model choice.
 * - No `provider`: the first provider whose list has the model, so a client of the time before providers keeps working.
 * - A removed provider: 409, so the client asks for another model.
 */
export async function resolveModel(
  choice: { model: string; provider?: string | undefined },
  connections: readonly ProviderConnection[],
): Promise<{ info: ModelInfo; adapter: AnyTextAdapter }> {
  if (!connections.length) throw new RequestError(ASK_NOT_CONNECTED, HttpStatus.ServiceUnavailable)
  let models: ModelInfo[]
  if (choice.provider === undefined) models = await listModels(connections)
  else {
    const connection = connections.find((item) => item.id === choice.provider)
    if (!connection)
      throw new RequestError('The provider of this model was removed. Choose another model.', HttpStatus.Conflict)
    models = await catalog(connection)
  }
  const info = requireChatModel(models, choice.model, choice.provider)
  const connection = connections.find((item) => item.id === info.providerId)
  if (!connection) throw new RequestError('Choose an available chat model from the model list.')
  return { info, adapter: createTextAdapter(info, connection) }
}
