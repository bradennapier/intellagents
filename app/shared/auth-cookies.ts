/**
 * The name prefix of every Better Auth cookie for one site address.
 * - HTTPS: `__Host-intelligents-PORT`. The browser then requires Secure, path `/` and no Domain.
 * - Plain HTTP on a local install: `intelligents-local-PORT`. Some browsers refuse a Secure cookie on `http://localhost`.
 * - The server (`server/explorer-identity.ts`, `server/explorer-passkeys.ts`) and the Vite dev proxy (`vite.explorer.ts`) must agree.
 */
export function authCookiePrefix(origin: string) {
  const url = new URL(origin)
  return url.protocol === 'https:'
    ? '__Host-intelligents-' + (url.port || '443')
    : 'intelligents-local-' + (url.port || '80')
}
