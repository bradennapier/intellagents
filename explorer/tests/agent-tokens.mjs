import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentTokenStore, TOKENS_PATH } from '../lib/agent-tokens.mjs'
import { alice, bob, machine, tokenFixture } from './agent-token-fixture.mjs'
import { basic, READER_PASSWORD } from './helpers.mjs'

test('a browser tool bound to one account stops after sign-out or an account switch', async (t) => {
  const { request, db } = await tokenFixture(t)
  const bound = { 'x-expected-account': 'owner-a' }
  const query = { name: 'overview_totals', params: { group: 'host' } }
  assert.equal((await request('/api/queries', { ...alice, ...bound })).status, 200)
  assert.deepEqual((await request('/api/query', { ...alice, ...bound }, 'POST', query)).json.rows, [{ x: 1 }])
  assert.equal((await request('/api/queries', { ...bob, ...bound })).status, 409)
  assert.equal((await request('/api/query', { ...bob, ...bound }, 'POST', query)).status, 409)
  assert.equal((await request('/api/query', bound, 'POST', query)).status, 401)
  assert.equal(db.requests.length, 1)
})

test('only the signed-in owner can list, create and revoke tokens from their own origin', async (t) => {
  const { request, create } = await tokenFixture(t)
  const result = await create()
  assert.equal(result.status, 201)
  assert.equal(result.headers.get('Cache-Control'), 'no-store')
  const { token, item } = result.json
  assert.match(token, /^idb_at_[A-Za-z0-9_-]{43}$/)
  assert.equal(item.expiresAt - item.createdAt, 30 * 86400000)
  assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'expiresAt', 'id', 'name'])
  const path = TOKENS_PATH + '/' + item.id
  const browser = { cookie: alice.cookie, 'sec-fetch-site': 'same-origin' }
  assert.deepEqual((await request(TOKENS_PATH, browser)).json.items, [item])
  assert.deepEqual((await request(TOKENS_PATH, bob)).json.items, [])
  assert.equal((await request(path, bob, 'DELETE')).status, 404)
  for (const credentials of [
    {},
    { authorization: machine },
    { ...alice, authorization: machine },
    { 'x-explorer-account-id': 'owner-a' },
  ]) {
    for (const [url, method] of [
      [TOKENS_PATH, 'GET'],
      [TOKENS_PATH, 'POST'],
      [path, 'DELETE'],
    ]) {
      assert.equal((await request(url, credentials, method)).status, 401)
    }
  }
  for (const headers of [
    { cookie: alice.cookie },
    { ...alice, origin: 'https://other.example.test' },
    { ...alice, 'sec-fetch-site': 'same-site' },
  ]) {
    for (const [url, method] of [
      [TOKENS_PATH, 'GET'],
      [TOKENS_PATH, 'POST'],
      [path, 'DELETE'],
    ]) {
      assert.equal((await request(url, headers, method)).status, 403)
    }
  }
  assert.equal((await create(browser)).status, 403)
  assert.equal((await request(path, browser, 'DELETE')).status, 403)
  assert.equal((await create({ ...alice, 'x-expected-account': 'owner-b' })).status, 409)
  for (const body of [
    { name: ' ' },
    { name: 'a'.repeat(81) },
    { name: 'test', owner: 'owner-b' },
    { name: 'test', scope: 'write' },
  ]) {
    assert.equal((await request(TOKENS_PATH, alice, 'POST', body)).status, 400)
  }
  assert.equal((await request(path, alice, 'DELETE')).status, 200)
  assert.deepEqual((await request(TOKENS_PATH, alice)).json.items, [])
})

