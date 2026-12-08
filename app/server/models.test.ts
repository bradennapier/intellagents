/** Check the proxy URLs, credentials, and wire formats with local HTTP fixtures. @packageDocumentation */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { chat } from '@tanstack/ai'
import { ProviderKind } from '../shared/providers'
import { ASK_NOT_CONNECTED, installerConnection, listModels, resolveModel, type ProviderConnection } from './models'
import { Models } from './test-support'

vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }))

const config = {
  clickhouseUrl: '',
  readerPassword: '',
  agentPassword: '',
  proxyBaseUrl: 'https://proxy.invalid/',
  proxyKeyFile: '/test/key-file',
}
/** The connections of a server with only the `./intellagents ask` provider. It reads the key file on each call, as the server does. */
async function installerOnly(settings = config): Promise<ProviderConnection[]> {
  const installer = await installerConnection(settings)
  return installer ? [installer] : []
}
const claudeEvents = [
  {
    type: 'message_start',
    message: {
      id: 'a-1',
      model: Models[0].id,
      role: 'assistant',
      content: [],
      usage: { input_tokens: 2, output_tokens: 0 },
    },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude fixture' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
]

describe('model routing and key rotation', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })
  it('sends each request to its proxy endpoint with the current key and model settings', async () => {
    vi.mocked(readFile).mockResolvedValueOnce('first-test-key\n').mockResolvedValueOnce('second-test-key\n')
    const seen: Request[] = []
    const fetchProxy: typeof fetch = async (input, options) => {
      const request = new Request(input, options)
      if (request.method === 'GET') {
        expect(request.url).toBe('https://proxy.invalid/v1/models')
        expect(request.headers.get('authorization')).toBe(
          seen.length ? 'Bearer second-test-key' : 'Bearer first-test-key',
        )
        return Response.json({ data: Models.map((model) => ({ id: model.id, owned_by: model.provider })) })
      }
      seen.push(request)
      const events =
        seen.length === 1
          ? claudeEvents.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
          : 'data: {"id":"g-1","choices":[{"index":0,"delta":{"content":"GPT fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
      return new Response(events, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    vi.stubGlobal('fetch', fetchProxy)
    for (const [index, info] of [Models[0], Models[1]].entries()) {
      const { adapter } = await resolveModel({ model: info.id, provider: info.providerId }, await installerOnly())
      const result = chat({
        adapter,
        messages: [{ role: 'user', content: 'Say hello.' }],
        threadId: 'thread-1',
        reasoning: 'high',
        modelOptions: index === 0 ? { max_tokens: 777 } : { max_completion_tokens: 777 },
      })
      let text = ''
      for await (const chunk of result) if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
      expect(text).toBe(index === 0 ? 'Claude fixture' : 'GPT fixture')
    }
    expect(readFile).toHaveBeenCalledTimes(2)
    expect(readFile).toHaveBeenCalledWith(config.proxyKeyFile, 'utf8')
    expect(seen.map((request) => new URL(request.url).origin + new URL(request.url).pathname)).toEqual([
      'https://proxy.invalid/v1/messages',
      'https://proxy.invalid/v1/chat/completions',
    ])
    expect(seen[0]?.headers.get('x-api-key')).toBe('first-test-key')
    expect(seen[1]?.headers.get('Authorization')).toBe('Bearer second-test-key')
    expect(await seen[0]?.json()).toMatchObject({
      model: Models[0].id,
      max_tokens: 777,
      output_config: { effort: 'high' },
    })
    expect(await seen[1]?.json()).toMatchObject({
      model: Models[1].id,
      max_completion_tokens: 777,
      reasoning_effort: 'high',
    })
  })
  it('reflects additions and removals and keeps image models visible', async () => {
    vi.mocked(readFile).mockResolvedValue('fixture')
    const additions = [
      { id: 'muse-spark-1.3', owned_by: 'meta' },
      { id: 'gpt-image-2.6', owned_by: 'openai' },
      { id: 'claude-opus-5-5', owned_by: 'anthropic' },
      { id: 'next', owned_by: 'new-provider', display_name: 'Next' },
    ]
    const fetchProxy = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: additions }))
      .mockResolvedValueOnce(Response.json({ data: additions.slice(1) }))
      .mockResolvedValueOnce(Response.json({ data: additions }))
    vi.stubGlobal('fetch', fetchProxy)
    const list = await listModels(await installerOnly())
    expect(list.map((item) => item.id)).toEqual(['claude-opus-5-5', 'muse-spark-1.3', 'next', 'gpt-image-2.6'])
    expect(list[2]).toMatchObject({ label: 'Next', provider: 'new-provider' })
    expect(list[3]?.unavailableReason).toBeTruthy()
    await expect(resolveModel({ model: 'muse-spark-1.3' }, await installerOnly())).rejects.toThrow(
      'available chat model',
    )
    await expect(
      resolveModel({ model: 'gpt-image-2.6', provider: 'installer' }, await installerOnly()),
    ).rejects.toThrow('available chat model')
    expect(fetchProxy).toHaveBeenCalledTimes(3)
  })
  it('reports a failed discovery request without exposing the upstream response', async () => {
    vi.mocked(readFile).mockResolvedValue('fixture')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private upstream error', { status: 503 })))
    await expect(listModels(await installerOnly(), null, { warn: vi.fn() })).rejects.toMatchObject({
      status: 502,
      message: 'The model list of Installer is unavailable. Try again shortly.',
    })
  })
  it('reports Ask as not connected when the key file is empty', async () => {
    vi.mocked(readFile).mockResolvedValueOnce(' \n')
    await expect(resolveModel({ model: Models[0].id }, await installerOnly())).rejects.toMatchObject({
      message: ASK_NOT_CONNECTED,
      status: 503,
    })
  })

  it('reports Ask as not connected when no base address is set, without reading the key file', async () => {
    vi.mocked(readFile).mockClear()
    await expect(listModels(await installerOnly({ ...config, proxyBaseUrl: '' }))).rejects.toMatchObject({
      message: ASK_NOT_CONNECTED,
      status: 503,
    })
    expect(readFile).not.toHaveBeenCalled()
  })
})

