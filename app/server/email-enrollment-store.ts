/** @packageDocumentation Keep email setup separate from sign-in and publish a new user and key in one transaction. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { VerifiedRegistrationResponse } from '@simplewebauthn/server'
import { getAuthenticatorName } from '@better-auth/passkey'
import { passkeyModelName } from './explorer-passkeys'

const randomToken = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
// Derive the first handle from the random setup attempt before an account exists.
export const signupHandle = (challenge: string) =>
  createHash('sha256')
    .update('passkey-user:' + challenge)
    .digest()

export const setupSeconds = 300

export function enrollmentStore(file: string, origins: readonly string[]) {
  // Better Auth can hold its connection across awaits. Setup transactions use their own connection.
  const db = new DatabaseSync(file, { timeout: 100 })
  db.exec(`
    CREATE TABLE IF NOT EXISTS passkey_user_handle (
      userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, hostname TEXT NOT NULL,
      handle TEXT NOT NULL UNIQUE, PRIMARY KEY(userId, hostname)
    );
    CREATE TABLE IF NOT EXISTS email_setup (
      browser TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL,
      challenge TEXT NOT NULL, email TEXT, returnPath TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS email_setup_expiry ON email_setup(expires);
    CREATE TABLE IF NOT EXISTS email_setup_rate (bucket TEXT PRIMARY KEY, minute INTEGER NOT NULL, count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS email_owner (
      userId TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE, email TEXT NOT NULL UNIQUE
    );
    CREATE TRIGGER IF NOT EXISTS email_owner_provider_insert BEFORE INSERT ON user
      WHEN EXISTS (SELECT 1 FROM email_owner WHERE email IN (lower(NEW.name), lower(NEW.email)))
      BEGIN SELECT RAISE(ABORT, 'Use your saved passkey.'); END;
    CREATE TRIGGER IF NOT EXISTS email_owner_provider_update BEFORE UPDATE OF name, email ON user
      WHEN EXISTS (SELECT 1 FROM email_owner WHERE userId <> NEW.id AND email IN (lower(NEW.name), lower(NEW.email)))
      BEGIN SELECT RAISE(ABORT, 'Use your saved passkey.'); END;
  `)
  // A key on a different host cannot open this site. Keep one usable key on each enrolled host.
  for (const host of new Set(origins.map((origin) => new URL(origin).hostname))) {
    const model = passkeyModelName(host)
    db.exec(`CREATE TRIGGER IF NOT EXISTS keep_last_${model} BEFORE DELETE ON ${model}
      WHEN EXISTS (SELECT 1 FROM email_owner WHERE userId = OLD.userId)
      AND NOT EXISTS (SELECT 1 FROM ${model} WHERE userId = OLD.userId AND id <> OLD.id)
      BEGIN SELECT RAISE(ABORT, 'Add a second passkey before removing this one.'); END`)
  }
  // The provider adapter stores its signed email in user.name and a subject-based address in user.email.
  const collision = db.prepare('SELECT 1 FROM user WHERE lower(name) = ? OR lower(email) = ? LIMIT 1')
  const owner = db.prepare('SELECT email FROM email_owner WHERE userId = ?')
  const add = db.prepare(
    'INSERT INTO email_setup(browser,origin,expires,challenge,email,returnPath) VALUES (?,?,?,?,?,?)',
  )
  const match = 'WHERE browser = ? AND origin = ? AND expires > ? AND (email IS NOT NULL) = ?'
  const read = db.prepare('SELECT challenge, email, returnPath, expires FROM email_setup ' + match)
  const take = db.prepare('DELETE FROM email_setup ' + match + ' RETURNING challenge, email, returnPath, expires')
  const rate = db.prepare(`INSERT INTO email_setup_rate VALUES (?, ?, 1)
    ON CONFLICT(bucket) DO UPDATE SET count = CASE WHEN minute = excluded.minute THEN count + 1 ELSE 1 END,
      minute = excluded.minute RETURNING count`)
  return {
    close: () => db.close(),
    userHandle(userId: string, hostname: string) {
      db.prepare(`INSERT INTO passkey_user_handle(userId,hostname,handle) VALUES(?,?,?)
        ON CONFLICT(userId,hostname) DO NOTHING`).run(userId, hostname, randomToken())
      const row = db
        .prepare('SELECT handle FROM passkey_user_handle WHERE userId=? AND hostname=?')
        .get(userId, hostname)
      if (typeof row?.handle !== 'string') throw new Error('Passkey account handle is missing.')
      return row.handle
    },
    rate(origin: string, peer: string) {
      const minute = Math.floor(Date.now() / 60_000)
      db.prepare('DELETE FROM email_setup_rate WHERE minute < ?').run(minute)
      if (Number(rate.get(origin, minute)?.count) > 240) return false
      if (Number(rate.get(origin + '/' + digest(peer), minute)?.count) > 40) return false
      db.prepare('DELETE FROM email_setup WHERE expires <= ?').run(Date.now())
      return true
    },
    start(origin: string, returnPath: string, email: string | null) {
      const browser = randomToken()
      const challenge = randomToken()
      add.run(digest(browser), origin, Date.now() + setupSeconds * 1000, challenge, email, returnPath)
      return { browser, challenge }
    },
    attempt(browser: string, origin: string, verified: boolean, consume: boolean) {
      const row = (consume ? take : read).get(digest(browser), origin, Date.now(), Number(verified))
      if (
        row &&
        typeof row.expires === 'number' &&
        typeof row.challenge === 'string' &&
        typeof row.returnPath === 'string'
      ) {
        return {
          expires: row.expires,
          challenge: row.challenge,
          returnPath: row.returnPath,
          email: typeof row.email === 'string' ? row.email : null,
        }
      }
    },
    unavailable: (email: string) => !!collision.get(email, email),
    ownerEmail(userId: string) {
      const email = owner.get(userId)?.email
      return typeof email === 'string' ? email : undefined
    },
    publish(
      origin: string,
      email: string,
      challenge: string,
      info: NonNullable<VerifiedRegistrationResponse['registrationInfo']>,
      transports: readonly string[],
    ) {
      db.exec('BEGIN IMMEDIATE')
      try {
        // Repeat the availability check under the write lock. Never adopt an existing user or key.
        if (collision.get(email, email)) {
          db.exec('ROLLBACK')
          return false
        }
        const id = randomUUID()
        const now = new Date().toISOString()
        db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)').run(
          id,
          email,
          email,
          now,
          now,
        )
        db.prepare('INSERT INTO email_owner(userId,email) VALUES(?,?)').run(id, email)
        db.prepare('INSERT INTO passkey_user_handle(userId,hostname,handle) VALUES(?,?,?)').run(
          id,
          new URL(origin).hostname,
          signupHandle(challenge).toString('base64url'),
        )
        const { credential, aaguid, credentialDeviceType, credentialBackedUp } = info
        const model = passkeyModelName(new URL(origin).hostname)
        db.prepare(`INSERT INTO ${model}(id, name, userId, credentialID, publicKey, counter, deviceType, backedUp, transports, createdAt, aaguid)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
          randomUUID(),
          getAuthenticatorName(aaguid) || 'Passkey',
          id,
          credential.id,
          Buffer.from(credential.publicKey).toString('base64'),
          credential.counter,
          credentialDeviceType,
          Number(credentialBackedUp),
          transports.join(','),
          now,
          aaguid,
        )
        db.exec('COMMIT')
        return true
      } catch (error) {
        db.exec('ROLLBACK')
        // A credential ID can belong to only one user on this host.
        if (error instanceof Error && 'errcode' in error && error.errcode === 2067) return false
        throw error
      }
    },
  }
}
