import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../lib/app.mjs'
import { basic, call, EXPLORER_PASSWORD } from './helpers.mjs'

const KEY = 'updater-key-0123456789abcdef0123456789abcdef'
const ORIGIN = 'https://explorer.test'
const OWNER = { Cookie: 'who=owner' }
const OTHER = { Cookie: 'who=other' }
const BROWSER = { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' }
const AGENT_TOKEN = 'Bearer idb_at_' + 'A'.repeat(43)
const POLL = '/api/updater/poll'
const REPORT = '/api/updater/report'

/**
 * Test identity with an owner and a second account. The cookie `who=` picks the account.
 * - `isOwner` and `owner: true` both mark the owner, so the test works with either owner rule of `explorer/lib/app.mjs`.
 */
const identity = {
  account: (req) => {
    const who = /who=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
    return who === 'owner'
      ? { id: 'owner-a', username: 'Owner', owner: true }
      : who === 'other'
        ? { id: 'user-b', username: 'Other' }
        : undefined
  },
  isOwner: (id) => id === 'owner-a',
  requestOrigin: () => ORIGIN,
  permitsAccount: async () => true,
}
const agentTokens = { ownerForBearer: (header) => (header === AGENT_TOKEN ? 'owner-a' : undefined) }

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hmac = (text, key = KEY) => createHmac('sha256', key).update(text).digest('hex')
const nonce = () => randomBytes(16).toString('hex')

/** The signature of C2: method, path without query, `t`, `n` and the SHA-256 of the body bytes. */
const sign = (method, pathname, t, n, body, key = KEY) =>
  hmac(`${method}\n${pathname}\n${t}\n${n}\n${sha256(body)}`, key)

/** The report that the host updater sends. `over` replaces top-level keys. */
const report = (over = {}) => ({
  checkedAt: 1000,
  checkId: null,
  fetchedAt: 1000,
  fetchError: null,
  state: 'available',
  reasonCode: null,
  branch: 'main',
  upstream: 'origin/main',
  current: { sha: 'aaaaaaa', date: '2026-12-01' },
  latest: { sha: 'bbbbbbb', date: '2026-12-05' },
  behind: 2,
  ahead: 0,
  changes: 2,
  conflicts: [],
  highlights: [
    {
      title: 'Add the updater',
      number: 12,
      parts: ['app', 'install'],
      date: '2026-12-05',
      items: [{ title: 'A routes file', text: 'It holds the routes.' }],
    },
  ],
  more: 1,
  authors: 1,
  compareUrl: 'https://github.com/example/intellagents/compare/aaaaaaa...bbbbbbb',
  impact: { app: true, database: false, views: ['parts'], storedLines: 10, collector: { from: '0.6.0', to: '0.7.0' } },
  ...over,
})

const job = (over = {}) => ({
  id: 'job-1',
  state: 'running',
  startedAt: 5,
  finishedAt: null,
  steps: { fetch: { state: 'running' } },
  error: null,
  code: null,
  logTail: [],
  ...over,
})

/** Starts the explorer in this process with a movable clock. The clock starts at the real time. */
async function start(t, { key = KEY, clock = { now: Date.now() }, ...rest } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'idb-updates-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const logs = []
  const server = createApp({
    identity,
    agentTokens,
    queriesDir: dir,
    appDir: dir,
    clickhouseUrl: 'http://unused.invalid:8123',
    readerPassword: 'fake-reader',
    explorerPassword: EXPLORER_PASSWORD,
    updaterKey: key,
    now: () => clock.now,
    log: { log: (line) => logs.push(line), error() {} },
    ...rest,
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
      }),
  )
  const base = `http://127.0.0.1:${server.address().port}`
  /** Sends a signed request. `over` can replace `t`, `n`, `sig`, `key`, `header` (the whole header) and `headers`. */
  const signed = async (pathname, payload = {}, over = {}) => {
    const method = over.method ?? 'POST'
    const body = method === 'GET' ? '' : typeof payload === 'string' ? payload : JSON.stringify(payload)
    const n = over.n ?? nonce()
    const at = over.t ?? clock.now
    const sig = over.sig ?? sign(method, pathname, at, n, body, over.key ?? KEY)
    const res = await call(base, pathname + (over.query ?? ''), {
      method,
      body: method === 'GET' ? undefined : body,
      auth: false,
      headers: {
        ...(over.header === null ? {} : { 'X-Intellagents-Updater': over.header ?? `t=${at}, n=${n}, sig=${sig}` }),
        ...over.headers,
      },
    })
    res.n = n
    res.answerSigned = () => {
      const given = /^sig=([0-9a-f]{64})$/.exec(res.headers.get('X-Intellagents-Answer') ?? '')?.[1]
      return given === hmac(`answer\n${n}\n${res.status}\n${sha256(Buffer.from(res.text))}`)
    }
    return res
  }
  const get = (as = OWNER) => call(base, '/api/update', { auth: false, headers: as })
  const post = (action, headers = { ...OWNER, ...BROWSER, 'X-Expected-Account': 'owner-a' }) =>
    call(base, '/api/update', { method: 'POST', auth: false, body: { action }, headers })
  const poll = (body = { collector: null, job: null }, over) => signed(POLL, body, over)
  const send = (r = report(), over) => signed(REPORT, r, over)
  /** One poll and one report, so that the owner can ask for an update. */
  const ready = async (reportOver) => {
    assert.equal((await poll()).status, 200)
    assert.equal((await send(report(reportOver))).status, 200)
  }
  /** Log lines that the app wrote so far, after the logger had time to run. */
  const logged = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return logs.length
  }
  return { base, clock, logs, signed, get, post, poll, send, ready, logged }
}

