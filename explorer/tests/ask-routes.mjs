import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createApp } from '../lib/app.mjs'
import { call, basic, testSession, testIdentity, EXPLORER_PASSWORD } from './helpers.mjs'

const OLD_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types dompurify"
const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types dompurify default"
const SAME_ORIGIN = { 'Sec-Fetch-Site': 'same-origin' }
const FAKE_MODULE = `
let calls = 0;
export async function handleAi(req, res, ctx) {
  ctx.log.log('fake module');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    pathname: ctx.pathname, method: ctx.method, body: ctx.body,
    config: ctx.config, hasBody: Object.hasOwn(ctx, 'body'),
    logger: typeof ctx.log.error, requestUrl: req.url, calls: ++calls,
    bodyBytes: ctx.body ? Buffer.byteLength(JSON.stringify(ctx.body)) : 0,
  }));
}
`

async function fixture(t, moduleSource = FAKE_MODULE) {
  const dir = await mkdtemp(path.join(tmpdir(), 'idb-ask-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const aiModule = path.join(dir, 'ai # module.mjs')
  const appDir = path.join(dir, 'app')
  await mkdir(appDir)
  await writeFile(path.join(appDir, 'index.html'), '<h1>Ask</h1>')
  await writeFile(path.join(appDir, 'main.js'), 'export const app = true;')
  await writeFile(path.join(appDir, 'data.json'), '{"ok":true}')
  await writeFile(path.join(appDir, 'font.woff2'), 'font bytes')
  if (moduleSource !== null) await writeFile(aiModule, moduleSource)
  return { dir, aiModule, appDir }
}

async function start(t, moduleSource = FAKE_MODULE, identity = testIdentity) {
  const files = await fixture(t, moduleSource)
  const errors = []
  const config = {
    identity,
    queriesDir: files.dir,
    explorerPassword: EXPLORER_PASSWORD,
    clickhouseUrl: 'http://unused.invalid:8123',
    readerPassword: 'fake-reader',
    agentPassword: 'fake-agent',
    proxyBaseUrl: 'https://unused.invalid',
    proxyKeyFile: '/fake/key',
    aiModule: files.aiModule,
    appDir: files.appDir,
    log: {
      log() {},
      error(error) {
        errors.push(error)
      },
    },
  }
  const server = createApp(config)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
      }),
  )
  return { ...files, config, errors, base: `http://127.0.0.1:${server.address().port}` }
}

test('Ask returns 503 when its module is absent and can load a later deployment', async (t) => {
  const app = await start(t, null)
  for (const pathname of ['/api/chat', '/api/ai/models']) {
    const res = await call(app.base, pathname)
    assert.equal(res.status, 503)
    assert.equal(res.json.error, 'The Ask agent is not deployed.')
  }
  await writeFile(app.aiModule, FAKE_MODULE)
  assert.equal((await call(app.base, '/api/ai/models')).status, 200)
})

test('Ask passes the request context and imports its module once', async (t) => {
  const app = await start(t)
  const get = await call(app.base, '/api/ai/models?extra=value')
  assert.equal(get.status, 200)
  assert.equal(get.headers.get('content-security-policy'), OLD_CSP)
  assert.deepEqual(get.json, {
    pathname: '/api/ai/models',
    method: 'GET',
    config: {
      clickhouseUrl: app.config.clickhouseUrl,
      readerPassword: 'fake-reader',
      agentPassword: 'fake-agent',
      proxyBaseUrl: 'https://unused.invalid',
      proxyKeyFile: '/fake/key',
    },
    hasBody: true,
    logger: 'function',
    requestUrl: '/api/ai/models?extra=value',
    calls: 1,
    bodyBytes: 0,
  })
  await writeFile(app.aiModule, 'throw new Error("must not import again");')
  for (const [pathname, method] of [
    ['/api/chat', 'POST'],
    ['/api/ai/threads/id', 'PATCH'],
    ['/api/ai/threads/id', 'DELETE'],
    ['/api/ai/projects/e2e-repo', 'PUT'],
  ]) {
    const body = { threadId: 'thread-1', messages: [] }
    const res = await call(app.base, pathname, { method, body, headers: SAME_ORIGIN })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.method, method)
    assert.equal(res.json.pathname, pathname)
    assert.deepEqual(res.json.body, body)
    assert.ok(res.json.calls > 1)
  }
})

