import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Only the server build has the plugin for `?auth-client`. The real script reads `document` when it loads.
vi.mock('./google-one-tap-client.js?auth-client', () => ({ default: '' }))

import { createIdentity } from './explorer-identity'
import { setupTokenName } from './local-sign-in'

const HOST = 'localhost:5240'
const ORIGIN = `http://${HOST}`
const PASSWORD = 'invented password 4182'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'install-owner-'))
  folders.push(path)
  return path
}

/**
 * Opens the setup link of a new local install, as the person who runs `./intellagents up`.
 * - Returns the identity, the owner id, and `before`: the `isOwner` answer for an invented id before the setup.
 */
async function setUpLocalOwner(directory: string) {
  const identity = await createIdentity({ localPassword: true, origins: [ORIGIN], directory })
  const server = createServer((req, res) => {
    void identity.handle(req, res, new URL(req.url ?? '/', ORIGIN).pathname, async () => ({}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const before = identity.isOwner('owner@example.test')
    const token = readFileSync(join(directory, setupTokenName), 'utf8').trim()
    const body = new URLSearchParams({ setup: token, password: PASSWORD }).toString()
    const response = await new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
      const outgoing = request(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path: '/auth/login?return=%2F',
          method: 'POST',
          headers: {
            host: HOST,
            origin: ORIGIN,
            'content-type': 'application/x-www-form-urlencoded',
            'content-length': Buffer.byteLength(body),
          },
        },
        (incoming) => {
          incoming.resume()
          incoming.on('end', () =>
            resolve({ status: incoming.statusCode ?? 0, cookies: incoming.headers['set-cookie'] ?? [] }),
          )
        },
      )
      outgoing.on('error', reject)
      outgoing.end(body)
    })
    expect(response.status).toBe(303)
    const cookie = response.cookies.map((value) => value.split(';')[0]).join('; ')
    const account = await identity.account({ headers: { cookie, host: HOST } } as IncomingMessage)
    expect(account?.id).toBeTruthy()
    return { identity, ownerId: account!.id, before }
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

describe('install owner', () => {
  it('is the one password account that the setup link creates', async () => {
    const directory = folder()
    const { identity, ownerId, before } = await setUpLocalOwner(directory)
    try {
      expect(before).toBe(false)
      expect(identity.isOwner(ownerId)).toBe(true)
      expect(identity.isOwner('guest@example.test')).toBe(false)
      expect(identity.isOwner('')).toBe(false)

      const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
      db.exec(`
        CREATE TEMP TABLE second_user AS SELECT * FROM user;
        UPDATE second_user SET id = 'second-user', email = 'second@example.test';
        INSERT INTO user SELECT * FROM second_user;
        CREATE TEMP TABLE second_account AS SELECT * FROM account WHERE providerId = 'credential';
        UPDATE second_account SET id = 'second-account', userId = 'second-user', accountId = 'second-user';
        INSERT INTO account SELECT * FROM second_account;
      `)
      db.close()
      expect(identity.isOwner(ownerId)).toBe(false)
      expect(identity.isOwner('second-user')).toBe(false)
    } finally {
      identity.close()
    }
  })

  it('does not exist in the OIDC mode, also for a password account from an earlier local install', async () => {
    const directory = folder()
    const local = await setUpLocalOwner(directory)
    local.identity.close()
    const oidc = await createIdentity({
      issuer: 'https://idp.example.test/app',
      clientId: 'explorer-test',
      secret: 'invented-secret',
      allowedEmails: ['person@example.test'],
      origins: ['https://stats.example.test'],
      directory,
    })
    try {
      expect(oidc.isOwner(local.ownerId)).toBe(false)
      expect(oidc.isOwner('person@example.test')).toBe(false)
    } finally {
      oidc.close()
    }
  })
})
