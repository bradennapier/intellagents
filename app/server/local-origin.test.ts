import { mkdtempSync, rmSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Only the server build has the plugin for `?auth-client`. The real script reads `document` when it loads.
vi.mock('./google-one-tap-client.js?auth-client', () => ({ default: '' }))

import { createIdentity } from './explorer-identity'

const LOCAL = 'http://localhost:7317'
const ORBSTACK = 'https://app.intellagents.orb.local'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

async function localIdentity() {
  const directory = mkdtempSync(join(tmpdir(), 'local-origin-'))
  folders.push(directory)
  return createIdentity({ localPassword: true, origins: [LOCAL, ORBSTACK], directory })
}

const request = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage

describe('the origin of a local install request', () => {
  it('is the OrbStack HTTPS address when OrbStack forwards HTTPS', async () => {
    const identity = await localIdentity()
    expect(identity.requestOrigin(request({ host: 'app.intellagents.orb.local', 'x-forwarded-proto': 'https' }))).toBe(
      ORBSTACK,
    )
    identity.close()
  })

  it('is the localhost address for a direct request', async () => {
    const identity = await localIdentity()
    expect(identity.requestOrigin(request({ host: 'localhost:7317' }))).toBe(LOCAL)
    identity.close()
  })

  it('is not set for an address that is not configured, whatever the forwarded scheme', async () => {
    const identity = await localIdentity()
    expect(identity.requestOrigin(request({ host: 'app.intellagents.orb.local' }))).toBeUndefined()
    expect(identity.requestOrigin(request({ host: 'localhost:7317', 'x-forwarded-proto': 'https' }))).toBeUndefined()
    expect(identity.requestOrigin(request({ host: 'evil.example', 'x-forwarded-proto': 'https' }))).toBeUndefined()
    identity.close()
  })
})
