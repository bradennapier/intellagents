/** @packageDocumentation Render the public signup steps, including a sign-in path when verification is unavailable. */
import { createHash } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { enrollmentRoutes } from '../shared/email-enrollment'
import { passkeyRoutes } from '../shared/passkeys'
import { signInFrame, signInStyles, siteIconLinks } from './sign-in-frame'
import type { EmailTrial } from './email-trial'

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
// Chrome 155 reads the content attribute after CSP moves its value to the nonce property.
// Restore only the form challenge. The script policy authorizes this exact script by its hash.
const restoreFormNonce = `const proof = document.getElementById('email-proof'); if (proof.nonce && !proof.getAttribute('nonce')) proof.setAttribute('nonce', proof.nonce);`
const scriptHash = createHash('sha256').update(restoreFormNonce).digest('base64')
type Page =
  | { step: 'email'; retry?: boolean; nonce: string; trial: EmailTrial }
  | { step: 'passkey'; email: string }
  | { step: 'fallback'; status: number; title: string; message: string; retry?: boolean }

export function enrollmentPage(res: ServerResponse, page: Page, returnPath: string, google: boolean | 'one-tap') {
  const next = '?return=' + encodeURIComponent(returnPath)
  const signIn = passkeyRoutes.login + next
  const login = '/auth/login' + next
  const title =
    page.step === 'email' ? 'Set up your account' : page.step === 'passkey' ? 'Create your passkey' : page.title
  // Chrome can report a header token as enabled while Autofill still lacks the verifier.
  const trialMeta =
    page.step === 'email' ? `<meta http-equiv="origin-trial" content="${escape(page.trial.token)}">` : ''
  const script = page.step === 'passkey' ? `<script defer src="${enrollmentRoutes.script}"></script>` : ''
  let content: string
  if (page.step === 'email') {
    // Chrome attaches the proof during native form submission. JavaScript must not intercept this form.
    res.setHeader('Origin-Trial', page.trial.token)
    const scriptSources = `'sha256-${scriptHash}'`
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src ${scriptSources}; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    )
    content = `<p>${page.retry ? 'Chrome sent the form without a verification. Choose your Gmail address again and wait for Chrome to confirm it.' : 'Use a Chrome profile signed in to your invited Gmail address.'}</p>
      <form action="${enrollmentRoutes.email}" method="post" autocomplete="on"><label for="email">Gmail address</label>
      <input id="email" name="email" type="email" aria-describedby="email-help" required maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" enterkeyhint="go">
      <input type="hidden" id="email-proof" name="evt" autocomplete="email-verification-token" nonce="${page.nonce}">
      <p id="email-help">Choose your address from Chrome’s suggestions, or type it and press Tab. If Chrome asks, allow verification. Continue when Chrome confirms your address.</p>
      <button class="primary" type="submit">Verify email</button></form><script>${restoreFormNonce}</script>`
  } else if (page.step === 'passkey') {
    content = `<p>Gmail verified <strong class="address">${escape(page.email)}</strong>.</p>
      <p>Use your screen lock or security key to save a passkey. You’ll use it to sign in to this account.</p>
      <button class="primary create" type="button" id="create" data-next="${signIn}&amp;from=setup" disabled>Create a passkey</button>
      <p id="status" role="status" aria-live="polite"></p>
      <a href="${enrollmentRoutes.email + next}">Start setup again</a>
      <noscript><p>Turn on JavaScript to create a passkey, or choose a sign-in method below.</p></noscript>`
  } else {
    content = `<p>${escape(page.message)}</p>`
  }
  const step = page.step === 'fallback' ? '' : `<p class="step">Step ${page.step === 'email' ? '1' : '2'} of 2</p>`
  res.writeHead(page.step === 'fallback' ? page.status : page.step === 'email' && page.retry ? 400 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
  })
    .end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${trialMeta}<meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · intelligents</title>${siteIconLinks}<style>${signInStyles}</style>${script}</head><body>${signInFrame(`${step}<h1>${title}</h1>${content}
    <nav class="choices" aria-label="Other sign-in methods">
    ${google ? `<a class="${page.step === 'fallback' ? 'primary' : ''}" href="${google === 'one-tap' ? '/auth/google?return=' : '/auth/login?provider=google&amp;return='}${encodeURIComponent(returnPath)}">Continue with Google</a>` : ''}
    <a class="${page.step === 'fallback' ? (google ? 'provider' : 'primary') : ''}" href="${signIn}">Sign in with a passkey</a>
    ${!google ? `<a href="${login}">Choose another sign-in method</a>` : ''}
    ${page.step === 'fallback' && page.retry ? `<a href="${enrollmentRoutes.email + next}">Start setup again</a>` : ''}</nav>`)}
</body></html>`)
}