test('the volume stores a digest and enforces revocation and expiry across open connections', async (t) => {
  const { directory, create, setTime, request } = await tokenFixture(t)
  const first = (await create()).json
  const second = (await create()).json
  assert.notEqual(first.token, second.token)
  const file = join(directory, 'agent-tokens.sqlite')
  const inspect = new DatabaseSync(file, { readOnly: true })
  try {
    const { hash } = inspect.prepare('SELECT hash FROM agent_tokens WHERE id = ?').get(first.item.id)
    assert.deepEqual(Buffer.from(hash), createHash('sha256').update(first.token).digest())
    assert.equal((await readFile(file)).includes(first.token), false)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  } finally {
    inspect.close()
  }
  const other = new AgentTokenStore(directory)
  try {
    assert.equal(other.ownerForBearer('Bearer ' + first.token), 'owner-a')
    assert.equal(other.revoke('owner-a', first.item.id), true)
  } finally {
    other.close()
  }
  assert.equal((await request('/api/queries', { ...alice, authorization: 'Bearer ' + first.token })).status, 401)
  const headers = { ...bob, authorization: 'Bearer ' + second.token }
  setTime(second.item.expiresAt - 1)
  assert.equal((await request('/api/queries', headers)).status, 200)
  setTime(second.item.expiresAt)
  assert.equal((await request('/api/queries', headers)).status, 401)
})

test('bearers read saved queries and lose access when their owner leaves the allowlist', async (t) => {
  const { create, request, db, permitted } = await tokenFixture(t)
  const { token, item } = (await create()).json
  const headers = { authorization: 'bearer ' + token }
  const catalog = await request('/api/queries', headers)
  assert.equal(catalog.status, 200)
  assert.ok(catalog.json.queries.some((q) => q.name === 'overview_totals'))
  const result = await request('/api/query', headers, 'POST', { name: 'overview_totals', params: { group: 'host' } })
  assert.equal(result.status, 200)
  assert.deepEqual(result.json.rows, [{ x: 1 }])
  assert.equal(db.requests[0].headers.authorization, basic('reader', READER_PASSWORD))
  assert.equal(db.requests[0].params.get('param_group'), 'host')
  assert.match(db.requests[0].body, /FROM idb\.parts/)
  for (const [method, path] of [
    ['POST', '/api/queries'],
    ['GET', '/api/query'],
    ['POST', '/api/sql'],
    ['GET', '/api/account'],
    ['GET', TOKENS_PATH],
    ['POST', TOKENS_PATH],
    ['DELETE', TOKENS_PATH + '/' + item.id],
    ['GET', '/api/ai/connectors'],
    ['POST', '/api/ai/connectors/linear/import'],
    ['GET', '/api/ai/settings'],
    ['PUT', '/api/ai/settings'],
    ['POST', '/api/chat'],
    ['DELETE', '/api/ai/threads/one'],
    ['GET', '/settings'],
    ['GET', '/auth/login'],
    ['POST', '/auth/logout'],
    ['POST', '/auth/passkey/register'],
    ['GET', '/api/ai/mcp'],
  ]) {
    assert.equal((await request(path, { ...alice, ...headers }, method)).status, 403, method + ' ' + path)
  }
  for (const authorization of [
    'Bearer',
    'Bearer malformed',
    'Bearer' + token,
    'Bearer ' + token + 'x',
    machine + ', Bearer invalid',
    'Bearer invalid, ' + machine,
  ]) {
    assert.equal((await request('/api/queries', { ...alice, authorization })).status, 401)
    assert.equal((await request('/auth/logout', { ...alice, authorization }, 'POST')).status, 401)
  }
  assert.equal((await request('/api/queries', { ...headers, origin: 'https://other.example.test' })).status, 403)
  permitted.delete('owner-a')
  assert.equal((await request('/api/queries', { ...bob, ...headers })).status, 401)
  assert.equal((await request('/api/ai/mcp', { ...bob, ...headers }, 'POST', {})).status, 401)
  assert.equal((await request('/api/query', { ...bob, ...headers }, 'POST', { name: 'overview_totals' })).status, 401)
  assert.equal(db.requests.length, 1)
  assert.equal((await request('/api/queries', { authorization: machine })).status, 200)
})
