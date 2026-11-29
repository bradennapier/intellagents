// Run against the bundled module that ships to the stats container.
import { after, before, test } from 'node:test'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createApp } from '../lib/app.mjs'
import { AgentTokenStore, TOKENS_PATH } from '../lib/agent-tokens.mjs'

const issuer = 'https://idp.example.test/app'
const client = 'explorer-test'
const origins = ['https://stats.example.test', 'https://workstation.example.ts.net:8445']
// The Vite dev proxy defaults to a local install. These tests use an HTTPS tailnet site.
process.env.IDB_DEV_HOSTNAME = 'workstation.example.ts.net'
const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...key.publicKey.export({ format: 'jwk' }), kid: 'key', alg: 'RS256' }
let scenario
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url')

const cfClient = 'a'.repeat(64)
const cfIssuer = 'https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/' + cfClient
const directIssuer = 'https://accounts.google.com'
const google = { id: 'google', issuer: cfIssuer, client_id: cfClient, client_secret: 'fixture-google-secret' }
const legacy = { issuer, clientId: client, secret: 'fixture-secret' }
const allowedEmails = ['PERSON@example.test']
const dual = { ...legacy, additionalProviders: [google], allowedEmails }

// Cloudflare uses token_endpoint_auth_methods and authorization_code_with_pkce in discovery.
const cf = {
  issuer: cfIssuer,
  authorization_endpoint: cfIssuer + '/authorization',
  token_endpoint: cfIssuer + '/token',
  jwks_uri: cfIssuer + '/jwks',
  userinfo_endpoint: cfIssuer + '/userinfo',
  scopes_supported: ['openid', 'email', 'profile'],
  grant_types_supported: ['authorization_code_with_pkce'],
  response_modes_supported: ['query', 'fragment', 'form_post'],
  token_endpoint_auth_methods: ['client_secret_basic', 'client_secret_post'],
  response_types_supported: ['code'],
  id_token_signing_alg_values_supported: ['RS256'],
  subject_types_supported: ['public'],
}
const direct = {
  issuer: directIssuer,
  authorization_endpoint: directIssuer + '/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
  userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
  id_token_signing_alg_values_supported: ['RS256'],
  token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
  code_challenge_methods_supported: ['S256'],
}
const tail = {
  issuer,
  authorization_endpoint: issuer + '/authorize',
  token_endpoint: issuer + '/token',
  id_token_signing_alg_values_supported: ['RS256'],
  jwks_uri: issuer + '/keys',
  token_endpoint_auth_methods_supported: ['client_secret_post'],
}

let userInfoCalls = 0
async function provider(input, init) {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname === '127.0.0.1') return originalFetch(input, init)
  const metadata = [tail, cf, direct].find(
    (m) =>
      url.href === m.issuer + '/.well-known/openid-configuration' ||
      [m.token_endpoint, m.jwks_uri, m.userinfo_endpoint].includes(url.href),
  )
  assert.ok(metadata, 'Unknown fixture endpoint')
  if (url.href === metadata.userinfo_endpoint) {
    userInfoCalls++
    return Response.json({ sub: 'one-person', email: 'person@example.test', email_verified: true })
  }
  if (url.href.endsWith('/.well-known/openid-configuration')) return Response.json(metadata)
  if (url.href === metadata.jwks_uri) return Response.json({ keys: [jwk] })
  assert.equal(url.href, metadata.token_endpoint)
  const body = new URLSearchParams(init.body)
  assert.equal(body.get('code'), 'fixture-code')
  assert.equal(body.get('grant_type'), 'authorization_code')
  assert.equal(body.get('redirect_uri'), scenario.redirect)
  if (metadata === tail) {
    assert.equal(body.get('client_secret'), 'fixture-secret')
  } else {
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Basic ' + Buffer.from(cfClient + ':fixture-google-secret').toString('base64'),
    )
    assert.equal(body.has('client_secret'), false)
  }
  assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), scenario.challenge)
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: metadata.issuer,
    aud: metadata === tail ? client : cfClient,
    exp: now + 3600,
    iat: now,
    nonce: scenario.nonce,
    sub: 'one-person',
    email: 'person@example.test',
    ...scenario.claims,
  }
  const payload = encode({ alg: 'RS256', kid: 'key' }) + '.' + encode(claims)
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(payload),
    scenario.badSignature ? wrongKey.privateKey : key.privateKey,
  )
  return Response.json({
    id_token: scenario.noIdToken ? undefined : payload + '.' + signature.toString('base64url'),
    access_token: 'fixture',
    token_type: 'Bearer',
  })
}

let server
let base
let identity, directory
const originalFetch = globalThis.fetch
async function start(config = legacy, port = 0, aiModule = join(directory, 'inspect.mjs')) {
  const { createIdentity } = await import('../../app/dist-server/identity.mjs')
  identity = await createIdentity({ ...config, origins, directory })
  const agentTokens = new AgentTokenStore(directory)
  server = createApp({
    identity,
    agentTokens,
    queriesDir: fileURLToPath(new URL('../../queries', import.meta.url)),
    aiModule,
    explorerPassword: 'machine-password',
    log: { log() {}, error() {} },
  })
  server.once('close', () => agentTokens.close())
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port
}
async function stop() {
  await new Promise((resolve) => server.close(resolve))
  identity.close()
}
before(async () => {
  globalThis.fetch = provider
  directory = await mkdtemp(join(tmpdir(), 'intelligents-auth-'))
  await writeFile(
    join(directory, 'inspect.mjs'),
    `export function handleAi(req, res) {
    res.end(JSON.stringify({ id: req.explorerAccountId, origin: req.explorerAccountOrigin,
      cookies: req.headers.cookie.split(/;\\s*/).map(c => c.split('=')[0]) }));
  }`,
  )
  await start()
})
after(async () => {
  globalThis.fetch = originalFetch
  if (server) await stop()
  await rm(directory, { recursive: true, force: true })
})
/**
 * One HTTP request to the test server, on a new socket.
 * - `agent: false`: the tests restart the server on the same port (`setAccess`). A kept-alive socket of the global agent then
 *   points at the closed server, and the next request fails with "socket hang up".
 */