describe('the adapter of each provider kind', () => {
  const openAiReply =
    'data: {"id":"g-1","choices":[{"index":0,"delta":{"content":"GPT fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  const claudeReply = claudeEvents.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  const providers: ProviderConnection[] = [
    {
      id: 'anthropic-api',
      name: 'Anthropic',
      kind: ProviderKind.AnthropicCompatible,
      baseURL: 'https://anthropic.invalid',
      apiKey: 'anthropic-test-key',
    },
    {
      id: 'local',
      name: 'Local models',
      kind: ProviderKind.OpenAiCompatible,
      baseURL: 'http://local.invalid',
      apiKey: '',
    },
    {
      id: 'claude-local',
      name: 'Claude gateway',
      kind: ProviderKind.AnthropicCompatible,
      baseURL: 'http://claude.invalid',
      apiKey: '',
    },
    {
      id: 'router',
      name: 'Router',
      kind: ProviderKind.OpenAiCompatible,
      baseURL: 'https://router.invalid/api',
      apiKey: 'router-test-key',
    },
  ]
  const catalogs: Record<string, object[]> = {
    'anthropic.invalid': [{ id: 'claude-opus-5-5', display_name: 'Opus' }],
    'claude.invalid': [{ id: 'claude-opus-5-5', owned_by: 'gateway' }],
    'local.invalid': [{ id: 'llama-4', owned_by: 'library' }],
    'router.invalid': [
      { id: 'x-ai/grok-4', owned_by: 'xai' },
      { id: 'claude-opus-5-5', owned_by: 'anthropic' },
    ],
  }
  function fakeProviders(failing = '') {
    const seen: Request[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
      const request = new Request(input, options)
      seen.push(request)
      const url = new URL(request.url)
      if (url.host === failing) return new Response('upstream failure', { status: 500 })
      if (request.method === 'GET') return Response.json({ data: catalogs[url.host] })
      return new Response(url.pathname.endsWith('/messages') ? claudeReply : openAiReply, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    return seen
  }
  async function send(choice: { provider: string; model: string }) {
    const { info, adapter } = await resolveModel(choice, providers)
    for await (const _ of chat({ adapter, messages: [{ role: 'user', content: 'Say hello.' }], threadId: 'thread-1' }));
    return info
  }
  const path = (request: Request | undefined) => request && new URL(request.url).origin + new URL(request.url).pathname
  afterEach(() => vi.unstubAllGlobals())

  it('uses the Anthropic adapter for each model of an anthropic-compatible provider', async () => {
    const seen = fakeProviders()
    expect(await send({ provider: 'anthropic-api', model: 'claude-opus-5-5' })).toMatchObject({
      provider: 'anthropic',
      providerId: 'anthropic-api',
      providerName: 'Anthropic',
    })
    expect(seen[0]?.url).toBe('https://anthropic.invalid/v1/models?limit=1000')
    expect(seen[0]?.headers.get('x-api-key')).toBe('anthropic-test-key')
    expect(seen[0]?.headers.get('anthropic-version')).toBe('2023-06-01')
    expect(seen[0]?.headers.get('authorization')).toBeNull()
    expect(path(seen[1])).toBe('https://anthropic.invalid/v1/messages')
    expect(seen[1]?.headers.get('x-api-key')).toBe('anthropic-test-key')
    expect(await send({ provider: 'claude-local', model: 'claude-opus-5-5' })).toMatchObject({ provider: 'anthropic' })
    expect(path(seen[3])).toBe('http://claude.invalid/v1/messages')
  })

  it('uses the Anthropic adapter only for a row owned by anthropic on an openai-compatible provider', async () => {
    const seen = fakeProviders()
    await send({ provider: 'router', model: 'x-ai/grok-4' })
    await send({ provider: 'router', model: 'claude-opus-5-5' })
    expect(seen.map(path)).toEqual([
      'https://router.invalid/api/v1/models',
      'https://router.invalid/api/v1/chat/completions',
      'https://router.invalid/api/v1/models',
      'https://router.invalid/api/v1/messages',
    ])
    expect(seen[1]?.headers.get('authorization')).toBe('Bearer router-test-key')
    expect(seen[3]?.headers.get('x-api-key')).toBe('router-test-key')
  })

  it('sends no key header for a provider with no key', async () => {
    const seen = fakeProviders()
    await send({ provider: 'local', model: 'llama-4' })
    await send({ provider: 'claude-local', model: 'claude-opus-5-5' })
    expect(seen.map(path)).toEqual([
      'http://local.invalid/v1/models',
      'http://local.invalid/v1/chat/completions',
      'http://claude.invalid/v1/models',
      'http://claude.invalid/v1/messages',
    ])
    for (const request of seen) {
      expect(request.headers.get('authorization')).toBeNull()
      expect(request.headers.get('x-api-key')).toBeNull()
    }
  })

  it('lists every provider with its name, puts the Ask model first and leaves out a provider that fails', async () => {
    fakeProviders('router.invalid')
    const log = { warn: vi.fn() }
    const list = await listModels(providers, { provider: 'local', model: 'llama-4' }, log)
    expect(list.map((item) => [item.providerId, item.providerName, item.id])).toEqual([
      ['local', 'Local models', 'llama-4'],
      ['anthropic-api', 'Anthropic', 'claude-opus-5-5'],
      ['claude-local', 'Claude gateway', 'claude-opus-5-5'],
    ])
    expect(log.warn).toHaveBeenCalledWith('A model provider did not give its model list.', 'router')
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/test-key|invalid/)
    await expect(resolveModel({ provider: 'gone', model: 'llama-4' }, providers)).rejects.toMatchObject({
      status: 409,
    })
  })
})

