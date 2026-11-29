/** @packageDocumentation Read the identity set by the explorer after it verifies the request. */
import type { IncomingMessage } from 'node:http'
import { RequestError } from './errors'

export function accountId(req: IncomingMessage): string {
  const id = 'explorerAccountId' in req && req.explorerAccountId
  if (typeof id !== 'string' || !id.trim())
    throw new RequestError('Sign in to your explorer account to use this feature.', 401)
  // A stale page can reject a write. It cannot choose the identity that owns it.
  const expected = req.headers['x-expected-account']
  if (expected !== undefined && expected !== id) throw new RequestError('Your account changed. Reload the page.', 409)
  return id
}

/**
 * The signed-in account of a request, or `undefined` for a machine request (Basic auth) that has no account.
 * - A machine request sees only shared Ask threads, and its new threads are shared with no owner (`store.ts` `visibleThread`).
 */
export function viewerAccount(req: IncomingMessage): string | undefined {
  return 'explorerAccountId' in req ? accountId(req) : undefined
}

/**
 * True when the signed-in account of `req` is an owner account of this install.
 * - The explorer sets `explorerInstallOwner` from `identity.isOwner` (`explorer/lib/app.mjs`, rule in `explorer-identity.ts`).
 * - Owners: the one password account of a local install, or the OIDC accounts whose verified sign-in email is on `ownerEmails`.
 * - False for a machine request, an agent token, a request with no flag, and every account of an OIDC install with no `ownerEmails`. This fails closed.
 */
export function isInstallOwner(req: IncomingMessage): boolean {
  return (
    'explorerInstallOwner' in req &&
    req.explorerInstallOwner === true &&
    'explorerAccountId' in req &&
    typeof req.explorerAccountId === 'string' &&
    req.explorerAccountId.trim() !== ''
  )
}
