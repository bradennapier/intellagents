/** @packageDocumentation Render the public sign-in choices before the browser has a session. */
import type { ServerResponse } from 'node:http'
import { signInFrame, signInStyles, siteIconLinks } from './sign-in-frame'
import { signInMethodName } from '../shared/sign-in-method'
import { enrollmentRoutes } from '../shared/email-enrollment'
import { passkeyPreferenceKey, passkeyRoutes } from '../shared/passkeys'

export { authCookiePrefix } from '../shared/auth-cookies'

export function localReturnPath(value: string | null, origin: string) {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f\u007f]/u.test(value))
    return '/'
  const target = URL.parse(value, origin)
  if (
    !target ||
    target.origin !== origin ||
    target.pathname.startsWith('//') ||
    /^\/auth(?:\/|$)/.test(target.pathname)
  )
    return '/'
  return target.pathname + target.search + target.hash
}

export interface GooglePrompt {
  client: string
  challenge: string
  connect: boolean
}
export function signInPage(
  res: ServerResponse,
  providers: { id: string; issuer?: string }[],
  returnPath: string,
  taggedDevice = false,
  emailSetup = false,
  prompt?: GooglePrompt,
) {
  const next = encodeURIComponent(returnPath)
  // The configuration schema limits IDs to lowercase ASCII letters, digits, and hyphens.
  const options = providers.filter(({ id }) => !taggedDevice || id !== 'tailscale')
  const links = options.map(
    ({ id, issuer }, index) =>
      `<a class="provider${index === 0 && !prompt ? ' primary' : ''}" href="/auth/login?provider=${id}&amp;return=${next}">Continue with ${signInMethodName(id)}${id === 'google' && issuer && new URL(issuer).hostname.endsWith('.cloudflareaccess.com') ? ' via Cloudflare Access' : ''}</a>`,
  )
  const google = prompt
    ? `<div class="google-button" data-google-client="${prompt.client}" data-challenge="${prompt.challenge}"${prompt.connect ? ' data-connect="true"' : ''}></div><p id="google-status" role="status">If Google is unavailable here, choose another sign-in method.</p>`
    : ''
  if (prompt) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    )
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
  }
  const title = prompt?.connect ? 'Connect Google One Tap' : taggedDevice ? 'Use another sign-in method' : 'Sign in'
  res.writeHead(taggedDevice ? 403 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': prompt ? 'strict-origin' : 'no-referrer',
  }).end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${siteIconLinks}<style>${signInStyles}</style><script defer src="${passkeyRoutes.script}" data-preference="${passkeyPreferenceKey}"></script>${prompt ? '<script defer src="https://accounts.google.com/gsi/client"></script><script defer src="/auth/google/client.js"></script>' : ''}</head><body>${signInFrame(`
<h1>${title}</h1>${taggedDevice ? '<p>This tagged device has no personal Tailscale identity. To use Tailscale, open this site on a device signed in to your account.</p>' : ''}
${prompt?.connect ? '<p>Choose the Google account you use with Cloudflare Access. Your settings and connections will carry over.</p>' : ''}<nav aria-label="Sign-in methods">${google}${links.join('')}<a id="passkey-link" href="${passkeyRoutes.login}?return=${next}">Sign in with a passkey</a></nav><p id="passkey-status" role="status"></p>${emailSetup ? `<a class="setup-link" href="${enrollmentRoutes.email}?return=${next}">Verify Gmail address</a>` : ''}
`)}
</body></html>`)
}
