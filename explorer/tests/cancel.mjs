import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { ClickHouseError, QueryCancelledError, queryClickHouse } from '../lib/clickhouse.mjs'
import { createMediaRoutes } from '../lib/media.mjs'
import { startApp, testSession } from './helpers.mjs'

/**
 * A ClickHouse stub that never answers.
 * - `next()` resolves with the next request: its URL and `closed`, which resolves when the explorer closes that connection.
 */
async function startSilentClickHouse() {
  const waiting = []
  const server = http.createServer((req, res) => {
    waiting.shift()?.({ url: new URL(req.url, 'http://stub'), closed: once(res, 'close') })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    close: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

const settle = async (check) => {
  for (let tries = 0; tries < 200 && !check(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

describe('queryClickHouse with a signal', () => {
  test('an aborted signal closes the ClickHouse connection and throws QueryCancelledError', async (t) => {
    const ch = await startSilentClickHouse()
    t.after(ch.close)
    const controller = new AbortController()
    const next = ch.next()
    const running = queryClickHouse({
      url: ch.url,
      user: 'reader',
      password: 'x',
      sql: 'SELECT 1',
      signal: controller.signal,
    })
    const request = await next
    assert.equal(request.url.searchParams.get('cancel_http_readonly_queries_on_client_close'), '1')
    controller.abort()
    await assert.rejects(running, QueryCancelledError)
    await request.closed
  })

  test('the timeout still answers "no answer" when a signal is also given', async (t) => {
    const ch = await startSilentClickHouse()
    t.after(ch.close)
    const running = queryClickHouse({
      url: ch.url,
      user: 'reader',
      password: 'x',
      sql: 'SELECT 1',
      timeoutMs: 30,
      signal: new AbortController().signal,
    })
    await assert.rejects(
      running,
      (error) => error instanceof ClickHouseError && error.status === 502 && /no answer/.test(error.message),
    )
  })
})

describe('a browser request that closes before the answer', () => {
  const routes = [
    { method: 'POST', path: '/api/query', body: { name: 'by_group', params: {} }, comment: 'explorer:by_group' },
    { method: 'POST', path: '/api/sql', body: { sql: 'SELECT 1' }, comment: 'explorer:adhoc-check' },
    { method: 'GET', path: '/api/media/part/s1/u1', comment: 'explorer:media' },
  ]
  for (const route of routes) {
    test(`${route.method} ${route.path} stops its ClickHouse query, sends nothing and logs no error`, async (t) => {
      const ch = await startSilentClickHouse()
      t.after(ch.close)
      const lines = []
      const errors = []
      const app = await startApp({
        clickhouseUrl: ch.url,
        log: { log: (line) => lines.push(line), error: (error) => errors.push(error) },
      })
      t.after(app.close)
      const controller = new AbortController()
      const next = ch.next()
      const browser = fetch(app.base + route.path, {
        method: route.method,
        headers: { Cookie: testSession, ...(route.body ? { 'Content-Type': 'application/json' } : {}) },
        body: route.body ? JSON.stringify(route.body) : undefined,
        signal: controller.signal,
      })
      const request = await next
      assert.equal(request.url.searchParams.get('log_comment'), route.comment)
      assert.equal(request.url.searchParams.get('cancel_http_readonly_queries_on_client_close'), '1')
      controller.abort()
      await assert.rejects(browser, { name: 'AbortError' })
      await request.closed
      await settle(() => lines.length > 0)
      assert.deepEqual(errors, [])
      assert.match(lines.join('\n'), new RegExp(`^${route.method} ${route.path} closed \\d+ms$`))
    })
  }
})

describe('media reads with a signal', () => {
  test('the handler passes the signal to its query, and a closed request sends nothing', async () => {
    const controller = new AbortController()
    let seen
    const handler = createMediaRoutes({
      clickhouseUrl: 'http://unused.invalid',
      readerPassword: 'x',
      json: (sql, params, signal) => {
        seen = signal
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new QueryCancelledError()))
        })
      },
      raw: async () => Buffer.alloc(0),
    })
    const sends = []
    const url = new URL('/api/media/part/s1/u1', 'http://localhost')
    const running = handler(
      { method: 'GET', headers: {} },
      {},
      url,
      (res, status) => sends.push(status),
      controller.signal,
    )
    await settle(() => seen !== undefined)
    assert.equal(seen, controller.signal)
    controller.abort()
    await assert.rejects(running, QueryCancelledError)
    assert.deepEqual(sends, [])
  })

  test('a read that waits for a place does not start after its request closed', async () => {
    let reads = 0
    const handler = createMediaRoutes({
      clickhouseUrl: 'http://unused.invalid',
      readerPassword: 'x',
      json: async () => {
        reads += 1
        return { data: [] }
      },
      raw: async () => Buffer.alloc(0),
    })
    const controller = new AbortController()
    controller.abort()
    const sends = []
    const url = new URL('/api/media/part/s1/u1', 'http://localhost')
    await handler({ method: 'GET', headers: {} }, {}, url, (res, status) => sends.push(status), controller.signal)
    assert.equal(reads, 0)
    assert.deepEqual(sends, [])
  })
})