test('only a personal session gives the Ask handler an account ID', async (t) => {
  const app = await start(
    t,
    `export function handleAi(req, res) {
    res.end(JSON.stringify({ id: req.explorerAccountId ?? null }));
  }`,
  )
  const headers = {
    'X-Explorer-Account-Id': 'somebody-else',
    'Cf-Access-Authenticated-User-Email': 'person@example.test',
  }
  assert.deepEqual((await call(app.base, '/api/ai/models', { headers })).json, { id: 'verified-user' })
  assert.deepEqual(
    (await call(app.base, '/api/ai/models', { headers, auth: basic('verified-user', EXPLORER_PASSWORD) })).json,
    { id: null },
  )
})

test('only the owner session tells the Ask handler that it is the install owner', async (t) => {
  const echo = `export function handleAi(req, res) {
    res.end(JSON.stringify({ owner: req.explorerInstallOwner ?? null }));
  }`
  const owner = await start(t, echo, { ...testIdentity, isOwner: (id) => id === 'verified-user' })
  assert.deepEqual((await call(owner.base, '/api/ai/models')).json, { owner: true })
  assert.deepEqual(
    (await call(owner.base, '/api/ai/models', { auth: basic('verified-user', EXPLORER_PASSWORD) })).json,
    { owner: null },
  )
  const other = await start(t, echo, { ...testIdentity, isOwner: (id) => id === 'owner@example.test' })
  assert.deepEqual((await call(other.base, '/api/ai/models')).json, { owner: false })
  const noRule = await start(t, echo)
  assert.deepEqual((await call(noRule.base, '/api/ai/models')).json, { owner: false })
  const asyncRule = await start(t, echo, { ...testIdentity, isOwner: async () => true })
  assert.deepEqual((await call(asyncRule.base, '/api/ai/models')).json, { owner: false })
})

test('Ask requires login and same-origin headers for POST, PUT, PATCH and DELETE', async (t) => {
  const app = await start(t)
  for (const pathname of [
    '/api/chat',
    '/api/ai/threads',
    '/api/ai/projects/e2e-repo',
    '/api/ai/linear/issues/SHOP-142',
  ]) {
    assert.equal((await call(app.base, pathname, { auth: false })).status, 401)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const site of [undefined, 'cross-site', 'same-site', 'none']) {
        const headers = site ? { 'Sec-Fetch-Site': site } : {}
        assert.equal((await call(app.base, pathname, { method, body: {}, headers })).status, 403)
      }
    }
  }
})

test('Linear issue previews use the authenticated Ask module route', async (t) => {
  const app = await start(t)
  const pathname = '/api/ai/linear/issues/SHOP-142'
  const response = await call(app.base, pathname)
  assert.equal(response.status, 200)
  assert.equal(response.json.pathname, pathname)
  assert.equal(response.json.method, 'GET')
  assert.equal(response.json.hasBody, true)
  assert.equal(response.json.bodyBytes, 0)
})

test('the MCP endpoint accepts authenticated native clients and checks browser origins', async (t) => {
  const app = await start(t)
  const endpoint = '/api/ai/mcp'
  const options = { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }
  assert.equal((await call(app.base, endpoint, { ...options, auth: false })).status, 401)
  assert.equal((await call(app.base, endpoint, options)).status, 200)
  assert.equal(
    (await call(app.base, endpoint, { ...options, headers: { ...SAME_ORIGIN, Origin: app.base } })).status,
    200,
  )
  for (const headers of [
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { ...SAME_ORIGIN, Origin: 'https://other.example' },
  ]) {
    assert.equal((await call(app.base, endpoint, { ...options, headers })).status, 403)
  }
  assert.equal((await call(app.base, '/api/chat', options)).status, 403)
})

