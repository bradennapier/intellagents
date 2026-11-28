/** @packageDocumentation Verify provider sign-in and MCP tools without using provider accounts. */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toolDefinition } from '@tanstack/ai'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ToolAccess } from '../shared/chat-settings'
import { ConnectorId } from '../shared/connectors'
import { accessToken, callbackUri, endpoints, finishConnector, setupRequired, startConnector } from './connector-oauth'
import { ConnectorStore, randomSecret } from './connector-store'
import { openConnectorTools } from './connector-tools'
import { invokeHandler } from './test-support'
import { connectorOwner, handleConnectors } from './connectors'

let dir: string
let store: ConnectorStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ask-connectors-'))
  store = new ConnectorStore(dir)
  vi.stubEnv('ASK_PUBLIC_ORIGIN', 'https://ask.example')
})
afterEach(() => {
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function browser(explorerAccountId = randomSecret()) {
  const req = new IncomingMessage(new Socket())
  req.headers.cookie = '__Host-ask-connector-owner=' + randomSecret()
  return Object.assign(req, { explorerAccountId })
}

function provider(service: ConnectorId, origin?: string) {
  const endpoint = new URL(endpoints[service])
  const issuer = service === 'github' ? 'https://github.com/login/oauth' : endpoint.origin
  const registered = service === 'slack' || service === 'github'
  const authorization = service === 'slack' ? 'https://slack.com/oauth/v2_user/authorize' : issuer + '/authorize'
  const token = service === 'slack' ? 'https://slack.com/api/oauth.v2.user.access' : issuer + '/token'
  let challenge = ''
  const exchanges: string[] = []
  const oauth: typeof fetch = async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return Response.json({
        resource: service === 'slack' ? endpoint.origin : endpoint.href,
        authorization_servers: [issuer],
      })
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return Response.json({
        issuer,
        authorization_endpoint: authorization,
        token_endpoint: token,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: service !== 'slack',
        ...(service === 'slack' && { token_endpoint_auth_methods_supported: ['client_secret_post'] }),
        ...(!registered && { registration_endpoint: issuer + '/register' }),
      })
    }
    if (!registered && url.href === issuer + '/register') {
      const registration = await req.json()
      expect(registration.client_name).toBe('intellagents')
      expect(registration.redirect_uris).toEqual([callbackUri(service, origin)])
      return Response.json({ ...registration, client_id: 'ask-fixture' }, { status: 201 })
    }
    if (url.href === token) {
      const params = new URLSearchParams(await req.text())
      const grant = params.get('grant_type')
      if (grant === 'authorization_code') {
        expect(
          createHash('sha256')
            .update(params.get('code_verifier') ?? '')
            .digest('base64url'),
        ).toBe(challenge)
        expect(params.get('code')).toBe('fixture-code')
        expect(params.get('redirect_uri')).toBe(callbackUri(service, origin))
      } else expect(params.get('refresh_token')).toBe('fixture-refresh')
      if (registered) expect(params.get('client_secret')).toBe('fixture-secret')
      exchanges.push(grant ?? '')
      return Response.json({
        access_token: 'fixture-token-' + exchanges.length,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'fixture-refresh',
      })
    }
    throw new Error('Unexpected test endpoint ' + req.url)
  }
  const browser = randomSecret()
  const callback = (authorizationUrl: string) => {
    const url = new URL(authorizationUrl)
    expect(url.origin + url.pathname).toBe(authorization)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(callbackUri(service, origin))
    challenge = url.searchParams.get('code_challenge') ?? ''
    return new URLSearchParams({
      state: url.searchParams.get('state') ?? '',
      code: 'fixture-code',
      ...(service !== 'slack' && { iss: issuer }),
    })
  }
  const authorize = async (owner: string) =>
    callback((await startConnector(store, owner, service, browser, oauth)).authorizationUrl)
  return { authorize, oauth, exchanges, callback, browser }
}