describe('a redirect of a model call', () => {
  it('fails the call, so the key does not go to the redirect target', async () => {
    const target: string[] = []
    const elsewhere = createServer((req, res) => {
      target.push(`${req.method} ${req.url} ${req.headers['x-api-key'] ?? req.headers.authorization ?? ''}`)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: [DONE]\n\n')
    })
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
    const elsewherePort = (elsewhere.address() as AddressInfo).port
    const provider = createServer((req, res) => {
      if (req.method === 'GET')
        return void res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }, { id: 'claude-opus-5-5', owned_by: 'anthropic' }] }))
      res.writeHead(307, { Location: `http://127.0.0.1:${elsewherePort}${req.url}` }).end()
    })
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
    const connection: ProviderConnection = {
      id: 'redirecting',
      name: 'Redirecting',
      kind: ProviderKind.OpenAiCompatible,
      baseURL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
      apiKey: 'redirect-test-key',
    }
    try {
      for (const model of ['gpt-6.1-sol', 'claude-opus-5-5']) {
        const { adapter } = await resolveModel({ provider: 'redirecting', model }, [connection])
        const types: string[] = []
        for await (const chunk of chat({ adapter, messages: [{ role: 'user', content: 'Hi.' }], threadId: 'thread-1' }))
          types.push(chunk.type)
        expect(types).toContain('RUN_ERROR')
      }
      expect(target).toEqual([])
    } finally {
      await Promise.all([provider, elsewhere].map((server) => new Promise((resolve) => server.close(resolve))))
    }
  }, 30_000)
})
