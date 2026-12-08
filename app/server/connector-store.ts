/** @packageDocumentation Store OAuth grants and one-use sign-in attempts outside the shared conversation database. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/client'
import type { ConnectorId } from '../shared/connectors'
import {
  DEFAULT_CHAT_PREFERENCES,
  preferencesSchema,
  type ChatPreferences,
  type SavedSettings,
} from '../shared/chat-settings'
import { RequestError } from './errors'

type ClientInfo = NonNullable<Awaited<ReturnType<OAuthClientProvider['clientInformation']>>>
type Tokens = NonNullable<Awaited<ReturnType<OAuthClientProvider['tokens']>>>
export interface ConnectorCredential {
  redirectUri?: string
  client?: ClientInfo
  tokens?: Tokens
  expiresAt?: number
  verifier?: string
  discovery?: OAuthDiscoveryState
}
export const randomSecret = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const attemptTag = (state: string, browser: string) => digest(JSON.stringify([state, browser]))
const invalidAttempt = () =>
  new RequestError('This sign-in has expired or belongs to another browser or account. Start a new sign-in.')

/**
 * The AES-256 key of the app-state folder (`encryption.key`). It makes the folder and the key on the first call.
 * - Connector grants and provider keys (`providers.ts`) use this key.
 */
export function encryptionKey(directory: string): Buffer {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const keyPath = join(directory, 'encryption.key')
  try {
    writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  const key = readFileSync(keyPath)
  if (key.length !== 32) throw new Error('The connector encryption key is invalid.')
  return key
}

export class ConnectorStore {
  readonly db: DatabaseSync
  private readonly key: Buffer
  constructor(directory: string) {
    this.key = encryptionKey(directory)
    const databasePath = join(directory, 'grants.sqlite')
    this.db = new DatabaseSync(databasePath)
    chmodSync(databasePath, 0o600)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS grants (owner TEXT, service TEXT, revision TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(owner, service));
      CREATE TABLE IF NOT EXISTS settings (owner TEXT PRIMARY KEY, revision TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (owner TEXT, service TEXT, state TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, data BLOB, PRIMARY KEY(owner, service));
    `)
  }

  private seal(owner: string, service: ConnectorId, version: string, payload: ConnectorCredential): Buffer {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(JSON.stringify([owner, service, version])))
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
  }
  private open(owner: string, service: ConnectorId, version: string, value: unknown): ConnectorCredential {
    if (!(value instanceof Uint8Array)) throw invalidAttempt()
    const decipher = createDecipheriv('aes-256-gcm', this.key, value.subarray(0, 12))
    decipher.setAAD(Buffer.from(JSON.stringify([owner, service, version])))
    decipher.setAuthTag(value.subarray(12, 28))
    // Only this service writes the authenticated payload, including the MCP library's discovery fields.
    return JSON.parse(Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8'))
  }

  begin(owner: string, service: ConnectorId, browser: string): string {
    const state = randomSecret()
    this.db.prepare('DELETE FROM attempts WHERE expires <= ?').run(Date.now())
    this.db
      .prepare('INSERT OR REPLACE INTO attempts(owner,service,state,expires) VALUES(?,?,?,?)')
      .run(owner, service, attemptTag(state, browser), Date.now() + 10 * 60_000)
    return state
  }
  ready(owner: string, service: ConnectorId, state: string, payload: ConnectorCredential, browser: string): void {
    const tag = attemptTag(state, browser)
    if (
      !this.db
        .prepare('UPDATE attempts SET data=? WHERE owner=? AND service=? AND state=? AND used=0')
        .run(this.seal(owner, service, tag, payload), owner, service, tag).changes
    )
      throw invalidAttempt()
  }
  take(owner: string, service: ConnectorId, state: string, browser: string): ConnectorCredential {
    const tag = attemptTag(state, browser)
    const row = this.db
      .prepare(
        'UPDATE attempts SET used=1 WHERE owner=? AND service=? AND state=? AND expires>? AND used=0 AND data IS NOT NULL RETURNING data',
      )
      .get(owner, service, tag, Date.now())
    if (!row) throw invalidAttempt()
    return this.open(owner, service, tag, row.data)
  }
  finish(owner: string, service: ConnectorId, state: string, payload: ConnectorCredential, browser: string): void {
    const revision = randomSecret()
    this.transaction(() => {
      const removed = this.db
        .prepare('DELETE FROM attempts WHERE owner=? AND service=? AND state=? AND used=1 AND expires>?')
        .run(owner, service, attemptTag(state, browser), Date.now())
      if (!removed.changes) throw invalidAttempt()
      this.db
        .prepare('INSERT OR REPLACE INTO grants VALUES(?,?,?,?)')
        .run(owner, service, revision, this.seal(owner, service, revision, payload))
    })
  }
  revision(owner: string, service: ConnectorId): string | undefined {
    const revision = this.db
      .prepare('SELECT revision FROM grants WHERE owner=? AND service=?')
      .get(owner, service)?.revision
    return typeof revision === 'string' ? revision : undefined
  }
  credential(owner: string, service: ConnectorId, revision: string): ConnectorCredential {
    const row = this.db
      .prepare('SELECT data FROM grants WHERE owner=? AND service=? AND revision=?')
      .get(owner, service, revision)
    if (!row) throw new RequestError('The connection has changed. Connect the service again.', 409)
    return this.open(owner, service, revision, row.data)
  }
  refresh(owner: string, service: ConnectorId, revision: string, payload: ConnectorCredential): void {
    const saved = this.db
      .prepare('UPDATE grants SET data=? WHERE owner=? AND service=? AND revision=?')
      .run(this.seal(owner, service, revision, payload), owner, service, revision)
    if (!saved.changes) throw new RequestError('The service was disconnected during sign-in.', 409)
  }
  settings(owner: string): SavedSettings {
    const row = this.db.prepare('SELECT revision, data FROM settings WHERE owner=?').get(owner)
    if (!row) return { revision: null, preferences: DEFAULT_CHAT_PREFERENCES }
    if (typeof row.revision !== 'string' || typeof row.data !== 'string')
      throw new Error('The stored settings are invalid.')
    return { revision: row.revision, preferences: preferencesSchema.parse(JSON.parse(row.data)) }
  }

  saveSettings(owner: string, expected: string | null, preferences: ChatPreferences): SavedSettings {
    const revision = randomSecret()
    const data = JSON.stringify(preferences)
    const result =
      expected === null
        ? this.db.prepare('INSERT INTO settings VALUES (?,?,?) ON CONFLICT DO NOTHING').run(owner, revision, data)
        : this.db
            .prepare('UPDATE settings SET revision=?,data=? WHERE owner=? AND revision=?')
            .run(revision, data, owner, expected)
    if (!result.changes) throw new RequestError('Your saved settings changed. Reload them before saving again.', 409)
    return { preferences, revision }
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  importGrant(legacy: string, owner: string, service: ConnectorId): void {
    this.transaction(() => {
      const source = this.revision(legacy, service)
      if (!source || this.revision(owner, service))
        throw new RequestError('This connection cannot be imported. Refresh connections.', 409)
      const data = this.credential(legacy, service, source)
      const revision = randomSecret()
      this.db
        .prepare('INSERT INTO grants VALUES(?,?,?,?)')
        .run(owner, service, revision, this.seal(owner, service, revision, data))
      this.db.prepare('DELETE FROM grants WHERE owner=? AND service=?').run(legacy, service)
      this.db.prepare('DELETE FROM attempts WHERE owner IN (?,?) AND service=?').run(legacy, owner, service)
    })
  }

  disconnect(owner: string, service: ConnectorId): SavedSettings {
    return this.transaction(() => {
      this.db.prepare('DELETE FROM attempts WHERE owner=? AND service=?').run(owner, service)
      this.db.prepare('DELETE FROM grants WHERE owner=? AND service=?').run(owner, service)
      const saved = this.settings(owner)
      const { settings } = saved.preferences
      if (!settings.connectors.includes(service)) return saved
      return this.saveSettings(owner, saved.revision, {
        ...saved.preferences,
        settings: { ...settings, connectors: settings.connectors.filter((id) => id !== service) },
      })
    })
  }
}