test('Status is { canUpdate: false } for a non-owner and for the owner before the first poll', async (t) => {
  const app = await start(t)
  assert.deepEqual((await app.get(OWNER)).json, { canUpdate: false })
  assert.deepEqual((await app.get(OTHER)).json, { canUpdate: false })
  assert.equal((await app.poll({ collector: { version: '0.6.0' }, job: null })).status, 200)
  assert.deepEqual((await app.get(OTHER)).json, { canUpdate: false })
  const status = (await app.get(OWNER)).json
  assert.deepEqual(status, {
    canUpdate: true,
    report: null,
    updater: { seenAt: app.clock.now, online: true, collector: { version: '0.6.0' } },
    job: null,
    request: null,
  })
  assert.equal((await call(app.base, '/api/update', { auth: false })).status, 401)
})

test('rule 1: a valid signature gets 200 and a signed answer', async (t) => {
  const app = await start(t)
  const res = await app.poll()
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { request: null, needReport: true })
  assert.ok(res.answerSigned())
  const report400 = await app.send({ nope: 1 })
  assert.equal(report400.status, 400)
  assert.ok(report400.answerSigned())
})

test('rule 1: requests without a valid signature get 401', async (t) => {
  const app = await start(t)
  const body = JSON.stringify({ collector: null, job: null })
  const n = nonce()
  const good = sign('POST', POLL, app.clock.now, n, body)
  const flipped = good.replace(/^./, (c) => (c === '0' ? '1' : '0'))
  const cases = {
    'no header': { header: null },
    'wrong sig': { sig: flipped },
    'sig of another key': { key: 'another-key-another-key-another-key-00' },
    'sig that is not 64 hex characters': { header: `t=${app.clock.now}, n=${n}, sig=xyz` },
    'uppercase sig': { header: `t=${app.clock.now}, n=${n}, sig=${good.toUpperCase()}` },
    'n that is too short': { header: `t=${app.clock.now}, n=abcd, sig=${good}` },
    't 61 s old': { t: app.clock.now - 61_000 },
    't 61 s ahead': { t: app.clock.now + 61_000 },
    'a query string': { query: '?x=1' },
    'Authorization header': { headers: { Authorization: 'Bearer x' } },
    'Basic with the updater key': { headers: { Authorization: basic('updater', KEY) } },
    'Basic with the explorer password': { headers: { Authorization: basic('explorer', EXPLORER_PASSWORD) } },
    'cookie account without a header': { header: null, headers: OWNER },
  }
  for (const [name, over] of Object.entries(cases)) {
    const res = await app.signed(POLL, body, { n, ...over })
    assert.equal(res.status, 401, name)
    assert.equal(res.headers.get('X-Intellagents-Answer'), null, name)
  }
  // A changed body with the old signature.
  assert.equal((await app.signed(POLL, '{"collector":null,"job":null,"x":1}', { n, sig: good })).status, 401)
  // A poll signature sent to the report route.
  assert.equal((await app.signed(REPORT, body, { n, sig: good })).status, 401)
  // None of the refusals used up `n`.
  assert.equal((await app.signed(POLL, body, { n, sig: good })).status, 200)
})

