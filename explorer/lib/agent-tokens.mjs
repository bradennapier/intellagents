/** Account tokens grant access to saved telemetry queries. Only browser sessions manage them. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const LIFETIME_MS = 30 * 24 * 60 * 60 * 1000
const digest = (token) => createHash('sha256').update(token).digest()
export const TOKENS_PATH = '/api/account/agent-tokens'

export class AgentTokenStore {
  #db
  #now

  constructor(directory, now = Date.now) {
    mkdirSync(directory, { mode: 0o700, recursive: true })
    const file = join(directory, 'agent-tokens.sqlite')
    closeSync(openSync(file, 'a', 0o600))
    chmodSync(file, 0o600)
    this.#now = now
    this.#db = new DatabaseSync(file)
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS agent_tokens (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL,
        hash BLOB UNIQUE NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS agent_tokens_owner ON agent_tokens(owner, createdAt);
    `)
  }

  create(owner, name) {
    const token = 'idb_at_' + randomBytes(32).toString('base64url')
    const createdAt = this.#now()
    const item = { id: randomUUID(), name, createdAt, expiresAt: createdAt + LIFETIME_MS }
    this.#db
      .prepare('INSERT INTO agent_tokens (id, owner, name, hash, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)')
      .run(item.id, owner, name, digest(token), createdAt, item.expiresAt)
    return { item, token }
  }

  list(owner) {
    return this.#db
      .prepare('SELECT id, name, createdAt, expiresAt FROM agent_tokens WHERE owner = ? ORDER BY createdAt DESC, id')
      .all(owner)
  }

  revoke(owner, id) {
    return this.#db.prepare('DELETE FROM agent_tokens WHERE owner = ? AND id = ?').run(owner, id).changes > 0
  }

  ownerForBearer(header) {
    const match = /^Bearer +(idb_at_[A-Za-z0-9_-]{43})$/i.exec(header)
    if (!match) return undefined
    return this.#db
      .prepare('SELECT owner FROM agent_tokens WHERE hash = ? AND expiresAt > ?')
      .get(digest(match[1]), this.#now())?.owner
  }

  close() {
    this.#db.close()
  }
}

export async function manageAgentTokens({ req, res, pathname, store, readJson, send }) {
  const owner = req.explorerAccountId
  if (!owner || req.headers.authorization !== undefined)
    return send(res, 401, { error: 'Sign in to manage your agent tokens.' })
  const { origin, 'sec-fetch-site': site } = req.headers
  const expectedOrigin = req.explorerAccountOrigin
  // Browsers can omit Origin on a same-origin GET. Changes always need the exact registered origin.
  if (
    !expectedOrigin ||
    (site !== undefined && site !== 'same-origin') ||
    (origin !== undefined ? origin !== expectedOrigin : req.method !== 'GET' || site !== 'same-origin')
  ) {
    return send(res, 403, { error: 'Manage tokens on the site where you signed in.' })
  }
  const expectedOwner = req.headers['x-expected-account']
  if (expectedOwner !== undefined && expectedOwner !== owner)
    return send(res, 409, { error: 'Your account changed. Reload Settings.' })
  if (!store) return send(res, 503, { error: 'Agent token storage is unavailable.' })
  if (pathname === TOKENS_PATH) {
    if (req.method === 'GET') return send(res, 200, { items: store.list(owner) })
    if (req.method === 'POST') {
      const body = await readJson(req)
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (Object.keys(body).length !== 1 || !name || name.length > 80) {
        return send(res, 400, { error: 'Send only a token name. Use 1 to 80 characters.' })
      }
      return send(res, 201, store.create(owner, name))
    }
    return send(res, 405, { error: 'Use GET to list tokens or POST to create one.' }, { Allow: 'GET, POST' })
  }
  if (req.method === 'DELETE' && store.revoke(owner, pathname.slice(TOKENS_PATH.length + 1)))
    return send(res, 200, { revoked: true })
  return send(res, 404, { error: 'Token not found.' })
}
