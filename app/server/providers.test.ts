/** The provider store and routes, the key rules, the test call and CLIProxyAPI detection, with local fake providers. @packageDocumentation */
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { HOOK_ANALYZE_PATH } from '../shared/hook-analysis'
import {
  AiFeature,
  DetectStatus,
  NO_FEATURE_MODELS,
  ProviderKind,
  ProviderPath,
  providersAnswerSchema,
} from '../shared/providers'
import * as clickhouse from './clickhouse'
import { ApiPath, HttpMethod } from './constants'
import { handleAi, HOOK_MODEL_NOT_SET } from './entry'
import { detectCliProxy, normalizeBase, providerStore } from './providers'
import { FakeDatabase, invokeHandler, result } from './test-support'

const directory = mkdtempSync(join(tmpdir(), 'ask-providers-'))
const installerKey = 'installer-test-key-0001'
const routerKey = 'router-test-key-abcd'
const cliproxyKey = 'cliproxy-test-key-wxyz'
writeFileSync(join(directory, 'ask-api-key'), installerKey + '\n')

/**
 * A fake `/v1/models` server. `key` empty: it answers every request. Else only `Bearer <key>` or `x-api-key: <key>`.
 * - It records the key header of each request.
 */
async function fakeProvider(key: string, models: string[]) {
  const seen: { path: string; auth: string }[] = []
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? String(req.headers['x-api-key'] ?? '')
    seen.push({ path: req.url ?? '', auth })
    if (key && auth !== 'Bearer ' + key && auth !== key) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"unauthorized"}')
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ data: models.map((id) => ({ id, owned_by: 'fixture' })) }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a local test port.')
  return { server, seen, base: `http://127.0.0.1:${address.port}`, port: address.port }
}

let router: Awaited<ReturnType<typeof fakeProvider>>
let installer: Awaited<ReturnType<typeof fakeProvider>>
let local: Awaited<ReturnType<typeof fakeProvider>>
let closedBase = ''
let config: {
  clickhouseUrl: string
  readerPassword: string
  agentPassword: string
  proxyBaseUrl: string
  proxyKeyFile: string
}
const servers: Server[] = []

beforeAll(async () => {
  vi.stubEnv('ASK_CONNECTOR_DIR', directory)
  vi.stubEnv('ASK_LOCAL_HOST', '127.0.0.1')
  router = await fakeProvider(routerKey, ['x-ai/grok-4', 'z-ai/glm-5'])
  installer = await fakeProvider(installerKey, ['claude-opus-5-5'])
  local = await fakeProvider('', ['llama-4'])
  const closed = await fakeProvider('', [])
  closedBase = closed.base
  await new Promise((resolve) => closed.server.close(resolve))
  servers.push(router.server, installer.server, local.server)
  config = {
    clickhouseUrl: '',
    readerPassword: '',
    agentPassword: '',
    proxyBaseUrl: installer.base,
    proxyKeyFile: join(directory, 'ask-api-key'),
  }
})
afterAll(async () => {
  providerStore().db.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  rmSync(directory, { recursive: true, force: true })
})

function call(path: string, method: string, body?: unknown, owner = true) {
  return invokeHandler((req, res) => {
    req.method = method
    Object.assign(req, { explorerAccountId: owner ? 'owner' : 'member', explorerInstallOwner: owner })
    return handleAi(req, res, { pathname: path, method, body, config, log: console })
  }, path)
}
const read = async () => providersAnswerSchema.parse(JSON.parse((await call(ProviderPath.List, HttpMethod.Get)).text))
/** Each secret and each base address of a provider with a key. No answer may hold one. */
const secrets = () => [installerKey, routerKey, cliproxyKey, router.base, installer.base, String(router.port)]