test('rule 1: the clock refusal has its own text (the start refusal is in the restart test)', async (t) => {
  const app = await start(t)
  const old = await app.poll(undefined, { t: app.clock.now - 61_000 })
  assert.deepEqual(old.json, { error: 'The clocks of the app and the updater differ by more than 60 s.' })
})

test('rule 1: an empty key refuses every request', async (t) => {
  for (const key of ['', null]) {
    const app = await start(t, { key })
    assert.equal((await app.poll(undefined, { key: '' })).status, 401)
    assert.equal((await app.poll()).status, 401)
  }
})

test('rule 1: an agent token gets 403 and an account gets 401', async (t) => {
  const app = await start(t)
  const bearer = await call(app.base, POLL, { method: 'POST', auth: AGENT_TOKEN, body: {} })
  assert.equal(bearer.status, 403)
  const account = await call(app.base, POLL, { method: 'POST', auth: false, body: {}, headers: OWNER })
  assert.equal(account.status, 401)
  const machine = await call(app.base, POLL, { method: 'POST', auth: basic('x', EXPLORER_PASSWORD), body: {} })
  assert.equal(machine.status, 401)
})

test('rule 1: a reused n, a replay after an app restart, and 2 copies at once', async (t) => {
  const app = await start(t)
  const first = await app.poll()
  assert.equal(first.status, 200)
  const body = JSON.stringify({ collector: null, job: null })
  const again = await app.signed(POLL, body, { n: first.n })
  assert.equal(again.status, 401)

  const restarted = await start(t, { clock: { now: app.clock.now + 30_000 } })
  assert.ok(process.uptime() < 30, 'the test process is older than 30 s')
  const replay = await restarted.signed(POLL, body, { t: app.clock.now })
  assert.equal(replay.status, 401)
  assert.equal(replay.json.error, 'The request was signed before the app started.')

  const n = nonce()
  const sig = sign('POST', POLL, app.clock.now, n, body)
  const header = `t=${app.clock.now}, n=${n}, sig=${sig}`
  const twin = await start(t)
  const results = await Promise.all([0, 1].map(() => twin.signed(POLL, body, { header })))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401])
})

test('rule 1: a backward step of the wall clock does not trigger the start rule', async (t) => {
  const app = await start(t)
  assert.equal((await app.poll()).status, 200)
  app.clock.now -= 3_600_000
  assert.equal((await app.poll()).status, 200)
})

test('rule 1: requests with a bad signature do not fill the memory of n values', async (t) => {
  const app = await start(t)
  const body = JSON.stringify({ collector: null, job: null })
  const ns = Array.from({ length: 20 }, nonce)
  for (const n of ns) assert.equal((await app.signed(POLL, body, { n, sig: '0'.repeat(64) })).status, 401)
  for (const n of ns) assert.equal((await app.signed(POLL, body, { n })).status, 200)
})

test('rule 1: n is forgotten after 120 s', async (t) => {
  const app = await start(t)
  const body = JSON.stringify({ collector: null, job: null })
  const n = nonce()
  assert.equal((await app.signed(POLL, body, { n })).status, 200)
  app.clock.now += 119_000
  assert.equal((await app.signed(POLL, body, { n })).status, 401)
})

