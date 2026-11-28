import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { enrollmentStore } from './email-enrollment-store'
import { passkeyModelName } from './explorer-passkeys'

test('two tabs cannot remove the last usable passkey of an email-first account', () => {
  const directory = mkdtempSync(join(tmpdir(), 'intelligents-last-key-'))
  const file = join(directory, 'auth.sqlite')
  const firstTab = new DatabaseSync(file)
  const secondTab = new DatabaseSync(file, { timeout: 0 })
  try {
    const site = passkeyModelName('app.example.test')
    const otherSite = passkeyModelName('other.example.test')
    firstTab.exec(`
      CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT);
      CREATE TABLE ${site}(id TEXT PRIMARY KEY, userId TEXT);
      CREATE TABLE ${otherSite}(id TEXT PRIMARY KEY, userId TEXT);
    `)
    enrollmentStore(file, [
      'https://app.example.test',
      'https://app.example.test:8445',
      'https://other.example.test',
    ]).close()
    firstTab.exec(`
      INSERT INTO user VALUES ('a','Alice','alice@example.test'), ('b','Bob','bob@example.test');
      INSERT INTO email_owner VALUES ('a','alice@example.test');
      INSERT INTO ${site} VALUES ('one','a'), ('two','a'), ('google-key','b');
      INSERT INTO ${otherSite} VALUES ('other-site-key','a');
    `)
    firstTab.exec(`BEGIN IMMEDIATE; DELETE FROM ${site} WHERE id = 'one'`)
    const removeOtherKey = () => secondTab.exec(`DELETE FROM ${site} WHERE id = 'two'`)
    expect(removeOtherKey).toThrow(/locked/)
    firstTab.exec('COMMIT')
    expect(removeOtherKey).toThrow('Add a second passkey')
    expect(() => secondTab.exec(`DELETE FROM ${otherSite} WHERE id = 'other-site-key'`)).toThrow('Add a second passkey')
    secondTab.exec(`DELETE FROM ${site} WHERE id = 'google-key'`)
    expect(firstTab.prepare(`SELECT id FROM ${site}`).all()).toEqual([{ id: 'two' }])
  } finally {
    firstTab.close()
    secondTab.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
