/** @packageDocumentation Exercise personal API routes with independent browser cookies and verified identities. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { DEFAULT_CHAT_PREFERENCES, SETTINGS_PATH, savedSettingsSchema } from '../shared/chat-settings'
import { connectorListSchema } from '../shared/connectors'
import { ConnectorStore, digest, randomSecret } from './connector-store'
import { connectorStore } from './connectors'
import { handleAi } from './entry'
import { invokeHandler } from './test-support'

const directory = mkdtempSync(join(tmpdir(), 'ask-accounts-'))
const config = { clickhouseUrl: '', readerPassword: '', agentPassword: '', proxyBaseUrl: '', proxyKeyFile: '' }
beforeAll(() => vi.stubEnv('ASK_CONNECTOR_DIR', directory))
afterAll(() => {
  connectorStore().db.close()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

function request(
  id?: string,
  secret = randomSecret(),
  path = SETTINGS_PATH,
  method = 'GET',
  body?: unknown,
  expected?: string,
) {
  return invokeHandler((req, res) => {
    req.method = method
    Object.assign(req, { explorerAccountId: id })
    req.headers.cookie = '__Host-ask-connector-owner=' + secret
    req.headers.authorization = 'Basic ' + Buffer.from('machine:fixture').toString('base64')
    if (expected) req.headers['x-expected-account'] = expected
    return handleAi(req, res, { pathname: path, method, body, config, log: console })
  }, path)
}

const preferences = {
  defaultModel: { provider: 'openrouter-id', model: 'x-ai/grok-4' },
  settings: {
    reasoningEffort: 'high',
    maxSteps: 2,
    maxOutputTokens: 701,
    toolAccess: 'read-only',
    approvalMode: 'all-writes',
    codeMode: true,
    connectors: ['linear'],
  },
}

it('reads every saved setting in another browser and rejects stale, invalid, or misdirected writes', async () => {
  const write = await request('ada', undefined, SETTINGS_PATH, 'PUT', { preferences, revision: null })
  expect(write.status).toBe(200)
  const saved = savedSettingsSchema.parse(JSON.parse(write.text))
  expect(saved.preferences).toEqual(preferences)
  const secondBrowser = randomSecret()
  const read = () => request('ada', secondBrowser)
  expect(JSON.parse((await read()).text)).toEqual(saved)
  expect(JSON.parse((await request('bea', secondBrowser)).text)).toEqual({
    revision: null,
    preferences: DEFAULT_CHAT_PREFERENCES,
  })
  for (const revision of [null, 'stale']) {
    expect(
      (await request('ada', undefined, SETTINGS_PATH, 'PUT', { preferences: DEFAULT_CHAT_PREFERENCES, revision }))
        .status,
    ).toBe(409)
  }
  expect((await request('bea', undefined, SETTINGS_PATH, 'PUT', { preferences, revision: null }, 'ada')).status).toBe(
    409,
  )
  expect(
    (
      await request('ada', undefined, SETTINGS_PATH, 'PUT', {
        revision: saved.revision,
        preferences: { ...preferences, settings: { maxOutputTokens: 0 } },
      })
    ).status,
  ).toBe(400)
  expect(JSON.parse((await read()).text)).toEqual(saved)
  const reopened = new ConnectorStore(directory)
  try {
    expect(reopened.settings('account:ada')).toEqual(saved)
  } finally {
    reopened.db.close()
  }
})

it('reads a model name of the time before providers as a model of the installer provider', async () => {
  const owner = 'account:kai'
  const stored = JSON.stringify({ ...preferences, defaultModel: 'stored-model' })
  connectorStore().db.prepare('INSERT INTO settings VALUES (?,?,?)').run(owner, 'old-revision', stored)
  const read = savedSettingsSchema.parse(JSON.parse((await request('kai')).text))
  expect(read).toEqual({
    revision: 'old-revision',
    preferences: { ...preferences, defaultModel: { provider: 'installer', model: 'stored-model' } },
  })
  const write = await request('kai', undefined, SETTINGS_PATH, 'PUT', {
    revision: 'old-revision',
    preferences: { ...preferences, defaultModel: 'sent-model' },
  })
  expect(savedSettingsSchema.parse(JSON.parse(write.text)).preferences.defaultModel).toEqual({
    provider: 'installer',
    model: 'sent-model',
  })
  const row = connectorStore().db.prepare('SELECT data FROM settings WHERE owner=?').get(owner)
  expect(JSON.parse(String(row?.data)).defaultModel).toEqual({ provider: 'installer', model: 'sent-model' })
})

it('denies personal routes to a machine even with the legacy cookie and an expected account header', async () => {
  for (const [path, method] of [
    [SETTINGS_PATH, 'GET'],
    [SETTINGS_PATH, 'PUT'],
    ['/api/ai/connectors', 'GET'],
    ['/api/ai/connectors/linear', 'DELETE'],
    ['/api/ai/connectors/linear/connect', 'POST'],
    ['/api/ai/connectors/linear/callback', 'GET'],
    ['/api/ai/connectors/linear/import', 'POST'],
    ['/api/ai/linear/issues/SHOP-1', 'GET'],
  ] as const) {
    for (const expected of [undefined, 'ada']) {
      expect((await request(undefined, undefined, path, method, { consent: true }, expected)).status).toBe(401)
    }
  }
})

function seed(owner: string, token: string) {
  const db = connectorStore()
  const binding = randomSecret()
  const state = db.begin(owner, 'linear', binding)
  const payload = { tokens: { access_token: token, token_type: 'Bearer' } }
  db.ready(owner, 'linear', state, payload, binding)
  db.take(owner, 'linear', state, binding)
  db.finish(owner, 'linear', state, payload, binding)
}

it('moves only the consented grant and removes its selection on disconnect', async () => {
  const db = connectorStore()
  const secret = randomSecret()
  seed(digest(secret), 'legacy-token')
  const migrate = (id?: string, cookie = secret, consent = true) =>
    request(id, cookie, '/api/ai/connectors/linear/import', 'POST', { consent })
  const list = async (id: string, cookie?: string) =>
    connectorListSchema
      .parse(JSON.parse((await request(id, cookie, '/api/ai/connectors')).text))
      .find((row) => row.id === 'linear')
  expect(await list('grace', secret)).toMatchObject({ status: 'disconnected', canImport: true })
  expect((await migrate(undefined)).status).toBe(401)
  expect((await migrate('grace', secret, false)).status).toBe(400)
  expect((await migrate('grace', 'invalid-cookie')).status).toBe(409)
  expect((await migrate('grace', randomSecret())).status).toBe(409)
  seed('account:bea', 'keep-token')
  expect((await migrate('bea')).status).toBe(409)
  expect(db.credential('account:bea', 'linear', db.revision('account:bea', 'linear')!).tokens?.access_token).toBe(
    'keep-token',
  )
  expect((await migrate('grace')).status).toBe(200)
  expect(await list('grace')).toMatchObject({ status: 'connected', canImport: false })
  expect(await list('lin', secret)).toMatchObject({ status: 'disconnected', canImport: false })
  expect((await migrate('lin')).status).toBe(409)
  expect(db.credential('account:grace', 'linear', db.revision('account:grace', 'linear')!).tokens?.access_token).toBe(
    'legacy-token',
  )
  await request('grace', undefined, SETTINGS_PATH, 'PUT', { revision: null, preferences })
  expect((await request('grace', undefined, '/api/ai/connectors/linear', 'DELETE')).status).toBe(200)
  expect(db.settings('account:grace').preferences.settings).toEqual({ ...preferences.settings, connectors: [] })
  expect(await list('grace')).toMatchObject({ status: 'disconnected' })
  expect(await list('bea')).toMatchObject({ status: 'connected' })
})

it('keeps the grant and the selected service when the database rejects a disconnect', async () => {
  const db = connectorStore()
  seed('account:rollback', 'saved-token')
  const revision = db.revision('account:rollback', 'linear')
  const written = await request('rollback', undefined, SETTINGS_PATH, 'PUT', { revision: null, preferences })
  db.db.exec(
    "CREATE TEMP TRIGGER reject_update BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END",
  )
  try {
    await expect(request('rollback', undefined, '/api/ai/connectors/linear', 'DELETE')).rejects.toThrow(
      'fixture storage failure',
    )
    expect(db.revision('account:rollback', 'linear')).toBe(revision)
    expect(db.settings('account:rollback')).toEqual(JSON.parse(written.text))
  } finally {
    db.db.exec('DROP TRIGGER reject_update')
  }
})
