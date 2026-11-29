import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createEnrollment } from './email-enrollment'
import { passkeyModelName } from './explorer-passkeys'

test('email setup gives its verified address only while allowedEmails invites it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'intelligents-verified-email-'))
  const file = join(directory, 'auth.sqlite')
  const db = new DatabaseSync(file)
  const origins = ['https://app.example.test']
  const address = 'setup.person+fixture@gmail.com'
  try {
    db.exec(`
      CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT);
      CREATE TABLE ${passkeyModelName('app.example.test')}(id TEXT PRIMARY KEY, userId TEXT);
    `)
    createEnrollment(file, origins, new Map(), undefined, false).close()
    db.exec(`
      INSERT INTO user VALUES ('setup-user', '${address}', 'setup-user@users.invalid');
      INSERT INTO email_owner VALUES ('setup-user', '${address}');
    `)
    const invited = createEnrollment(file, origins, new Map(), new Set([address]), false)
    expect(invited.verifiedEmail('setup-user')).toBe(address)
    expect(invited.verifiedEmail('unknown-user')).toBeUndefined()
    invited.close()
    const removed = createEnrollment(file, origins, new Map(), new Set(['other.person+fixture@gmail.com']), false)
    expect(removed.verifiedEmail('setup-user')).toBeUndefined()
    removed.close()
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