describe('the provider routes', () => {
  it('tests and saves a provider, and gives the browser no key and no base address of a provider with a key', async () => {
    const created = await call(ProviderPath.List, HttpMethod.Post, {
      name: 'Router',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: router.base + '/v1/',
      key: routerKey,
    })
    expect(created.status).toBe(201)
    const answer = providersAnswerSchema.parse(JSON.parse(created.text))
    expect(answer.providers).toEqual([
      {
        id: 'installer',
        name: 'Installer',
        kind: ProviderKind.OpenAiCompatible,
        hasKey: true,
        keyEnd: '0001',
        readOnly: true,
      },
      {
        id: expect.any(String),
        name: 'Router',
        kind: ProviderKind.OpenAiCompatible,
        hasKey: true,
        keyEnd: 'abcd',
        readOnly: false,
      },
    ])
    expect(router.seen.at(-1)).toEqual({ path: '/v1/models', auth: 'Bearer ' + routerKey })
    const models = await call(ApiPath.Models, HttpMethod.Get)
    for (const text of [created.text, (await call(ProviderPath.List, HttpMethod.Get)).text, models.text])
      for (const secret of secrets()) expect(text).not.toContain(secret)
    expect(JSON.parse(models.text)).toEqual([
      expect.objectContaining({ id: 'claude-opus-5-5', providerId: 'installer', providerName: 'Installer' }),
      expect.objectContaining({ id: 'x-ai/grok-4', providerId: answer.providers[1]?.id, providerName: 'Router' }),
      expect.objectContaining({ id: 'z-ai/glm-5', providerId: answer.providers[1]?.id, providerName: 'Router' }),
    ])
    const database = readFileSync(join(directory, 'providers.sqlite'))
    expect(database.includes(routerKey)).toBe(false)
  })

  it('saves nothing when the test call fails, and names the status and a fix', async () => {
    const before = await read()
    const wrongKey = await call(ProviderPath.List, HttpMethod.Post, {
      name: 'Router 2',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: router.base,
      key: 'wrong-test-key-0000',
    })
    expect(wrongKey.status).toBe(400)
    expect(JSON.parse(wrongKey.text).error).toBe(
      'The test call to /v1/models answered 401. Check the key. Nothing is saved.',
    )
    const noAnswer = await call(ProviderPath.List, HttpMethod.Post, {
      name: 'Gone',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: closedBase,
    })
    expect(JSON.parse(noAnswer.text).error).toMatch(/^The test call got no answer\./)
    const badAddress = await call(ProviderPath.List, HttpMethod.Post, {
      name: 'Bad',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: 'https://user:secret@example.invalid',
    })
    expect(badAddress.status).toBe(400)
    expect(await read()).toEqual(before)
  })

  it('keeps a provider with no key, and shows its address', async () => {
    const created = await call(ProviderPath.List, HttpMethod.Post, {
      name: 'Local models',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: `http://localhost:${local.port}`,
    })
    expect(created.status).toBe(201)
    expect(local.seen.at(-1)).toEqual({ path: '/v1/models', auth: '' })
    expect((await read()).providers.at(-1)).toMatchObject({ hasKey: false, keyEnd: '', baseUrl: local.base })
  })

  it('changes a provider only with a passing test, and asks for the key again for a new address', async () => {
    const id = (await read()).providers[1]?.id ?? ''
    const path = `${ProviderPath.List}/${id}`
    const renamed = await call(path, HttpMethod.Put, {
      name: 'OpenRouter',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: '',
    })
    expect(renamed.status).toBe(200)
    expect(router.seen.at(-1)?.auth).toBe('Bearer ' + routerKey)
    const moved = await call(path, HttpMethod.Put, {
      name: 'OpenRouter',
      kind: ProviderKind.OpenAiCompatible,
      baseUrl: local.base,
    })
    expect(JSON.parse(moved.text).error).toMatch(/^Enter the key again/)
    expect((await read()).providers[1]).toMatchObject({ name: 'OpenRouter', hasKey: true, keyEnd: 'abcd' })
  })

  it('stores the model of each feature and refuses a provider that does not exist', async () => {
    const [, routerView, localView] = (await read()).providers
    const features = {
      ...NO_FEATURE_MODELS,
      [AiFeature.Ask]: { provider: routerView?.id ?? '', model: 'x-ai/grok-4' },
      [AiFeature.HookAnalysis]: { provider: localView?.id ?? '', model: 'llama-4' },
    }
    const saved = await call(ProviderPath.Features, HttpMethod.Put, features)
    expect(providersAnswerSchema.parse(JSON.parse(saved.text)).features).toEqual(features)
    const models = JSON.parse((await call(ApiPath.Models, HttpMethod.Get)).text)
    expect(models[0]).toMatchObject({ id: 'x-ai/grok-4', providerId: routerView?.id })
    const unknown = await call(ProviderPath.Features, HttpMethod.Put, {
      ...features,
      [AiFeature.SessionNotes]: { provider: 'missing', model: 'x' },
    })
    expect(unknown.status).toBe(400)
    await call(`${ProviderPath.List}/${localView?.id}`, HttpMethod.Delete)
    expect((await read()).features).toEqual({ ...features, [AiFeature.HookAnalysis]: null })
  })

  it('runs hook analysis only with its assigned model', async () => {
    const db = new FakeDatabase()
    db.queryResult = result([])
    vi.spyOn(clickhouse, 'createClients').mockReturnValue(db.clients)
    const body = { versionIds: ['a'.repeat(64)] }
    const unset = await call(HOOK_ANALYZE_PATH, HttpMethod.Post, body)
    expect(unset.status).toBe(409)
    expect(JSON.parse(unset.text).error).toBe(HOOK_MODEL_NOT_SET)
    const { features, providers } = await read()
    await call(ProviderPath.Features, HttpMethod.Put, {
      ...features,
      [AiFeature.HookAnalysis]: { provider: providers[1]?.id ?? '', model: 'z-ai/glm-5' },
    })
    const calls = router.seen.length
    const installerCalls = installer.seen.length
    const analyzed = await call(HOOK_ANALYZE_PATH, HttpMethod.Post, body)
    expect(analyzed.status).toBe(200)
    expect(router.seen.slice(calls)).toEqual([{ path: '/v1/models', auth: 'Bearer ' + routerKey }])
    expect(installer.seen).toHaveLength(installerCalls)
  })

  it('gives another account than an owner no provider and no change', async () => {
    expect(JSON.parse((await call(ProviderPath.List, HttpMethod.Get, undefined, false)).text)).toEqual({
      canChange: false,
      providers: [],
      features: NO_FEATURE_MODELS,
    })
    for (const [path, method] of [
      [ProviderPath.List, HttpMethod.Post],
      [ProviderPath.Detect, HttpMethod.Post],
      [ProviderPath.Features, HttpMethod.Put],
    ] as const)
      expect((await call(path, method, {}, false)).status).toBe(403)
    for (const method of [HttpMethod.Put, HttpMethod.Delete])
      expect((await call(`${ProviderPath.List}/installer`, method, {})).status).toBe(403)
  })
})