for (const method of ['DELETE', 'PATCH']) {
  test(`Ask accepts ${method} with no body and no JSON content type`, async (t) => {
    const app = await start(t)
    const response = await call(app.base, '/api/ai/threads/id', { method, headers: SAME_ORIGIN })
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.json.body, {})
    const invalid = await call(app.base, '/api/ai/threads/id', {
      method,
      body: 'text',
      headers: { ...SAME_ORIGIN, 'Content-Type': 'text/plain' },
    })
    assert.equal(invalid.status, 415, invalid.text)
  })
}

/** Sends one GET without following a redirect. Returns the status and the `Location` header. */
async function redirectOf(base, pathname, signedIn = true) {
  const response = await fetch(`${base}${pathname}`, {
    redirect: 'manual',
    headers: signedIn ? { Cookie: testSession } : {},
  })
  await response.text()
  return { status: response.status, location: response.headers.get('location') }
}

test('old /app/ links and /classic answer 308 to the matching route with the query string', async (t) => {
  const app = await start(t)
  for (const [from, to] of [
    ['/app', '/charts'],
    ['/app/', '/charts'],
    ['/app/?origin=all&model=opus', '/charts?origin=all&model=opus'],
    ['/app/charts?metric=cost', '/charts?metric=cost'],
    ['/app/ask', '/ask'],
    ['/app/ask?thread=t-1&demo=1', '/ask?thread=t-1&demo=1'],
    ['/app/saved', '/saved'],
    ['/app/saved?tab=tags&tag=bug+fix', '/saved?tab=tags&tag=bug+fix'],
    ['/app/sessions?project=x', '/sessions?project=x'],
    ['/app/session/a1b2c3d4?part=p-1&q=tool%20error', '/session/a1b2c3d4?part=p-1&q=tool%20error'],
    ['/app/assets/index-abc.js', '/assets/index-abc.js'],
    ['/app//example.com/x', '/example.com/x'],
    ['/classic', '/classic/'],
    ['/classic?x=1', '/classic/?x=1'],
  ]) {
    assert.deepEqual(await redirectOf(app.base, from), { status: 308, location: to }, from)
  }
  for (const pathname of ['/apps', '/application', '/classical']) {
    assert.equal((await redirectOf(app.base, pathname)).status, 200, `${pathname} is an app client route`)
  }
  assert.equal((await redirectOf(app.base, '/app/sessions', false)).status, 401, 'the redirect needs the login too')
})

test('a module error returns 500, logs the error and leaves old routes available', async (t) => {
  for (const source of [
    'export async function handleAi() { throw new Error("handler failed"); }',
    'throw new Error("import failed");',
    'export async function handleAi(req, res) { res.write("partial"); throw new Error("stream failed"); }',
  ]) {
    const app = await start(t, source)
    if (source.includes('partial')) {
      await assert.rejects(() => call(app.base, '/api/chat'))
    } else {
      assert.equal((await call(app.base, '/api/chat')).status, 500)
    }
    assert.equal(app.errors.length, 1)
    assert.match(app.errors[0].message, /failed/)
    assert.equal((await call(app.base, '/api/queries')).status, 200)
    assert.equal((await call(app.base, '/')).status, 200)
  }
})

test('chat accepts 32 MB and rejects larger JSON while other routes keep 256 KB', async (t) => {
  const app = await start(
    t,
    `export async function handleAi(req, res, ctx) {
    res.end(JSON.stringify({ bytes: Buffer.byteLength(JSON.stringify(ctx.body)) }));
  }`,
  )
  const jsonBody = (bytes) => '{"text":"' + 'x'.repeat(bytes - 11) + '"}'
  for (const [pathname, limit] of [
    ['/api/chat', 32 * 1024 * 1024],
    ['/api/ai/threads', 256 * 1024],
  ]) {
    const accepted = await call(app.base, pathname, { method: 'POST', body: jsonBody(limit), headers: SAME_ORIGIN })
    assert.equal(accepted.status, 200, accepted.text)
    assert.equal(accepted.json.bytes, limit)
    const rejected = await call(app.base, pathname, { method: 'POST', body: jsonBody(limit + 1), headers: SAME_ORIGIN })
    assert.equal(rejected.status, 413, rejected.text)
  }
  for (const pathname of ['/api/query', '/api/sql']) {
    const res = await call(app.base, pathname, { method: 'POST', body: jsonBody(256 * 1024 + 1) })
    assert.equal(res.status, 413, res.text)
  }
})