function request(origin, path, headers = {}, method = 'GET', via, body) {
  return new Promise((resolve, reject) => {
    http
      .request(
        (via ?? base) + path,
        {
          method,
          agent: false,
          headers: {
            host: via ? new URL(origin).host : 'llm-stats.example.test',
            ...(origin === origins[1] && { 'x-explorer-origin': origin }),
            ...headers,
          },
        },
        async (response) => {
          const result = new Headers()
          for (const [name, values] of Object.entries(response.headersDistinct)) {
            for (const value of values) result.append(name, value)
          }
          const chunks = []
          for await (const chunk of response) chunks.push(chunk)
          resolve(
            new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), {
              status: response.statusCode,
              headers: result,
            }),
          )
        },
      )
      .on('error', reject)
      .end(body)
  })
}
async function login(origin, options = {}, via) {
  const providerId = options.provider ?? 'tailscale'
  const callbackPath = providerId === 'tailscale' ? '/auth/callback' : '/auth/callback/' + providerId
  const next = options.returnPath ?? '/sessions'
  const begin = await request(
    origin,
    '/auth/login?' + new URLSearchParams({ provider: providerId, return: next }),
    {},
    'GET',
    via,
  )
  assert.equal(begin.status, 302)
  assert.match(begin.headers.get('set-cookie'), /; Secure/i)
  const url = new URL(begin.headers.get('location'))
  const metadata = providerId === 'google' ? (options.direct ? direct : cf) : tail
  assert.equal(url.origin + url.pathname, metadata.authorization_endpoint)
  assert.equal(url.searchParams.get('redirect_uri'), origin + callbackPath)
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(url.searchParams.get('nonce'))
  const cookie = begin.headers.get('set-cookie').split(';')[0]
  scenario = {
    nonce: url.searchParams.get('nonce'),
    redirect: origin + callbackPath,
    challenge: url.searchParams.get('code_challenge'),
    ...options,
  }
  const callback = callbackPath + '?code=fixture-code&state=' + (options.state ?? url.searchParams.get('state'))
  const finish = await request(origin, callback, { cookie }, 'GET', via)
  assert.equal((await request(origin, callback, { cookie }, 'GET', via)).status, 401, 'Each login can finish once.')
  return finish
}

test('both browser origins receive the same account from one signed subject', async () => {
  let id
  for (const origin of origins) {
    const result = await login(origin)
    assert.equal(result.status, 303)
    assert.equal(result.headers.get('location'), '/sessions')
    const session = result.headers.getSetCookie().find((c) => c.includes('.session_token='))
    assert.match(session, /HttpOnly/i)
    assert.match(session, /; Secure/i)
    assert.match(session, /SameSite=Lax/i)
    const cookie = session.split(';')[0]
    const response = await request(origin, '/api/account', { cookie, 'x-explorer-account-id': 'untrusted' })
    assert.equal(response.status, 200)
    const account = await response.json()
    assert.equal(account.username, 'person@example.test')
    assert.ok(account.id)
    assert.equal((await request(origin, '/api/account', { cookie, origin: 'https://other.example.test' })).status, 403)
    id ??= account.id
    assert.deepEqual(account, { id, username: 'person@example.test', signInMethod: 'tailscale' })
    assert.equal(
      (await request(origin, '/api/account', { cookie, 'x-explorer-origin': 'http://unregistered.test' })).status,
      401,
    )
    assert.equal(
      (
        await request(origin, '/api/account', {
          cookie,
          authorization: 'Basic ' + Buffer.from('any:machine-password').toString('base64'),
        })
      ).status,
      401,
    )
  }
})
test('rejects invalid signature, issuer, audience, expiry, nonce and callback state', async () => {
  for (const options of [
    { badSignature: true },
    { claims: { iss: 'https://other.test' } },
    { claims: { aud: 'another-app' } },
    { claims: { exp: 1 } },
    { claims: { nonce: 'another-attempt' } },
    { state: 'unknown' },
  ]) {
    const result = await login(origins[0], options)
    assert.equal(result.status, 401)
    assert.equal(result.headers.has('set-cookie'), false)
  }
})
test('only a Tailscale tagged-device denial shows the device instructions', async () => {
  const origin = origins[1]
  const denied = "tagged node doesn't have a user identity"
  for (const [description, validState, status] of [
    [denied, true, 403],
    ['other provider error', true, 401],
    [denied, false, 401],
  ]) {
    const begin = await request(origin, '/auth/login?provider=tailscale')
    const state = new URL(begin.headers.get('location')).searchParams.get('state')
    const params = new URLSearchParams({
      error: 'access_denied',
      error_description: description,
      state: validState ? state : 'expired',
    })
    const cookie = begin.headers.get('set-cookie').split(';')[0]
    const result = await request(origin, '/auth/callback?' + params, { cookie })
    assert.equal(result.status, status)
    assert.equal(result.headers.has('set-cookie'), false)
    const message = await result.text()
    if (status === 403) assert.match(message, /tagged device/)
    else assert.match(message, /start a new sign-in/)
  }
})
test('direct requests and machine clients cannot select a person or open personal routes', async () => {
  const headers = {
    'tailscale-user-login': 'person@example.test',
    'cf-access-authenticated-user-email': 'person@example.test',
    'x-explorer-origin': origins[0],
    'x-explorer-account-id': 'one-person',
    cookie: '__Host-ask-connector-owner=fixture',
  }
  for (const origin of [...origins, 'http://127.0.0.1']) {
    for (const path of ['/api/account', '/api/ai/connectors', '/api/ai/settings', '/']) {
      assert.equal((await request(origin, path, headers)).status, 401)
      assert.equal(
        (
          await request(origin, path, {
            ...headers,
            authorization: 'Basic ' + Buffer.from('person:machine-password').toString('base64'),
          })
        ).status,
        401,
      )
    }
  }
})

