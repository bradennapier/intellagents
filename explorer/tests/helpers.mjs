import http from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../lib/app.mjs'

export const EXPLORER_PASSWORD = 'test-explorer-password'
export const testSession = 'fixture-session=test-user'
export const testIdentity = {
  account: (req) => (req.headers.cookie === testSession ? { id: 'verified-user', username: 'Test User' } : undefined),
}
export const READER_PASSWORD = 'test-reader-password'

/** Saved queries that the API tests run. Their SQL never reaches a real database. */
export const FIXTURES = {
  'by_group.sql': `-- @title By group
-- @description Calls per group.
-- @group project host tool
-- @chart bar x=key y=calls
SELECT toString({group:Identifier}) AS key, count() AS calls
FROM idb.parts
WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ({project:String} = '' OR project = {project:String})
GROUP BY key
`,
  'typed.sql': `-- @title Typed parameters
-- @param top = 25 | Rows
-- @param label | A required text
SELECT {top:UInt32} AS top, {label:String} AS label, {day:Date} AS day, {ratio:Float64} AS ratio, {flag:Bool} AS flag;
`,
  'paged.sql': `-- @title Paged
-- @param node | Node
-- @paged 200
-- @hidden
SELECT number FROM numbers(1000) WHERE {node:String} != ''
`,
  'broken.sql': `-- @title Broken
SELECT {values:Array(String)} AS v
`,
  'notes.txt': 'SELECT 1',
}

export async function fixtureDir(extra = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'idb-explorer-'))
  for (const [name, text] of Object.entries({ ...FIXTURES, ...extra })) await writeFile(path.join(dir, name), text)
  return dir
}

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)))

/**
 * A stub ClickHouse HTTP server. It records every request and answers with `reply(request)`,
 * which returns `{ status, body }`. The default answer is one row of JSON output.
 */
export async function startStubClickHouse(reply) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const url = new URL(req.url, 'http://stub')
    const record = {
      method: req.method,
      url,
      params: url.searchParams,
      body: Buffer.concat(chunks).toString('utf8'),
      headers: req.headers,
    }
    requests.push(record)
    const out = reply ? reply(record) : null
    const body = out?.body ?? {
      meta: [{ name: 'x', type: 'UInt8' }],
      data: [{ x: 1 }],
      rows: 1,
      statistics: { elapsed: 0.001, rows_read: 1, bytes_read: 1 },
    }
    res.writeHead(out?.status ?? 200, { 'Content-Type': 'application/json' })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  const url = await listen(server)
  return { url, requests, close: () => new Promise((r) => server.close(r)) }
}

/** The `index.html` of the stub app folder that {@link startApp} serves at `/`. */
export const APP_INDEX = '<!doctype html><title>App</title>'

/** A stub React app build: `index.html` and one script. */
export async function appFixtureDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'idb-app-'))
  await writeFile(path.join(dir, 'index.html'), APP_INDEX)
  await writeFile(path.join(dir, 'main.js'), 'export const app = true;')
  await writeFile(path.join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  return dir
}

/**
 * Starts the explorer against a stub ClickHouse, with a stub app folder at `/`. Close both with `close()`.
 * - `clickhouseUrl` replaces the stub, for a test with its own ClickHouse server. `log` replaces the silent logger.
 */
export async function startApp({ reply, queriesDir, clickhouseUrl, log = { log() {}, error() {} } } = {}) {
  const ch = await startStubClickHouse(reply)
  const dir = queriesDir ?? (await fixtureDir())
  const appDir = await appFixtureDir()
  const server = createApp({
    identity: testIdentity,
    queriesDir: dir,
    appDir,
    clickhouseUrl: clickhouseUrl ?? ch.url,
    readerPassword: READER_PASSWORD,
    explorerPassword: EXPLORER_PASSWORD,
    log,
  })
  const base = await listen(server)
  return {
    base,
    ch,
    dir,
    close: async () => {
      await new Promise((r) => server.close(r))
      await ch.close()
    },
  }
}

export const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`

/** Calls the explorer. `auth: false` sends no login. */
export async function call(base, pathname, { method = 'GET', body, auth, headers = {} } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(auth === undefined ? { Cookie: testSession } : auth ? { Authorization: auth } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, text, json }
}
