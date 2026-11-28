/** Check the proxy URLs, credentials, and wire formats with local HTTP fixtures. @packageDocumentation */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { chat } from '@tanstack/ai'
import { ASK_NOT_CONNECTED, listProxyModels, resolveModel } from './models'
import { Models } from './test-support'

vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }))

const config = {
  clickhouseUrl: '',
  readerPassword: '',
  agentPassword: '',
  proxyBaseUrl: 'https://proxy.invalid/',
  proxyKeyFile: '/test/key-file',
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
      const { adapter } = await resolveModel(info.id, config)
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
    const list = await listProxyModels(config)
    expect(list.map((item) => item.id)).toEqual(['claude-opus-5-5', 'muse-spark-1.3', 'next', 'gpt-image-2.6'])
    expect(list[2]).toMatchObject({ label: 'Next', provider: 'new-provider' })
    expect(list[3]?.unavailableReason).toBeTruthy()
    await expect(resolveModel('muse-spark-1.3', config)).rejects.toThrow('available chat model')
    await expect(resolveModel('gpt-image-2.6', config)).rejects.toThrow('available chat model')
    expect(fetchProxy).toHaveBeenCalledTimes(3)
  })
  it('reports a failed discovery request without exposing the upstream response', async () => {
    vi.mocked(readFile).mockResolvedValue('fixture')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('private upstream error', { status: 503 })))
    await expect(listProxyModels(config)).rejects.toMatchObject({
      status: 502,
      message: 'The proxy model list is unavailable. Try again shortly.',
    })
  })
  it('reports Ask as not connected when the key file is empty', async () => {
    vi.mocked(readFile).mockResolvedValueOnce(' \n')
    await expect(resolveModel(Models[0].id, config)).rejects.toMatchObject({ message: ASK_NOT_CONNECTED, status: 503 })
  })

  it('reports Ask as not connected when no base address is set, without reading the key file', async () => {
    vi.mocked(readFile).mockClear()
    await expect(listProxyModels({ ...config, proxyBaseUrl: '' })).rejects.toMatchObject({
      message: ASK_NOT_CONNECTED,
      status: 503,
    })
    expect(readFile).not.toHaveBeenCalled()
  })
})