async function productionServer(t, privateConfig, tailscaleIssuer) {
  const credentials = join(directory, 'client.json')
  await writeFile(credentials, JSON.stringify(privateConfig), { mode: 0o600 })
  // Discovery uses the local provider fixture. The child runs the production entry point and bundle.
  const preload = join(directory, 'discovery.mjs')
  await writeFile(
    preload,
    `const metadata = ${JSON.stringify([tail, cf])};
    globalThis.fetch = async url => {
      const entry = metadata.find(m => String(url) === m.issuer + '/.well-known/openid-configuration');
      if (!entry) throw new Error('Unknown fixture endpoint');
      return Response.json(entry);
    }`,
  )
  const env = { ...process.env }
  delete env.EXPLORER_OIDC_ISSUER
  const child = spawn(
    process.execPath,
    ['--import', preload, fileURLToPath(new URL('../server.mjs', import.meta.url))],
    {
      env: {
        ...env,
        HOST: '127.0.0.1',
        PORT: '0',
        ASK_CONNECTOR_DIR: directory,
        IDB_READER_PASSWORD: 'unused',
        EXPLORER_PASSWORD: 'fixture-machine',
        EXPLORER_OIDC_CLIENT_FILE: credentials,
        IDB_QUERIES_DIR: fileURLToPath(new URL('../../queries', import.meta.url)),
        EXPLORER_ORIGINS: origins.join(','),
        ...(tailscaleIssuer && { EXPLORER_OIDC_ISSUER: tailscaleIssuer }),
        IDB_IDENTITY_MODULE: fileURLToPath(new URL('../../app/dist-server/identity.mjs', import.meta.url)),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
  })
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The new process did not listen.')), 10000)
    child.stdout.on('data', (chunk) => {
      const match = String(chunk).match(/127\.0\.0\.1:(\d+)/)
      if (match) {
        clearTimeout(timeout)
        resolve(match[1])
      }
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      reject(new Error('The new process exited.'))
    })
  })
  return 'http://127.0.0.1:' + port
}

test('a new server process can read and revoke an existing session', async (t) => {
  const origin = origins[0]
  const result = await login(origin)
  const cookie = result.headers
    .getSetCookie()
    .find((c) => c.includes('.session_token='))
    .split(';')[0]
  const expected = await (await request(origin, '/api/account', { cookie })).json()
  const childUrl = await productionServer(t, { client_id: client, client_secret: 'fixture-secret' }, issuer)
  assert.deepEqual(await (await originalFetch(childUrl + '/api/account', { headers: { cookie } })).json(), expected)
  const tokens = childUrl + '/api/account/agent-tokens'
  const issued = await originalFetch(tokens, {
    method: 'POST',
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Fixture agent' }),
  })
  assert.equal(issued.status, 201)
  const { item, token } = await issued.json()
  const bearer = { authorization: 'Bearer ' + token }
  assert.equal((await originalFetch(childUrl + '/api/queries', { headers: bearer })).status, 200)
  assert.equal(
    (await originalFetch(tokens + '/' + item.id, { method: 'DELETE', headers: { cookie, origin } })).status,
    200,
  )
  assert.equal((await originalFetch(childUrl + '/api/queries', { headers: { cookie, ...bearer } })).status, 401)
  assert.equal(
    (await originalFetch(childUrl + '/auth/logout', { method: 'POST', headers: { cookie, origin } })).status,
    204,
  )
  assert.equal((await request(origin, '/api/account', { cookie })).status, 401)
})

test('account ownership is independent of email and logout requires its own site', async () => {
  const origin = origins[0]
  const session = async (options) =>
    (await login(origin, options)).headers
      .getSetCookie()
      .find((c) => c.includes('.session_token='))
      .split(';')[0]
  const cookie = await session({})
  const before = await (await request(origin, '/api/account', { cookie })).json()
  const changed = await session({ claims: { email: 'new@example.test' } })
  assert.deepEqual(await (await request(origin, '/api/account', { cookie: changed })).json(), {
    id: before.id,
    username: 'new@example.test',
    signInMethod: 'tailscale',
  })
  const other = await session({ claims: { sub: 'another-person', email: before.username } })
  assert.notEqual((await (await request(origin, '/api/account', { cookie: other })).json()).id, before.id)
  assert.equal((await request(origin, '/auth/logout', { cookie, origin: origins[1] }, 'POST')).status, 403)
  assert.equal((await request(origin, '/auth/logout', { cookie, origin }, 'POST')).status, 204)
  assert.equal((await request(origin, '/api/account', { cookie })).status, 401)
})