it.each(Object.values(ConnectorId))(
  '%s checks the callback owner, exchanges a code once, and renews access',
  async (service) => {
    if (service === 'slack' || service === 'github') {
      vi.stubEnv('ASK_' + service.toUpperCase() + '_CLIENT_ID', '')
      expect(setupRequired(service)).toContain('Register')
      vi.stubEnv('ASK_' + service.toUpperCase() + '_CLIENT_ID', 'ask-fixture')
      vi.stubEnv('ASK_' + service.toUpperCase() + '_CLIENT_SECRET', 'fixture-secret')
    }
    const login = provider(service)
    const owner = connectorOwner(browser())
    const query = await login.authorize(owner)
    await expect(
      finishConnector(store, connectorOwner(browser()), service, query, login.browser, login.oauth),
    ).rejects.toThrow('another browser')
    await finishConnector(store, owner, service, query, login.browser, login.oauth)
    await expect(finishConnector(store, owner, service, query, login.browser, login.oauth)).rejects.toThrow('expired')
    const revision = store.revision(owner, service)!
    expect(await accessToken(store, owner, service, revision, login.oauth)).toBe('fixture-token-1')
    expect(
      await Promise.all([1, 2].map(() => accessToken(store, owner, service, revision, login.oauth, 'fixture-token-1'))),
    ).toEqual(['fixture-token-2', 'fixture-token-2'])
    expect(login.exchanges).toEqual(['authorization_code', 'refresh_token'])
    const reopened = new ConnectorStore(dir)
    try {
      expect(reopened.credential(owner, service, revision).tokens?.access_token).toBe('fixture-token-2')
      expect(readFileSync(join(dir, 'grants.sqlite')).includes('fixture-token')).toBe(false)
    } finally {
      reopened.db.close()
    }
    store.disconnect(owner, service)
    await expect(accessToken(store, owner, service, revision, login.oauth)).rejects.toThrow('connection has changed')
  },
)

it('respects account ownership, tool access, approval, and disconnect for MCP calls', async () => {
  const browserA = browser()
  const owner = connectorOwner(browserA)
  const login = provider('linear')
  await finishConnector(store, owner, 'linear', await login.authorize(owner), login.browser, login.oauth)
  const tool = (name: string) =>
    toolDefinition({ name, description: name, inputSchema: z.object({}) }).server(() => ({ id: 'issue-fixture' }))
  const mcp = createMCPServer({
    name: 'fixture',
    version: '1',
    tools: [tool('get_issue'), tool('save_issue'), tool('future_tool')],
    sessions: 'stateless',
  })
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init)
    expect(req.headers.get('authorization')).toBe('Bearer fixture-token-1')
    return mcp.fetch(req)
  }
  const open = (req: IncomingMessage, access: (typeof ToolAccess)[keyof typeof ToolAccess]) =>
    openConnectorTools(req, ['linear'], access, new AbortController().signal, store, transport)
  expect((await open(browserA, ToolAccess.None)).tools).toEqual([])
  await expect(open(browser(), ToolAccess.Full)).rejects.toThrow('Connect Linear')
  const reads = await open(browser(browserA.explorerAccountId), ToolAccess.ReadOnly)
  const full = await open(browserA, ToolAccess.Full)
  try {
    expect(reads.tools.map((tool) => tool.name)).toEqual(['connector_linear_get_issue'])
    expect(
      full.tools
        .filter((tool) => tool.needsApproval)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(['connector_linear_future_tool', 'connector_linear_save_issue'])
    expect(reads.binding).toBe(full.binding)
    const lookup = reads.tools[0]!
    expect(JSON.stringify(await lookup.execute?.({}))).toContain('issue-fixture')
    store.disconnect(owner, 'linear')
    await expect(lookup.execute?.({})).rejects.toThrow()
  } finally {
    await Promise.all([reads.close(), full.close()])
  }
})

