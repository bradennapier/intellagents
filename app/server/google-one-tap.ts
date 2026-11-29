/** @packageDocumentation Verify the Google prompt and issue a normal Better Auth session. */
import { APIError } from 'better-auth/api'
import { verifyGoogleIdToken } from 'better-auth/social-providers'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

export const googleClient = z
  .string()
  .max(256)
  .regex(/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/)
const denied = () => new APIError('FORBIDDEN', { message: 'Use the Google address on your invitation.' })
const conflict = () =>
  new APIError('CONFLICT', {
    message:
      'Sign in with the method you used before. If you used Cloudflare Access, open Settings and choose Connect Google One Tap.',
  })

export function googleOwners(db: DatabaseSync, migrationOwners: ReadonlyMap<string, string>) {
  db.exec(`CREATE TABLE IF NOT EXISTS google_prompt_owner (
    subject TEXT PRIMARY KEY, userId TEXT NOT NULL UNIQUE REFERENCES user(id) ON DELETE CASCADE,
    email TEXT NOT NULL, client TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS preserve_google_prompt_owner BEFORE INSERT ON user
      WHEN EXISTS (SELECT 1 FROM google_prompt_owner WHERE email IN (lower(NEW.name),lower(NEW.email)))
      BEGIN SELECT RAISE(ABORT, 'Use Google One Tap.'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_google_prompt_address BEFORE UPDATE OF name,email ON user
      WHEN EXISTS (SELECT 1 FROM google_prompt_owner WHERE userId <> NEW.id AND email IN (lower(NEW.name),lower(NEW.email)))
      BEGIN SELECT RAISE(ABORT, 'Use Google One Tap.'); END;`)
  /**
   * The lowercase address that Google verified for this account, while the current client and `allowedEmails` still admit it.
   * - Undefined otherwise. The owner check (`explorer-identity.ts` `isOwner`) compares it with `ownerEmails`.
   */
  function verifiedEmail(
    userId: string,
    client: string | undefined,
    emails: ReadonlySet<string> | undefined,
  ): string | undefined {
    const saved = db.prepare('SELECT email, client FROM google_prompt_owner WHERE userId = ?').get(userId)
    return !!client && saved?.client === client && typeof saved.email === 'string' && emails?.has(saved.email) === true
      ? saved.email
      : undefined
  }
  return {
    verifiedEmail,
    allowed(userId: string, client: string | undefined, emails: ReadonlySet<string> | undefined) {
      return verifiedEmail(userId, client, emails) !== undefined
    },
    // The caller supplies a link owner only after checking a fresh broker session and its signed email.
    identify(subject: string, email: string, client: string, linkOwner?: string) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const saved = db.prepare('SELECT userId, client FROM google_prompt_owner WHERE subject = ?').get(subject)
        let userId: string
        if (saved) {
          if (typeof saved.userId !== 'string' || saved.client !== client || (linkOwner && saved.userId !== linkOwner))
            throw conflict()
          userId = saved.userId
        } else {
          const matches = db.prepare('SELECT id FROM user WHERE lower(name) = ? OR lower(email) = ?').all(email, email)
          const approved = migrationOwners.get(email)
          if (
            !linkOwner &&
            approved &&
            matches.length === 1 &&
            matches[0]?.id === approved &&
            db.prepare("SELECT 1 FROM account WHERE userId = ? AND providerId = 'google'").get(approved)
          ) {
            linkOwner = approved
          }
          if (linkOwner) {
            if (
              !matches.some((row) => row.id === linkOwner) ||
              db.prepare('SELECT 1 FROM google_prompt_owner WHERE userId = ?').get(linkOwner)
            )
              throw conflict()
            userId = linkOwner
          } else {
            if (matches.length) throw conflict()
            userId = randomUUID()
            const now = new Date().toISOString()
            db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)').run(
              userId,
              email,
              email,
              now,
              now,
            )
          }
          db.prepare('INSERT INTO google_prompt_owner(subject,userId,email,client) VALUES(?,?,?,?)').run(
            subject,
            userId,
            email,
            client,
          )
        }
        // A change of address requires fresh verification through the original identity.
        if (!db.prepare('SELECT 1 FROM google_prompt_owner WHERE userId = ? AND email = ?').get(userId, email))
          throw denied()
        const account = db
          .prepare("SELECT userId FROM account WHERE providerId = 'google' AND accountId = ?")
          .get(subject)
        if (account && account.userId !== userId) throw conflict()
        if (!account) {
          const now = new Date().toISOString()
          db.prepare(
            "INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) VALUES(?,?,'google',?,?,?)",
          ).run(randomUUID(), userId, subject, now, now)
        }
        db.exec('COMMIT')
        return userId
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
}

export async function verifyGoogleOwner(
  client: string,
  emails: ReadonlySet<string> | undefined,
  identify: ReturnType<typeof googleOwners>['identify'],
  credential: string,
  challenge: string,
  link?: { owner: string; email: string },
) {
  if (!emails) throw denied()
  const claims = await verifyGoogleIdToken({ token: credential, audience: client, nonce: challenge })
  const email = typeof claims?.email === 'string' && claims.email.toLowerCase()
  if (
    !claims?.sub ||
    claims.email_verified !== true ||
    !email ||
    !emails.has(email) ||
    (claims.azp !== undefined && claims.azp !== client) ||
    (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== client)
  )
    throw denied()
  if (link && link.email !== email) throw conflict()
  return identify(claims.sub, email, client, link?.owner)
}