test('rule 1: a signed header does not open the other routes', async (t) => {
  const app = await start(t)
  for (const [pathname, method] of [
    ['/api/sql', 'POST'],
    ['/api/query', 'POST'],
    ['/api/queries', 'GET'],
    ['/api/update', 'GET'],
    ['/api/update', 'POST'],
  ]) {
    const res = await app.signed(pathname, { sql: 'select 1' }, { method })
    assert.equal(res.status, 401, `${method} ${pathname}`)
  }
})

test('rule 1: the body limit is 256 KiB and a valid route answers 404 or 405 with a signed answer', async (t) => {
  const app = await start(t)
  const big = await app.signed(POLL, 'x'.repeat(256 * 1024 + 1))
  assert.equal(big.status, 413)
  const unknown = await app.signed('/api/updater/other')
  assert.equal(unknown.status, 404)
  assert.ok(unknown.answerSigned())
  const wrongMethod = await app.signed(POLL, '', { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  assert.equal((await app.poll('not json')).status, 400)
  assert.equal((await app.poll('[]')).status, 400)
})

test('rule 2: /api/update access', async (t) => {
  const app = await start(t)
  await app.ready()
  const machine = basic('x', EXPLORER_PASSWORD)
  assert.equal((await call(app.base, '/api/update', { auth: machine })).status, 401)
  assert.equal(
    (await call(app.base, '/api/update', { method: 'POST', auth: machine, body: { action: 'check' } })).status,
    401,
  )
  const refused = await app.post('check', { ...OTHER, ...BROWSER })
  assert.equal(refused.status, 403)
  assert.equal(refused.json.error, 'Only an owner account can update this install.')
  for (const headers of [
    { ...OWNER, Origin: 'https://evil.test', 'Sec-Fetch-Site': 'same-origin' },
    { ...OWNER, 'Sec-Fetch-Site': 'same-origin' },
    { ...OWNER, Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' },
    { ...OWNER },
  ]) {
    assert.equal((await app.post('check', headers)).status, 403, JSON.stringify(headers))
  }
  const changed = await app.post('check', { ...OWNER, ...BROWSER, 'X-Expected-Account': 'user-b' })
  assert.equal(changed.status, 409)
  assert.equal(changed.json.error, 'Your account changed. Reload the page.')
  const missing = await app.post('check', { ...OWNER, ...BROWSER })
  assert.equal(missing.status, 409)
  const fine = await app.post('check', { ...OWNER, ...BROWSER, 'X-Expected-Account': 'owner-a' })
  assert.equal(fine.status, 200)
  assert.equal(fine.json.request.kind, 'check')
  assert.equal(fine.json.request.state, 'pending')
  assert.match(fine.json.request.id, /^[0-9a-f-]{36}$/)
  assert.equal((await call(app.base, '/api/update', { method: 'PUT', auth: false, headers: OWNER })).status, 405)
  assert.equal((await app.post('reboot')).status, 400)
})

test('rule 3: refusals and the allowed update', async (t) => {
  const app = await start(t)
  // No poll since the app started.
  const none = await app.post('check')
  assert.equal(none.status, 503)
  assert.equal(none.json.error, 'The updater did not answer since the app restarted. Try again in 1 minute.')
  // A poll that is too old.
  await app.poll()
  app.clock.now += 91_000
  const off = await app.post('check')
  assert.equal(off.status, 503)
  assert.equal(off.json.error, 'The updater on this computer is not running. Run ./intellagents up once.')

  await app.ready()
  // No update to install: no report state `available`.
  await app.send(report({ state: 'current', behind: 0 }))
  const nothing = await app.post('update')
  assert.equal(nothing.status, 409)
  assert.equal(nothing.json.error, 'There is no update to install.')
  // A check runs now.
  const check = await app.post('check')
  assert.equal(check.status, 200)
  for (const action of ['check', 'update']) {
    const busy = await app.post(action)
    assert.equal(busy.status, 409)
    assert.equal(busy.json.error, 'An update or a check runs now.')
  }
  // The report with the check id ends the request.
  await app.send(report({ state: 'current', behind: 0, checkId: check.json.request.id }))
  // A running job.
  await app.poll({ collector: null, job: job() })
  assert.equal((await app.post('check')).json.error, 'An update or a check runs now.')
  // A failed job and a current report: an update is allowed.
  await app.poll({ collector: null, job: job({ state: 'failed', finishedAt: 9, error: 'boom', code: 1 }) })
  const retry = await app.post('update')
  assert.equal(retry.status, 200)
  assert.equal(retry.json.request.kind, 'update')
})

test('rule 3: a blocked report refuses an update, also after a failed job', async (t) => {
  const app = await start(t)
  await app.ready({ state: 'blocked', reasonCode: 'ahead', ahead: 1 })
  const text = 'Local commits or edits block the update. Follow the steps in the update details.'
  assert.equal((await app.post('update')).json.error, text)
  await app.poll({ collector: null, job: job({ state: 'failed', finishedAt: 9 }) })
  const blocked = await app.post('update')
  assert.equal(blocked.status, 409)
  assert.equal(blocked.json.error, text)
  assert.equal((await app.post('check')).status, 200)
})

test('rule 3: a failed job allows an update when the app holds no report', async (t) => {
  const app = await start(t)
  await app.poll({ collector: null, job: job({ state: 'failed', finishedAt: 9 }) })
  assert.equal((await app.post('update')).status, 200)
})

test('rule 4: delivery, and no request for a poll with a running job', async (t) => {
  const app = await start(t)
  await app.ready()
  const asked = (await app.post('check')).json.request
  await app.poll({ collector: null, job: job({ id: 'other' }) })
  assert.equal((await app.get()).json.request.state, 'pending')
  const withJob = await app.poll({ collector: null, job: job({ id: 'other' }) })
  assert.equal(withJob.json.request, null)
  const first = await app.poll()
  assert.deepEqual(first.json.request, { id: asked.id, kind: 'check' })
  assert.equal((await app.get()).json.request.state, 'delivered')
  assert.deepEqual((await app.poll()).json.request, { id: asked.id, kind: 'check' })
})

test('rule 4: a job drops an update request, a report drops a check request', async (t) => {
  const app = await start(t)
  await app.ready()
  const update = (await app.post('update')).json.request
  await app.poll({ collector: null, job: job({ id: update.id }) })
  assert.equal((await app.get()).json.request, null)
  await app.poll({ collector: null, job: job({ id: update.id, state: 'done', finishedAt: 9 }) })

  const second = (await app.post('update')).json.request
  await app.poll({ collector: null, job: job({ id: 'someone-else' }) })
  assert.equal((await app.get()).json.request, null, `request ${second.id} stays after any running job`)
  await app.poll({ collector: null, job: job({ id: 'someone-else', state: 'done', finishedAt: 9 }) })

  const check = (await app.post('check')).json.request
  await app.send(report({ checkId: 'not-this-one' }))
  assert.equal((await app.get()).json.request.id, check.id)
  await app.send(report({ checkId: check.id }))
  assert.equal((await app.get()).json.request, null)
  // A running job does not drop a check request.
  const another = (await app.post('check')).json.request
  await app.poll({ collector: null, job: job({ id: 'x', state: 'done', finishedAt: 9 }) })
  assert.equal((await app.get()).json.request.id, another.id)
})

test('rule 4: a request expires at 90 s, and the server drops an expired request', async (t) => {
  const app = await start(t)
  await app.ready()
  const update = (await app.post('update')).json.request
  app.clock.now += 89_000
  assert.equal((await app.get()).json.request.state, 'pending')
  app.clock.now += 2_000
  assert.equal((await app.get()).json.request.state, 'expired')
  // An expired request is not delivered.
  assert.equal((await app.poll()).json.request, null)
  // A poll with a new job drops it.
  await app.poll({ collector: null, job: job({ id: 'next', state: 'done', finishedAt: 9 }) })
  assert.equal((await app.get()).json.request, null)

  // A report drops an expired request.
  const check = (await app.post('check')).json.request
  app.clock.now += 91_000
  await app.poll()
  assert.equal((await app.get()).json.request.state, 'expired')
  await app.send(report({ checkId: null }))
  assert.equal((await app.get()).json.request, null)
  assert.notEqual(check.id, update.id)

  // A new POST replaces an expired request.
  const old = (await app.post('check')).json.request
  app.clock.now += 91_000
  await app.poll()
  const fresh = await app.post('check')
  assert.equal(fresh.status, 200)
  assert.notEqual(fresh.json.request.id, old.id)
})

test('rule 5: needReport is true until a report arrives, and an app restart forgets it', async (t) => {
  const app = await start(t)
  assert.equal((await app.poll()).json.needReport, true)
  assert.equal((await app.send()).status, 200)
  assert.equal((await app.send()).json.ok, true)
  assert.equal((await app.poll()).json.needReport, false)
  const restarted = await start(t)
  assert.equal((await restarted.poll()).json.needReport, true)
})

test('rule 6: online at 89 s and 91 s', async (t) => {
  const app = await start(t)
  await app.poll()
  app.clock.now += 89_000
  assert.equal((await app.get()).json.updater.online, true)
  app.clock.now += 2_000
  assert.equal((await app.get()).json.updater.online, false)
  assert.equal((await app.get()).json.canUpdate, true)
})

test('rule 7: 413 for a large body, 400 with the field name for each report limit', async (t) => {
  const app = await start(t)
  const huge = JSON.stringify({ collector: null, job: null, pad: 'x'.repeat(256 * 1024) })
  assert.equal((await app.poll(huge)).status, 413)
  const item = { title: 't', text: 'x' }
  const highlight = (over = {}) => ({ title: 't', number: null, parts: [], date: 'd', items: [], ...over })
  const cases = {
    highlights: { highlights: Array.from({ length: 31 }, () => highlight()) },
    'highlights[0].items': { highlights: [highlight({ items: Array.from({ length: 9 }, () => item) })] },
    conflicts: { conflicts: Array.from({ length: 21 }, (_, i) => `f${i}`) },
    'highlights[0].title': { highlights: [highlight({ title: 'x'.repeat(201) })] },
    'highlights[0].items[0].title': { highlights: [highlight({ items: [{ title: 'x'.repeat(201), text: '' }] })] },
    'highlights[0].items[0].text': { highlights: [highlight({ items: [{ title: 't', text: 'x'.repeat(301) }] })] },
    fetchError: { fetchError: 'x'.repeat(301) },
    'conflicts[0]': { conflicts: ['x'.repeat(301)] },
    'conflicts[1]': { conflicts: ['ok', 'a\nb'] },
    'conflicts[0] (DEL)': { conflicts: ['a\u007fb'] },
    reasonCode: { reasonCode: 'Not-Valid' },
    'reasonCode (long)': { reasonCode: 'a'.repeat(41) },
    'reasonCode (type)': { reasonCode: 5 },
    checkedAt: { checkedAt: '1000' },
    state: { state: null },
    behind: { behind: 'two' },
    conflicts_type: { conflicts: 'no' },
    highlights_type: { highlights: {} },
    'impact.app': { impact: { ...report().impact, app: 'yes' } },
    'impact.views': { impact: { ...report().impact, views: [1] } },
    impact: { impact: null },
    current: { current: { sha: 1, date: 'd' } },
  }
  for (const [name, over] of Object.entries(cases)) {
    const res = await app.send(report(over))
    assert.equal(res.status, 400, name)
    assert.ok(res.answerSigned(), name)
    assert.ok(res.json.error.includes(name.split(' ')[0].replace(/_type$/, '')), `${name}: ${res.json.error}`)
  }
  // The limits themselves pass. Characters are code points.
  const edge = report({
    highlights: Array.from({ length: 30 }, () =>
      highlight({
        title: '😀'.repeat(200),
        items: Array.from({ length: 8 }, () => ({ title: 't', text: 'x'.repeat(300) })),
      }),
    ),
    conflicts: Array.from({ length: 20 }, () => 'dir/file é.txt'),
    fetchError: '😀'.repeat(300),
    reasonCode: 'a'.repeat(40),
  })
  assert.equal((await app.send(edge)).status, 200)
  assert.equal((await app.send(report({ reasonCode: 'conflicts' }))).status, 200)
})

test('rule 7: a poll is cut, never refused for length, and a wrong JSON type gets 400', async (t) => {
  const app = await start(t)
  const long = '😀'.repeat(600)
  const poll = await app.poll({
    collector: { version: '0.6.0' },
    job: job({
      steps: { build: { state: 'failed', message: long, done: 1 } },
      error: long,
      logTail: Array.from({ length: 300 }, (_, i) => (i === 299 ? long : `line ${i}`)),
    }),
  })
  assert.equal(poll.status, 200)
  const status = (await app.get()).json
  assert.equal([...status.job.error].length, 500)
  assert.equal([...status.job.steps.build.message].length, 500)
  assert.equal(status.job.steps.build.done, 1)
  assert.equal(status.job.logTail.length, 200)
  assert.equal(status.job.logTail[0], 'line 100')
  assert.equal([...status.job.logTail[199]].length, 500)
  assert.deepEqual(status.updater.collector, { version: '0.6.0' })
  for (const body of [
    { job: 'x' },
    { collector: [] },
    { job: { id: 1, state: 'running', startedAt: 1 } },
    { job: job({ logTail: 'x' }) },
    { collector: { version: 1 } },
  ]) {
    const res = await app.poll(body)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.ok(res.answerSigned())
  }
  // A refused poll changes nothing.
  assert.equal((await app.get()).json.job.id, 'job-1')
})

test('rule 8: compareUrl is stored only for GitHub', async (t) => {
  const app = await start(t)
  await app.poll()
  for (const [given, stored] of [
    ['https://github.com/a/b/compare/x...y', 'https://github.com/a/b/compare/x...y'],
    ['https://gitlab.com/a/b', null],
    ['http://github.com/a/b', null],
    ['https://github.com.evil.test/a', null],
    [null, null],
  ]) {
    assert.equal((await app.send(report({ compareUrl: given }))).status, 200)
    assert.equal((await app.get()).json.report.compareUrl, stored, String(given))
  }
})

test('rule 9: plain 200 answers write no log line', async (t) => {
  const app = await start(t)
  assert.equal(await app.logged(), 0)
  // The first poll with no job: no change.
  await app.poll()
  assert.equal(await app.logged(), 0)
  await app.get()
  assert.equal(await app.logged(), 0)
  // A 401 poll.
  await app.poll(undefined, { header: null })
  assert.equal(await app.logged(), 1)
  // A new job state.
  await app.poll({ collector: null, job: job() })
  assert.equal(await app.logged(), 2)
  await app.poll({ collector: null, job: job() })
  assert.equal(await app.logged(), 2)
  await app.poll({ collector: null, job: job({ state: 'done', finishedAt: 9 }) })
  assert.equal(await app.logged(), 3)
  // A poll that delivers a request.
  await app.send()
  const writes = await app.logged()
  await app.post('check')
  assert.equal(await app.logged(), writes + 1, 'the POST of the owner logs as today')
  await app.poll({ collector: null, job: job({ state: 'done', finishedAt: 9 }) })
  assert.equal(await app.logged(), writes + 2)
  assert.match(app.logs.at(-1), /^POST \/api\/updater\/poll 200 /)
  // A refused poll with a field error is not quiet.
  const before = await app.logged()
  await app.poll({ job: 'x' })
  assert.equal(await app.logged(), before + 1)
})

test('unknown keys in a poll and a report are ignored', async (t) => {
  const app = await start(t)
  const poll = await app.poll({
    collector: { version: null, extra: 1 },
    job: { ...job(), extra: 1, steps: { fetch: { state: 'done', extra: 2 } } },
    extra: 3,
  })
  assert.equal(poll.status, 200)
  const filed = await app.send({
    ...report(),
    extra: 4,
    highlights: [{ ...report().highlights[0], extra: 5 }],
    impact: { ...report().impact, extra: 6 },
  })
  assert.equal(filed.status, 200)
  const status = (await app.get()).json
  assert.deepEqual(status.report, report())
  assert.deepEqual(status.job.steps, { fetch: { state: 'done' } })
  assert.equal(Object.hasOwn(status.job, 'extra'), false)
  assert.deepEqual(status.updater.collector, { version: null })
})
