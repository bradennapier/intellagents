import { createHash, timingSafeEqual } from 'node:crypto'

const digest = (text) => createHash('sha256').update(text, 'utf8').digest()

/**
 * Checks an HTTP Basic `Authorization` header. Any user name is accepted.
 * Both passwords are hashed to 32 bytes first, so the compare takes the same time for every length.
 */
export function checkBasicAuth(header, expectedPassword) {
  if (!expectedPassword || typeof header !== 'string') return false
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header)
  if (!m) return false
  const decoded = Buffer.from(m[1], 'base64').toString('utf8')
  const colon = decoded.indexOf(':')
  if (colon < 0) return false
  return timingSafeEqual(digest(decoded.slice(colon + 1)), digest(expectedPassword))
}
