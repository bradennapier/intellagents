import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { call, startApp, basic, APP_INDEX, EXPLORER_PASSWORD } from './helpers.mjs'

const rows = (n) => ({
  meta: [{ name: 'n', type: 'UInt64' }],
  data: Array.from({ length: n }, (_, i) => ({ n: i })),
  statistics: { elapsed: 0.01 },
})

describe('ClickHouse requests and answers', () => {
  const apps = []
  after(() => Promise.all(apps.map((a) => a.close())))
  const start = async (reply) => {
    const a = await startApp({ reply })
    apps.push(a)
    return a
  }

  test('ad-hoc SQL is sent unchanged (minus a final ;) with the read settings', async () => {
    const app = await start()
    const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql: '  SELECT 1;  ' } })
    assert.equal(res.status, 200, res.text)
    const sent = app.ch.requests.at(-1)
    assert.equal(sent.body, 'SELECT 1')
    assert.equal(sent.params.get('default_format'), 'JSON')
    assert.equal(sent.params.get('date_time_output_format'), 'iso')
    assert.equal(sent.params.get('session_timezone'), 'UTC')
    assert.equal(sent.params.get('limit'), '10001')
    assert.equal(sent.params.get('readonly'), null, 'the reader profile sets readonly, not the explorer')
    assert.deepEqual(res.json.columns, [{ name: 'x', type: 'UInt8' }])
    assert.deepEqual(res.json.rows, [{ x: 1 }])
  })

  test('SQL that reads an Ask thread table is refused, because a thread can be private to one account', async () => {
    const app = await start()
    for (const sql of [
      'SELECT * FROM ai.messages FINAL',
      'SELECT count() FROM `ai`.`threads`',
      "SELECT * FROM merge('ai', '^stream')",
    ]) {
      const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql } })
      assert.equal(res.status, 400, sql)
      assert.match(res.json.error, /private to one account/)
    }
    assert.equal(app.ch.requests.length, 0)
    assert.equal(
      (await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT * FROM ai.notes FINAL' } })).status,
      200,
    )
  })

  test('the thread table check also reads the ClickHouse form of the SQL, so a comment or an alias cannot hide a thread table', async () => {
    const formatted = new Map([
      ['SELECT * FROM ai/**/.messages', 'SELECT * FROM ai.messages'],
      ["SELECT '\\\\' AS a, * FROM ai.notes", "SELECT '\\\\' AS a, * FROM ai.notes"],
    ])
    const app = await start((request) => {
      const match = /^SELECT formatQuerySingleLine\('([\s\S]*)'\) AS sql$/.exec(request.body)
      if (!match) return null
      const text = match[1].replace(/\\(.)/g, '$1')
      return { body: { meta: [{ name: 'sql', type: 'String' }], data: [{ sql: formatted.get(text) ?? text }] } }
    })
    const refused = await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT * FROM ai/**/.messages' } })
    assert.equal(refused.status, 400)
    assert.match(refused.json.error, /private to one account/)
    assert.equal(app.ch.requests.length, 1, 'only the formatter call reached ClickHouse')
    assert.equal(app.ch.requests[0].params.get('max_query_size'), '16777216')
    for (const sql of [
      "WITH 'ai' AS d SELECT * FROM merge(d, '^messages$')",
      "SELECT * FROM merge('a' || 'i', '^threads$')",
      "SELECT * FROM loop('ai', 'threads')",
    ]) {
      assert.equal((await call(app.base, '/api/sql', { method: 'POST', body: { sql } })).status, 400, sql)
    }
    assert.equal(
      app.ch.requests.length,
      1,
      'a merge or loop call without a quoted database name is refused before ClickHouse',
    )
    const allowed = await call(app.base, '/api/sql', {
      method: 'POST',
      body: { sql: "SELECT '\\\\' AS a, * FROM ai.notes" },
    })
    assert.equal(allowed.status, 200, allowed.text)
    assert.equal(app.ch.requests.at(-1).body, "SELECT '\\\\' AS a, * FROM ai.notes")
    assert.equal(
      (
        await call(app.base, '/api/sql', {
          method: 'POST',
          body: { sql: "SELECT count() FROM merge('idb', '^parts$')" },
        })
      ).status,
      200,
    )
  })

  test('an empty SQL box or a missing JSON content type is refused', async () => {
    const app = await start()
    assert.equal((await call(app.base, '/api/sql', { method: 'POST', body: { sql: '  ' } })).status, 400)
    const res = await call(app.base, '/api/sql', {
      method: 'POST',
      body: 'sql=SELECT 1',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    assert.equal(res.status, 415)
    assert.equal(app.ch.requests.length, 0)
  })

  for (const pathname of ['/api/query', '/api/sql']) {
    test(`${pathname} stops an oversized upload and closes its connection with 413`, { timeout: 5000 }, async () => {
      const app = await start()
      const request = http.request(`${app.base}${pathname}`, {
        method: 'POST',
        headers: {
          Authorization: basic('anyone', EXPLORER_PASSWORD),
          'Content-Type': 'application/json',
          'Transfer-Encoding': 'chunked',
          Connection: 'keep-alive',
        },
      })
      request.on('error', () => {})
      const closed = once(request, 'close')
      try {
        const responseReady = once(request, 'response')
        request.write('x'.repeat(256 * 1024 + 1))
        const [response] = await responseReady
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        assert.equal(response.statusCode, 413)
        assert.equal(response.headers.connection, 'close')
        assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
          error: 'The request body is larger than 262144 bytes.',
        })
        await closed
        assert.equal(request.writableEnded, false)
        assert.equal(app.ch.requests.length, 0)
      } finally {
        request.destroy()
      }
    })
  }

  test('a ClickHouse error comes back as readable text', async () => {
    const app = await start(() => ({
      status: 400,
      body: 'Code: 62. DB::Exception: Syntax error: failed at position 8 (FROM): FROM. Expected one of: list of elements. (SYNTAX_ERROR) (version 26.3.64.3 (official build))\n',
    }))
    const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT FROM' } })
    assert.equal(res.status, 400)
    assert.equal(
      res.json.error,
      'Code: 62. DB::Exception: Syntax error: failed at position 8 (FROM): FROM. Expected one of: list of elements. (SYNTAX_ERROR)',
    )
  })

  test('output that is not JSON (a FORMAT clause) gets a clear message', async () => {
    const app = await start(() => ({ body: 'a,b\n1,2\n' }))
    const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT 1 FORMAT CSV' } })
    assert.equal(res.status, 400)
    assert.match(res.json.error, /Remove any FORMAT clause/)
  })

  test('an unreachable ClickHouse gives 502', async () => {
    const app = await start()
    await app.ch.close()
    const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT 1' } })
    assert.equal(res.status, 502)
    assert.match(res.json.error, /Cannot reach ClickHouse/)
  })

  test('the browser gets at most 10,000 rows', async () => {
    const app = await start(() => ({ body: rows(10001) }))
    const res = await call(app.base, '/api/sql', { method: 'POST', body: { sql: 'SELECT number FROM numbers(20000)' } })
    assert.equal(res.json.rows.length, 10000)
    assert.equal(res.json.truncated, true)
    assert.equal(res.json.rowCap, 10000)
  })

  test('a paged query sets the limit and offset settings for the page', async () => {
    const app = await start(() => ({ body: rows(200) }))
    const res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'paged', params: { node: 'abc' }, page: 2 },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.page, 2)
    assert.equal(res.json.pageSize, 200)
    const sent = app.ch.requests.at(-1)
    assert.equal(sent.params.get('limit'), '200')
    assert.equal(sent.params.get('offset'), '400')
    for (const page of [-1, 1.5, 'x']) {
      assert.equal(
        (await call(app.base, '/api/query', { method: 'POST', body: { name: 'paged', params: { node: 'abc' }, page } }))
          .status,
        400,
      )
    }
  })

  test('the app is served at / and the old explorer at /classic/, and paths cannot leave either folder', async () => {
    const app = await start()
    const index = await call(app.base, '/')
    assert.equal(index.status, 200)
    assert.equal(index.text, APP_INDEX)
    assert.match(index.headers.get('content-type'), /text\/html/)
    assert.match(index.headers.get('content-security-policy'), /default-src 'none'/)
    const classic = await call(app.base, '/classic/')
    assert.equal(classic.status, 200)
    assert.match(classic.text, /<title>intelligents<\/title>/)
    const assets = [...classic.text.matchAll(/(?:href|src)="([^"]+\.(?:css|js))"/g)].map((m) => m[1])
    assert.deepEqual(
      assets,
      ['style.css', 'core.js', 'vendor/marked.esm.js', 'vendor/chart.umd.min.js', 'app.js'],
      'relative, so they load under /classic/',
    )
    for (const asset of assets) assert.equal((await call(app.base, `/classic/${asset}`)).status, 200, asset)
    assert.match((await call(app.base, '/classic/vendor/chart.umd.min.js')).text, /Chart\.js v4\.6\.1/)
    for (const p of [
      '/../lib/app.mjs',
      '/%2e%2e/lib/app.mjs',
      '/..%2fserver.mjs',
      '/vendor/../../server.mjs',
      '/nope.html',
      '/%E0%A4%A',
      '/classic/..%2flib%2fapp.mjs',
      '/classic/%2e%2e/server.mjs',
      '/classic/nope.html',
      '/classic/missing',
    ]) {
      assert.equal((await call(app.base, p)).status, 404, p)
    }
    assert.equal((await call(app.base, '/api/unknown')).status, 404)
    assert.equal((await call(app.base, '/api')).status, 404)
  })
})