test('Vite carries the verified account, approved origin, and only the cookies each connector route needs', async () => {
  const fromApp = createRequire(new URL('../../app/package.json', import.meta.url))
  const { createServer } = await import(pathToFileURL(fromApp.resolve('vite', { conditions: ['import'] })).href)
  const { explorerDevConfig } = await import('../../app/vite.explorer.ts')
  const site = origins[1]
  const root = await mkdtemp(join(tmpdir(), 'intelligents-vite-'))
  await writeFile(join(root, 'index.html'), '<title>intellagents</title>')
  const config = explorerDevConfig(base, 8445)
  const vite = await createServer({
    ...config,
    root,
    configFile: false,
    logLevel: 'error',
    server: { ...config.server, port: 0 },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    await vite.listen()
    const via = 'http://127.0.0.1:' + vite.httpServer.address().port
    const signin = await login(site, {}, via)
    assert.equal(signin.status, 303)
    const session = signin.headers
      .getSetCookie()
      .find((item) => item.includes('.session_token='))
      .split(';')[0]
    const name = session.split('=')[0]
    const legacy = '__Host-ask-connector-owner'
    const binding = '__Host-ask-signin-linear'
    const cookie = [
      session,
      legacy + '=old',
      binding + '=attempt',
      '__Host-ask-signin-github=other',
      'unrelated=omit',
    ].join('; ')
    const headers = { cookie, 'x-explorer-origin': origins[0] }
    const basic = 'Basic ' + Buffer.from('fixture:machine-password').toString('base64')
    for (const path of ['/', '/api/queries']) {
      assert.equal((await request(site, path, { ...headers, authorization: 'Bearer invalid' }, 'GET', via)).status, 401)
      for (const auth of [
        ['Bearer invalid', basic],
        [basic, 'Bearer invalid'],
      ]) {
        assert.equal((await request(site, path, { ...headers, authorization: auth }, 'GET', via)).status, 401)
        assert.equal((await request(site, path, { ...headers, authorization: auth })).status, 401)
      }
    }
    const { id } = await (await request(site, '/api/account', headers, 'GET', via)).json()
    assert.ok(id)
    for (const [path, method, expected] of [
      ['/api/ai/connectors', 'GET', [name, legacy]],
      ['/api/ai/connectors/linear/import', 'POST', [name, legacy]],
      ['/api/ai/connectors/linear/callback', 'GET', [name, binding]],
      ['/api/ai/models', 'GET', [name]],
    ]) {
      const res = await request(
        site,
        path,
        { ...headers, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        method,
        via,
        method === 'POST' ? '{}' : undefined,
      )
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), { origin: site, id, cookies: expected })
    }
    const seen = []
    const observe = (req) => {
      if (req.url === '/api/account') seen.push(req.headers.cookie)
    }
    server.on('request', observe)
    try {
      assert.equal((await request(site, '/', headers, 'GET', via)).status, 200)
      assert.deepEqual(seen, [session])
    } finally {
      server.off('request', observe)
    }
    assert.equal((await request(site, '/auth/logout', { ...headers, origin: site }, 'POST', via)).status, 204)
    assert.equal((await request(site, '/api/account', headers, 'GET', via)).status, 401)
  } finally {
    await vite.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function restart(config) {
  await stop()
  await start(config)
}

function sessionCookie(response) {
  assert.equal(response.status, 303)
  return response.headers
    .getSetCookie()
    .find((c) => c.includes('.session_token='))
    .split(';')[0]
}

function counts(db) {
  return ['user', 'account', 'session'].map((table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)
}

test('the private config requires valid credentials and an exact email list for Google', async () => {
  const { createIdentity } = await import('../../app/dist-server/identity.mjs')
  for (const allowedEmails of [undefined, [], null, 'person@example.test', [''], ['@example.test']]) {
    await assert.rejects(
      createIdentity({ origins, directory, additionalProviders: [google], allowedEmails }),
      /allowedEmails/,
    )
  }
  for (const incomplete of [{}, { issuer }, { ...dual, secret: undefined }]) {
    await assert.rejects(createIdentity({ ...incomplete, origins, directory }), /configuration/)
  }
  // Tailscale-only sites also offer passkeys from the default login address.
  const page = await (await request(origins[0], '/auth/login')).text()
  assert.match(page, /Continue with Tailscale/)
  assert.match(page, /Sign in with a passkey/)
  assert.doesNotMatch(page, /Continue with Google/)
})

test('ownerEmails names the owner accounts by the email that their sign-in verified', async () => {
  const { createIdentity } = await import('../../app/dist-server/identity.mjs')
  for (const ownerEmails of [null, 'person@example.test', [''], ['@example.test'], [1]]) {
    await assert.rejects(createIdentity({ ...legacy, ownerEmails, origins, directory }), /ownerEmails/)
  }
  const origin = origins[0]
  /** The owner answer for a session that must sign in. */
  const ownerOf = async (cookie) => {
    const response = await request(origin, '/api/account', { cookie })
    assert.equal(response.status, 200)
    const { id } = await response.json()
    assert.equal(identity.permitsAccount(id), true)
    return identity.isOwner(id)
  }
  try {
    for (const [config, options, expected] of [
      [{ ...legacy, ownerEmails: [' PERSON@example.test '] }, {}, true],
      [{ ...dual, ownerEmails: ['person@example.test'] }, {}, true],
      [{ ...dual, ownerEmails: ['person@example.test'] }, { provider: 'google' }, true],
      [{ ...legacy, ownerEmails: ['another@example.test'] }, {}, false],
      [{ ...legacy, ownerEmails: [] }, {}, false],
      [legacy, {}, false],
    ]) {
      await restart(config)
      assert.equal(await ownerOf(sessionCookie(await login(origin, options))), expected)
    }
    await restart({ ...legacy, ownerEmails: ['person@example.test', 'kate@example.test'] })
    // A display name is not a verified email, a login name such as person@github is not an exact address, and a claim
    // with the Kelvin sign (U+212A) lowercases to kate@example.test but is not an exact address either.
    for (const claims of [
      { sub: 'no-email-person', email: undefined, preferred_username: 'person@example.test' },
      { sub: 'login-name-person', email: 'person@github', preferred_username: 'person@example.test' },
      { sub: 'kelvin-sign-person', email: '\u212Aate@example.test' },
    ]) {
      assert.equal(await ownerOf(sessionCookie(await login(origin, { claims }))), false)
    }
  } finally {
    await restart(legacy)
  }
})

test('both origins admit separate Google and Tailscale accounts only for a permitted signed email', async () => {
  await restart(dual)
  const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'), { readOnly: true })
  const ids = new Map()
  try {
    for (const origin of origins) {
      const returnPath = '/sessions?project=docs&tab=recent#details'
      const page = await request(origin, '/auth/login?return=' + encodeURIComponent(returnPath))
      assert.equal(page.status, 200)
      const html = await page.text()
      assert.ok(html.indexOf('Continue with Google') < html.indexOf('Continue with Tailscale'))
      assert.ok(html.includes('/auth/passkey/login?return=' + encodeURIComponent(returnPath)))
      for (const provider of ['google', 'tailscale']) {
        const response = await login(origin, { provider, returnPath })
        const cookie = sessionCookie(response)
        assert.equal(response.headers.get('location'), returnPath)
        const { id, username, signInMethod } = await (await request(origin, '/api/account', { cookie })).json()
        assert.ok(id)
        assert.equal(signInMethod, provider)
        assert.equal(username, 'person@example.test')
        if (ids.has(provider)) assert.equal(id, ids.get(provider))
        ids.set(provider, id)
        const stored = db
          .prepare('SELECT signInMethod FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1')
          .get(id)
        assert.equal(stored.signInMethod, provider)
        assert.equal(identity.isPermittedUser(id), true)
        assert.equal(identity.permitsAccount(id), true)
        const before = counts(db)
        for (const invalid of [
          { claims: { email: 'another@example.test' } },
          { claims: { email: undefined, preferred_username: username } },
          { claims: { email_verified: false } },
          { claims: { email_verified: 'false' } },
          { claims: { exp: 1 } },
          { claims: { aud: 'unregistered' } },
          { claims: { iss: directIssuer } },
          { claims: { nonce: undefined } },
          { badSignature: true },
          { noIdToken: true },
        ]) {
          const denied = await login(origin, {
            provider,
            ...invalid,
            claims: { sub: 'denied-person', ...invalid.claims },
          })
          assert.equal(denied.status, 401)
          assert.equal(denied.headers.has('set-cookie'), false)
          assert.deepEqual(counts(db), before, 'A denied identity must create no user, account, or session.')
        }
      }
    }
    assert.notEqual(ids.get('google'), ids.get('tailscale'))
    assert.equal(userInfoCalls, 0)
    assert.equal(identity.permitsAccount('unknown'), false)
  } finally {
    db.close()
    await restart(legacy)
  }
})

test('the chooser, callback and tagged-device recovery keep the return path on the same site', async () => {
  await restart(dual)
  const origin = origins[1]
  try {
    for (const value of [
      'https://other.example.test/',
      '//other.example.test',
      '/..//other.example.test',
      '/auth/logout',
      'not a path',
    ]) {
      const html = await (await request(origin, '/auth/login?return=' + encodeURIComponent(value))).text()
      assert.ok(html.includes('/auth/passkey/login?return=%2F"'))
      assert.ok(html.includes('/auth/login?provider=google&amp;return=%2F"'))
      const finish = await login(origin, { provider: 'google', returnPath: value })
      assert.equal(finish.status, 303)
      assert.equal(finish.headers.get('location'), '/')
    }
    const next = '/settings?tab=profile'
    const begin = await request(origin, '/auth/login?' + new URLSearchParams({ provider: 'tailscale', return: next }))
    const state = new URL(begin.headers.get('location')).searchParams.get('state')
    const params = new URLSearchParams({
      state,
      error: 'access_denied',
      error_description: "tagged node doesn't have a user identity",
    })
    const tagged = await request(origin, '/auth/callback?' + params, {
      cookie: begin.headers.get('set-cookie').split(';')[0],
    })
    assert.equal(tagged.status, 403)
    const html = await tagged.text()
    assert.ok(html.includes('/auth/login?provider=google&amp;return=' + encodeURIComponent(next)))
    assert.ok(html.includes('/auth/passkey/login?return=' + encodeURIComponent(next)))
  } finally {
    await restart(legacy)
  }
})

test('the current provider, client and email policy controls existing sessions and account permissions', async () => {
  await restart(dual)
  const origin = origins[0]
  try {
    const cookie = sessionCookie(await login(origin, { provider: 'google' }))
    const { id } = await (await request(origin, '/api/account', { cookie })).json()
    assert.ok(id)
    const issued = await request(
      origin,
      TOKENS_PATH,
      { cookie, origin, 'content-type': 'application/json' },
      'POST',
      undefined,
      '{"name":"Policy test"}',
    )
    assert.equal(issued.status, 201)
    const bearer = { authorization: 'Bearer ' + (await issued.json()).token }
    assert.equal((await request(origin, '/api/queries', bearer)).status, 200)
    for (const changed of [
      { ...dual, allowedEmails: ['another@example.test'] },
      legacy,
      { ...dual, additionalProviders: [{ ...google, client_id: 'new-client' }] },
      { ...dual, additionalProviders: [{ ...google, issuer: directIssuer }] },
    ]) {
      await restart(changed)
      assert.equal((await request(origin, '/api/account', { cookie })).status, 401)
      assert.equal(identity.isPermittedUser(id), false)
      assert.equal(identity.permitsAccount(id), false)
      assert.equal((await request(origin, '/api/queries', { cookie, ...bearer })).status, 401)
    }
    await restart({ additionalProviders: [google], allowedEmails })
    assert.equal((await request(origin, '/api/account', { cookie })).status, 200)
    assert.equal(identity.permitsAccount(id), true)
    assert.equal((await request(origin, '/api/queries', bearer)).status, 200)
    assert.doesNotMatch(await (await request(origin, '/auth/login')).text(), /Tailscale/)
    assert.equal((await request(origin, '/auth/login?provider=tailscale')).status, 404)
  } finally {
    await restart(legacy)
  }
})

test('direct Google requires verified email and uses its published token and key origins', async () => {
  await restart({ additionalProviders: [{ ...google, issuer: directIssuer }], allowedEmails })
  try {
    for (const origin of origins) {
      const options = { provider: 'google', direct: true }
      assert.equal((await login(origin, options)).status, 401)
      assert.equal((await login(origin, { ...options, claims: { email_verified: false } })).status, 401)
      const cookie = sessionCookie(await login(origin, { ...options, claims: { email_verified: true } }))
      const me = await (await request(origin, '/api/account', { cookie })).json()
      assert.equal(me.signInMethod, 'google')
    }
    assert.equal(userInfoCalls, 0)
  } finally {
    await restart(legacy)
  }
})

test('passkey routes require the correct origin, account and a recent sign-in', async () => {
  const site = origins[1]
  const cookie = sessionCookie(await login(site))
  const account = await (await request(site, '/api/account', { cookie })).json()
  const headers = { origin: site, cookie, 'content-type': 'application/json', 'x-expected-account': account.id }
  const post = (path, changes = {}, body = '{}') =>
    request(site, '/auth/passkey/' + path, { ...headers, ...changes }, 'POST', undefined, body)
  const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
  try {
    for (const path of [
      'list-user-passkeys',
      'generate-register-options',
      'verify-registration',
      'update-passkey',
      'delete-passkey',
    ]) {
      assert.equal((await post(path, { cookie: '' })).status, 401)
      assert.equal((await post(path, { 'x-expected-account': 'different-account' })).status, 409)
      assert.equal((await post(path, { origin: origins[0] })).status, 403)
      assert.equal((await post(path, { 'sec-fetch-site': 'same-site' })).status, 403)
      assert.equal(
        (await post(path, { authorization: 'Basic ' + Buffer.from('a:machine-password').toString('base64') })).status,
        403,
      )
      assert.equal((await request(site, '/auth/passkey/' + path, { cookie })).status, 405)
    }
    assert.equal((await post('verify-registration', {}, JSON.stringify({ createSession: true }))).status, 400)
    const options = await post('generate-register-options')
    assert.equal(options.status, 200)
    assert.match(options.headers.get('set-cookie'), /^__Host-intelligents-8445\.passkey_challenge=.*HttpOnly/i)
    const data = await options.json()
    assert.equal(data.rp.id, new URL(site).hostname)
    assert.equal(data.user.name, account.username)
    const second = await (await post('generate-register-options')).json()
    assert.equal(second.user.id, data.user.id)
    assert.notEqual(second.challenge, data.challenge)
    assert.equal(data.authenticatorSelection.userVerification, 'required')
    assert.equal(data.authenticatorSelection.residentKey, 'required')
    db.prepare('UPDATE session SET createdAt = ? WHERE userId = ?').run(
      new Date(Date.now() - 360_000).toISOString(),
      account.id,
    )
    for (const path of [
      'list-user-passkeys',
      'generate-register-options',
      'verify-registration',
      'update-passkey',
      'delete-passkey',
    ]) {
      assert.equal((await post(path)).status, 403)
    }
    assert.equal((await request(site, '/api/account', { cookie })).status, 200)
    assert.equal(
      (
        await request(
          site,
          '/auth/passkey/generate-authenticate-options',
          { 'content-type': 'application/json' },
          'POST',
          undefined,
          '{}',
        )
      ).status,
      403,
    )
    for (let i = 0; i < 20; i++) assert.equal((await post('generate-authenticate-options', { cookie: '' })).status, 200)
    assert.equal(
      (await post('generate-authenticate-options', { cookie: '', 'x-forwarded-for': '192.0.2.4' })).status,
      429,
    )
  } finally {
    db.exec('DELETE FROM rateLimit')
    db.close()
  }
})

test('passkey enrollment and sign-in with a Chromium virtual authenticator', async (t) => {
  const { testBrowserPasskeys } = await import('./passkey-browser.mjs')
  const sibling = origins[1].replace(':8445', ':8444')
  const settingsModule = join(directory, 'passkey-settings.mjs')
  const oldDirectory = process.env.ASK_CONNECTOR_DIR
  // Exercise the real settings store. Keep unrelated API reads inside the fixture.
  await writeFile(
    settingsModule,
    `import { handleAi } from ${JSON.stringify(new URL('../../app/dist-server/ai.mjs', import.meta.url).href)};
    import { handleAi as fixture } from './inspect.mjs';
    export { route as handleAi };
    function route(req, res, ctx) { return (ctx.pathname === '/api/ai/settings' ? handleAi : fixture)(req, res, ctx); }`,
  )
  process.env.ASK_CONNECTOR_DIR = directory
  origins.push(sibling)
  try {
    await stop()
    await start(dual, 0, settingsModule)
    await testBrowserPasskeys(t, {
      site: origins[1],
      sibling,
      stats: origins[0],
      upstream: base,
      directory,
      login,
      request,
      sessionCookie,
      fetch: originalFetch,
      async setAccess(allowed) {
        const port = server.address().port
        await stop()
        await start(
          {
            ...dual,
            allowedEmails: allowed ? [...allowedEmails, 'passkey-fixture@gmail.com'] : ['replacement@example.test'],
          },
          port,
          settingsModule,
        )
      },
    })
  } finally {
    origins.pop()
    // The two browser suites share a fixture database and proxy IP. Give the next suite a fresh rate window.
    const fixture = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    try {
      fixture.exec('DELETE FROM rateLimit')
    } finally {
      fixture.close()
    }
    if (oldDirectory === undefined) delete process.env.ASK_CONNECTOR_DIR
    else process.env.ASK_CONNECTOR_DIR = oldDirectory
    await restart(legacy)
  }
})

test('server.mjs loads a Google-only file and enforces its top-level allowedEmails after restart', async (t) => {
  const origin = origins[0]
  await restart(dual)
  try {
    const cookie = sessionCookie(await login(origin, { provider: 'google' }))
    const expected = await (await request(origin, '/api/account', { cookie })).json()
    const allowed = await productionServer(t, { additionalProviders: [google], allowedEmails })
    assert.deepEqual(await (await originalFetch(allowed + '/api/account', { headers: { cookie } })).json(), expected)
    const page = await (await originalFetch(allowed + '/auth/login')).text()
    assert.match(page, /Continue with Google/)
    assert.doesNotMatch(page, /Tailscale/)
    const denied = await productionServer(t, { additionalProviders: [google], allowedEmails: ['another@example.test'] })
    assert.equal((await originalFetch(denied + '/api/account', { headers: { cookie } })).status, 401)
    const owned = await productionServer(t, {
      additionalProviders: [google],
      allowedEmails,
      ownerEmails: allowedEmails,
    })
    assert.deepEqual(await (await originalFetch(owned + '/api/account', { headers: { cookie } })).json(), expected)
    await assert.rejects(
      productionServer(t, { additionalProviders: [google], allowedEmails, ownerEmails: ['@example.test'] }),
      /exited/,
    )
  } finally {
    await restart(legacy)
  }
})

test('email enrollment binds its form to one browser, rejects existing accounts and limits retries', async (t) => {
  const script = '/auth/enroll/email-trial.js'
  const otherSite = { origin: origins[1] }
  const resource = await request(origins[0], script, otherSite)
  assert.equal(resource.status, 403)
  assert.equal(resource.headers.has('access-control-allow-origin'), false)
  assert.equal(resource.headers.get('set-cookie'), null)
  assert.equal((await request(origins[0], script, { origin: 'https://unregistered.test' })).status, 403)
  assert.equal((await request(origins[0], '/auth/enroll/email', otherSite)).status, 403)
  const { checkEnrollmentRoutes, enrollmentEmails, trialToken } = await import('./email-enrollment.mjs')
  const site = origins[1]
  await restart({
    ...dual,
    allowedEmails: enrollmentEmails,
    emailVerificationOriginTrials: { [site]: trialToken(site) },
  })
  try {
    await checkEnrollmentRoutes(t, { site, stats: origins[0], directory, request, login })
  } finally {
    await restart(legacy)
  }
})

test('email enrollment creates one durable passkey account and enforces recovery and invitation rules', async (t) => {
  const { checkBrowserEnrollment, enrollmentEmails, trialToken } = await import('./email-enrollment.mjs')
  const site = origins[1]
  const sibling = site.replace(':8445', ':8444')
  const config = { ...dual, allowedEmails: enrollmentEmails }
  origins.push(sibling)
  try {
    await restart({ ...config, emailVerificationOriginTrials: { [site]: trialToken(site) } })
    await checkBrowserEnrollment(t, {
      site,
      sibling,
      stats: origins[0],
      directory,
      request,
      login,
      upstream: base,
      fetch: originalFetch,
      async setAccess(allowed) {
        const port = server.address().port
        await stop()
        await start({ ...config, allowedEmails: allowed ? enrollmentEmails : ['another@gmail.com'] }, port)
      },
    })
  } finally {
    origins.pop()
    await restart(legacy)
  }
})

test('Google One Tap preserves the approved account through a broker session or an explicit owner migration', async () => {
  const site = origins[1]
  const audience = '12345-fixture.apps.googleusercontent.com'
  const email = 'one.tap@gmail.com'
  const newEmail = 'another.tap@gmail.com'
  const config = {
    additionalProviders: [google],
    allowedEmails: [email, newEmail],
    ownerEmails: [newEmail],
    googleOneTapClientId: audience,
  }
  await restart(config)
  const fromApp = createRequire(new URL('../../app/package.json', import.meta.url))
  const { createServer } = await import(pathToFileURL(fromApp.resolve('vite', { conditions: ['import'] })).href)
  const { explorerDevConfig } = await import('../../app/vite.explorer.ts')
  const root = await mkdtemp(join(tmpdir(), 'intelligents-google-vite-'))
  const vite = await createServer({
    ...explorerDevConfig(base, 8445),
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...explorerDevConfig(base, 8445).server, port: 0 },
  })
  try {
    await vite.listen()
    let via = 'http://127.0.0.1:' + vite.httpServer.address().port
    const begin = async (cookie = '', connect = false) => {
      const res = await request(
        site,
        connect ? '/auth/google?connect=1' : '/auth/login?return=%2Fsessions',
        { cookie },
        'GET',
        via,
      )
      const html = await res.text()
      assert.equal(res.status, 200)
      assert.match(html, /https:\/\/accounts.google.com\/gsi\/client/)
      return { nonce: html.match(/data-challenge="([^"]+)"/)[1], cookie: res.headers.getSetCookie()[0].split(';')[0] }
    }
    const finish = async (attempt, claims = {}, session = '', signingKey = key) => {
      const now = Math.floor(Date.now() / 1000)
      const data =
        encode({ alg: 'RS256', kid: 'key' }) +
        '.' +
        encode({
          iss: directIssuer,
          aud: audience,
          exp: now + 600,
          iat: now,
          nonce: attempt.nonce,
          sub: 'google-native',
          email_verified: true,
          email,
          ...claims,
        })
      const credential = data + '.' + sign('RSA-SHA256', Buffer.from(data), signingKey.privateKey).toString('base64url')
      return request(
        site,
        '/auth/one-tap/callback',
        {
          origin: site,
          'content-type': 'application/json',
          cookie: [attempt.cookie, session].filter(Boolean).join('; '),
        },
        'POST',
        via,
        JSON.stringify({ idToken: credential }),
      )
    }
    const broker = sessionCookie(
      await login(site, { provider: 'google', claims: { email, sub: 'existing-broker' } }, via),
    )
    const account = async (cookie) => (await request(site, '/api/account', { cookie }, 'GET', via)).json()
    const previous = await account(broker)
    assert.equal(previous.mayConnectGoogle, true)
    assert.equal((await finish(await begin())).status, 409)
    assert.equal((await finish(await begin(broker, true))).status, 403)
    const link = await begin(broker, true)
    assert.equal((await finish(link, { email: newEmail }, broker)).status, 409)
    const linked = await finish(await begin(broker, true), {}, broker)
    assert.equal(linked.status, 200, await linked.clone().text())
    assert.equal((await linked.json()).next, '/settings')
    const session = (response) =>
      response.headers
        .getSetCookie()
        .find((c) => c.includes('.session_token='))
        .split(';')[0]
    assert.deepEqual(await account(session(linked)), {
      id: previous.id,
      username: email,
      signInMethod: 'google-one-tap',
    })
    const again = await begin()
    const success = await finish(again)
    assert.equal(success.status, 200)
    assert.equal((await success.json()).next, '/sessions')
    assert.equal((await finish(again)).status, 401)
    for (const claims of [
      { nonce: 'invalid' },
      { aud: 'other' },
      { email_verified: false },
      { email: 'outside@example.test' },
      { exp: 1 },
    ]) {
      assert.equal((await finish(await begin(), claims)).status, 403)
    }
    assert.equal((await finish(await begin(), {}, '', wrongKey)).status, 403)
    const created = await finish(await begin(), { email: newEmail, sub: 'another-google' })
    assert.equal(created.status, 200)
    const separate = await account(session(created))
    assert.notEqual(separate.id, previous.id)
    assert.equal(separate.username, newEmail)
    // Only One Tap admits the separate account, so only its saved One Tap address can make it an owner.
    assert.equal(identity.isOwner(separate.id), true)
    assert.equal(identity.isOwner(previous.id), false)
    assert.equal(
      (await login(site, { provider: 'google', claims: { email: newEmail, sub: 'other-broker' } }, via)).status,
      401,
    )
    await restart({ ...config, allowedEmails: [newEmail] })
    assert.equal((await request(site, '/api/account', { cookie: session(success) })).status, 401)
    assert.equal(identity.permitsAccount(previous.id), false)
    assert.equal(identity.permitsAccount(separate.id), true)
    const migratedEmail = 'cutover@gmail.com'
    await restart({ ...config, allowedEmails: [migratedEmail] })
    via = base
    const oldSession = sessionCookie(
      await login(site, { provider: 'google', claims: { email: migratedEmail, sub: 'cutover-broker' } }, via),
    )
    const oldOwner = await account(oldSession)
    await restart({
      allowedEmails: [migratedEmail],
      googleOneTapClientId: audience,
      googleMigrationOwners: { [migratedEmail]: oldOwner.id },
    })
    via = base
    const migrated = await finish(await begin(), { email: migratedEmail, sub: 'cutover-native' })
    assert.equal(migrated.status, 200)
    assert.equal((await account(session(migrated))).id, oldOwner.id)
    assert.equal((await finish(await begin(), { email: migratedEmail, sub: 'different-subject' })).status, 409)
  } finally {
    await vite.close()
    await rm(root, { recursive: true, force: true })
    await restart(legacy)
  }
})