describe('the address rules and CLIProxyAPI detection', () => {
  it('changes a local address to the Docker host and removes /v1', () => {
    vi.stubEnv('ASK_LOCAL_HOST', '')
    expect(normalizeBase('http://localhost:8317/v1/')).toBe('http://host.docker.internal:8317')
    expect(normalizeBase('http://127.0.0.1/api')).toBe('http://host.docker.internal/api')
    expect(normalizeBase('http://[::1]:11434')).toBe('http://host.docker.internal:11434')
    expect(normalizeBase('https://openrouter.ai/api')).toBe('https://openrouter.ai/api')
    expect(() => normalizeBase('ftp://example.invalid')).toThrow('base address')
    vi.stubEnv('ASK_LOCAL_HOST', '127.0.0.1')
  })

  it('reports found on 200, a key on 401 and not found with no answer', async () => {
    const open = await fakeProvider('', ['a', 'b', 'c'])
    const locked = await fakeProvider(cliproxyKey, ['a'])
    servers.push(open.server, locked.server)
    expect(await detectCliProxy('', open.base)).toEqual({ status: DetectStatus.Found, models: 3 })
    expect(await detectCliProxy('', locked.base)).toEqual({ status: DetectStatus.KeyRequired })
    expect(await detectCliProxy('wrong-test-key-0000', locked.base)).toEqual({ status: DetectStatus.KeyRequired })
    expect(await detectCliProxy(cliproxyKey, locked.base)).toEqual({ status: DetectStatus.Found, models: 1 })
    expect(await detectCliProxy('', closedBase)).toEqual({ status: DetectStatus.NotFound })
  })
})