test('/ serves the app files and client routes with the exact app CSP', async (t) => {
  const app = await start(t)
  for (const pathname of ['/', '/sessions', '/session/a1b2c3d4', '/ask', '/threads/id', '/missing']) {
    const res = await call(app.base, pathname)
    assert.equal(res.status, 200, pathname)
    assert.equal(res.text, '<h1>Ask</h1>', pathname)
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.equal(res.headers.get('content-security-policy'), APP_CSP, pathname)
  }
  for (const [file, type, text] of [
    ['main.js', 'text/javascript; charset=utf-8', 'export const app = true;'],
    ['data.json', 'application/json; charset=utf-8', '{"ok":true}'],
    ['font.woff2', 'font/woff2', 'font bytes'],
  ]) {
    const res = await call(app.base, `/${file}`)
    assert.equal(res.status, 200)
    assert.equal(res.text, text)
    assert.equal(res.headers.get('content-type'), type)
    assert.equal(res.headers.get('content-security-policy'), APP_CSP)
  }
  assert.equal((await call(app.base, '/main.js', { method: 'HEAD' })).text, '')
  for (const pathname of ['/missing.js', '/..%2findex.html']) {
    const res = await call(app.base, pathname)
    assert.equal(res.status, 404, pathname)
    assert.equal(res.headers.get('content-security-policy'), APP_CSP, pathname)
  }
  for (const pathname of ['/', '/ask', '/classic/', '/api/queries']) {
    assert.equal((await call(app.base, pathname, { auth: false })).status, 401, pathname)
  }
})

test('/api/*, /healthz and the old explorer under /classic/ keep the old CSP', async (t) => {
  const app = await start(t)
  for (const pathname of [
    '/healthz',
    '/api/queries',
    '/api/unknown',
    '/classic/',
    '/classic/app.js',
    '/classic/vendor/chart.umd.min.js',
    '/classic/missing.js',
  ]) {
    const res = await call(app.base, pathname)
    assert.equal(res.headers.get('content-security-policy'), OLD_CSP, pathname)
  }
  const classic = await call(app.base, '/classic/')
  assert.equal(classic.status, 200)
  assert.match(classic.text, /<script type="module" src="app\.js"><\/script>/)
})

test('server entry point reads the Ask environment overrides', async (t) => {
  const files = await fixture(t)
  const serverFile = fileURLToPath(new URL('../server.mjs', import.meta.url))
  const child = spawn(process.execPath, [serverFile], {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      EXPLORER_PASSWORD,
      IDB_QUERIES_DIR: files.dir,
      CLICKHOUSE_URL: 'http://env.invalid:8123',
      IDB_READER_PASSWORD: 'env-reader',
      IDB_AGENT_PASSWORD: 'env-agent',
      PROXY_BASE_URL: 'https://env-proxy.invalid',
      PROXY_KEY_FILE: '/env/key',
      IDB_AI_MODULE: files.aiModule,
      IDB_APP_DIR: files.appDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await exited
    }
  })
  let output = ''
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The test server did not start.')), 10000)
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      reject(new Error('The test server exited before it started.'))
    })
    child.stdout.on('data', (chunk) => {
      output += chunk
      const match = output.match(/explorer listening on 127\.0\.0\.1:(\d+)/)
      if (match) {
        clearTimeout(timeout)
        resolve(`http://127.0.0.1:${match[1]}`)
      }
    })
  })
  const res = await call(base, '/api/ai/models', { auth: basic('eval', EXPLORER_PASSWORD) })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.config, {
    clickhouseUrl: 'http://env.invalid:8123',
    readerPassword: 'env-reader',
    agentPassword: 'env-agent',
    proxyBaseUrl: 'https://env-proxy.invalid',
    proxyKeyFile: '/env/key',
  })
  assert.equal((await call(base, '/ask')).status, 401)
})