it('binds the callback to the starting account and browser and keeps a saved grant after a failed replacement', async () => {
  const origin = 'https://second.example:8445'
  const login = provider('linear', origin)
  const path = '/api/ai/connectors/linear/'
  const call = (action: string, id: string, cookie?: string, query?: URLSearchParams, site = origin) =>
    invokeHandler(
      (req, res) => {
        Object.assign(req, { explorerAccountId: id, explorerAccountOrigin: site })
        req.method = query ? 'GET' : 'POST'
        if (cookie) req.headers.cookie = cookie
        return handleConnectors(req, res, path + action, undefined, store, login.oauth)
      },
      path + action + (query ? '?' + query : ''),
    )
  const start = async () => {
    const response = await call('connect', 'ada')
    const header = response.headers.get('set-cookie')
    expect(header).toContain('Secure; HttpOnly; SameSite=Lax')
    return { cookie: header?.split(';')[0], query: login.callback(JSON.parse(response.text).authorizationUrl) }
  }
  const first = await start()
  await expect(call('callback', 'ada', first.cookie, first.query, 'https://ask.example')).rejects.toThrow(
    'another browser or account',
  )
  await expect(call('callback', 'bea', first.cookie, first.query)).rejects.toThrow('another browser or account')
  await expect(call('callback', 'ada', undefined, first.query)).rejects.toThrow('where you started')
  await expect(call('callback', 'ada', '__Host-ask-signin-linear=' + randomSecret(), first.query)).rejects.toThrow(
    'another browser or account',
  )
  expect(login.exchanges).toEqual([])
  expect((await call('callback', 'ada', first.cookie, first.query)).status).toBe(200)
  await expect(call('callback', 'ada', first.cookie, first.query)).rejects.toThrow('expired')
  const before = store.revision('account:ada', 'linear')
  const stored = store.credential('account:ada', 'linear', before!)
  expect(stored.redirectUri).toBe(callbackUri('linear', origin))
  expect(await accessToken(store, 'account:ada', 'linear', before!, login.oauth, stored.tokens?.access_token)).toBe(
    'fixture-token-2',
  )
  const next = await start()
  next.query.set('error', 'access_denied')
  await expect(call('callback', 'ada', next.cookie, next.query)).rejects.toThrow('did not finish')
  expect(store.revision('account:ada', 'linear')).toBe(before)
  expect(store.revision('account:bea', 'linear')).toBeUndefined()
})

it('lists local callbacks for dynamic clients and directs fixed clients to the registered site', async () => {
  const canonical = 'https://ask.example'
  const second = 'https://tail.example:8445'
  vi.stubEnv('ASK_SLACK_CLIENT_ID', 'fixture-app')
  vi.stubEnv('ASK_SLACK_CLIENT_SECRET', 'private-fixture')
  const list = await invokeHandler((req, res) => {
    req.method = 'GET'
    Object.assign(req, { explorerAccountId: 'ada', explorerAccountOrigin: second })
    return handleConnectors(req, res, '/api/ai/connectors', undefined, store)
  })
  expect(list.text).not.toContain('private-fixture')
  expect(JSON.parse(list.text)).toEqual(
    Object.values(ConnectorId).map((id) =>
      expect.objectContaining({
        id,
        redirectUri:
          (['linear', 'cloudflare'].includes(id) ? second : canonical) + '/api/ai/connectors/' + id + '/callback',
      }),
    ),
  )
  const start = (origin?: string) =>
    invokeHandler((req, res) => {
      Object.assign(req, { explorerAccountId: 'ada', explorerAccountOrigin: origin })
      req.headers['x-forwarded-host'] = 'ask.example'
      return handleConnectors(req, res, '/api/ai/connectors/slack/connect', undefined, store)
    })
  await expect(start(second)).rejects.toThrow('https://ask.example/settings')
  await expect(start()).rejects.toMatchObject({ status: 403 })
})
