import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentTokenStore, TOKENS_PATH } from '../lib/agent-tokens.mjs'
import { createApp } from '../lib/app.mjs'
import { basic, call, EXPLORER_PASSWORD, READER_PASSWORD, startStubClickHouse } from './helpers.mjs'

export const origin = 'https://explorer.example.test'
export const alice = { cookie: 'session=a', origin }
export const bob = { cookie: 'session=b', origin }
export const machine = basic('fixture', EXPLORER_PASSWORD)

export async function tokenFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'idb-agent-tokens-'))
  let now = Date.now()
  const permitted = new Set(['owner-a', 'owner-b'])
  const store = new AgentTokenStore(directory, () => now)
  const db = await startStubClickHouse()
  const server = createApp({
    agentTokens: store,
    explorerPassword: EXPLORER_PASSWORD,
    queriesDir: fileURLToPath(new URL('../../queries/', import.meta.url)),
    aiModule: fileURLToPath(new URL('../../app/dist-server/ai.mjs', import.meta.url)),
    clickhouseUrl: db.url,
    readerPassword: READER_PASSWORD,
    identity: {
      account(req) {
        const id = new Map([
          [alice.cookie, 'owner-a'],
          [bob.cookie, 'owner-b'],
        ]).get(req.headers.cookie)
        if (permitted.has(id)) return { id, username: 'Same display name' }
      },
      requestOrigin: () => origin,
      permitsAccount: (id) => permitted.has(id),
      handle() {
        throw new Error('A bearer must never enter an interactive sign-in route.')
      },
    },
    log: { log() {}, error: console.error },
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await db.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const request = (path, headers = {}, method = 'GET', body) => call(base, path, { auth: false, headers, method, body })
  const create = (headers = alice, name = 'Usage report') => request(TOKENS_PATH, headers, 'POST', { name })
  return {
    base,
    create,
    request,
    directory,
    db,
    permitted,
    setTime(ms) {
      now = ms
    },
  }
}
