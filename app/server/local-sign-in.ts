/**
 * @packageDocumentation Sign in to a local install with one owner password.
 * - A local install has one account: the owner. The first password comes from a one-time setup link.
 * - `./intellagents up` and `./intellagents reset-password` print the link. They read the token from the state folder.
 * - The token file is the only proof of setup rights. A request without the current token cannot create or reset the password.
 * @see {@link createIdentity} in `explorer-identity.ts`, which calls these helpers when `localPassword` is set.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { passkeyPreferenceKey, passkeyRoutes } from '../shared/passkeys'
import { signInFrame, signInStyles, signInTransitionScript, siteIconLinks } from './sign-in-frame'

/**
 * The fixed email of the local owner account.
 * - Better Auth needs an email for a password account. The owner never sees or types it.
 */
export const localOwnerEmail = 'owner@local.invalid'
export const localPasswordLimits = { min: 8, max: 256 } as const

/** The file that holds the current setup token. `./intellagents` reads and writes the same name. */
export const setupTokenName = 'setup-token'

/**
 * True for `http://localhost:PORT`, `http://127.0.0.1:PORT` and `http://[::1]:PORT`.
 * - Only these plain HTTP addresses can use the local password mode. Every other address needs HTTPS.
 */
export function isLoopbackHttpOrigin(origin: string) {
  const url = URL.parse(origin)
  return (
    !!url &&
    url.protocol === 'http:' &&
    url.origin === origin &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
}

function tokenFile(directory: string) {
  return join(directory, setupTokenName)
}

export function readSetupToken(directory: string): string | undefined {
  try {
    const token = readFileSync(tokenFile(directory), 'utf8').trim()
    return /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : undefined
  } catch {
    return undefined
  }
}

/**
 * Write a setup token when none exists. Return the current token.
 * - The link-based write publishes a complete file. Two processes that start together keep the same token.
 */
export function ensureSetupToken(directory: string): string {
  const current = readSetupToken(directory)
  if (current) return current
  const temp = mkdtempSync(join(directory, '.setup-'))
  try {
    const candidate = join(temp, 'token')
    writeFileSync(candidate, randomBytes(32).toString('base64url') + '\n', { mode: 0o600 })
    try {
      linkSync(candidate, tokenFile(directory))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  const token = readSetupToken(directory)
  if (!token) throw new Error('Check the setup token file in the state folder.')
  return token
}

export function clearSetupToken(directory: string) {
  rmSync(tokenFile(directory), { force: true })
}

export function sameToken(offered: string | null | undefined, expected: string | undefined) {
  if (!offered || !expected) return false
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()
  return timingSafeEqual(digest(offered), digest(expected))
}

/** Read a small URL-encoded form body. A local sign-in form never sends more than a few hundred bytes. */
export async function readForm(req: IncomingMessage, limit = 8192): Promise<URLSearchParams | undefined> {
  if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) return undefined
    chunks.push(chunk as Buffer)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

/**
 * Count failed password attempts for each socket address.
 * - 10 failures in 5 minutes block that address until the window ends.
 */
export function createAttemptLimiter(max = 10, windowMs = 5 * 60_000) {
  const failures = new Map<string, number[]>()
  const recent = (key: string) => (failures.get(key) ?? []).filter((time) => Date.now() - time < windowMs)
  return {
    allowed: (key: string) => recent(key).length < max,
    fail(key: string) {
      failures.set(key, [...recent(key), Date.now()])
    },
    clear(key: string) {
      failures.delete(key)
    },
  }
}

export const LocalStep = {
  /** The owner exists. Ask for the password. */
  SignIn: 'sign-in',
  /** A valid setup link. Ask for a new password twice. */
  Choose: 'choose',
  /** No owner yet, and no valid setup link. Explain how to get the link. */
  NeedLink: 'need-link',
} as const
export type LocalStep = (typeof LocalStep)[keyof typeof LocalStep]

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

export interface LocalPage {
  step: LocalStep
  returnPath: string
  /** Set on the choose step. The form sends it back with the new password. */
  token?: string
  /** True when the owner exists and the setup link resets the password. */
  reset?: boolean
  /** A page message above the form, for example an expired link. */
  message?: string
  /** An error of the password field, shown under it. */
  fieldError?: string
  status?: number
}

/** The form script of the local pages: the Show password box and `aria-invalid` for `:user-invalid`. */
export const localFormScriptPath = '/auth/local/form.js'

/**
 * - Reveals each Show password box (hidden without JavaScript, so it never shows as a dead control).
 * - Keeps `aria-invalid` and the error link in `aria-describedby` equal to `:user-invalid`. A server error
 *   (`aria-invalid="true"` and `.server-invalid` in the markup) stays until the user edits the field. Then the
 *   normal error text from `data-message` returns.
 * - Sets each password back to hidden before submit, so the browser saves it as a password.
 * - Starts with {@link signInTransitionScript}: the form leads into the app after a sign-in or a setup.
 */
export const localFormScript = `${signInTransitionScript}const toggles = document.querySelectorAll('[data-reveal]')
for (const toggle of toggles) {
  const input = document.getElementById(toggle.dataset.reveal)
  toggle.closest('.reveal').hidden = false
  toggle.addEventListener('change', () => { input.type = toggle.checked ? 'text' : 'password' })
}
const touched = new WeakSet()
function sync(field) {
  if (!(field instanceof HTMLInputElement) || !field.dataset.error) return
  if (!touched.has(field) && field.getAttribute('aria-invalid') === 'true') return
  const invalid = field.matches(':user-invalid')
  field.setAttribute('aria-invalid', String(invalid))
  const ids = (field.getAttribute('aria-describedby') || '').split(/\\s+/).filter((id) => id && id !== field.dataset.error)
  if (invalid) ids.push(field.dataset.error)
  field.setAttribute('aria-describedby', ids.join(' '))
}
document.addEventListener('input', (event) => {
  const field = event.target.closest?.('.server-invalid')
  if (field) {
    field.classList.remove('server-invalid')
    const error = field.querySelector('.field-error')
    error.querySelector('.text').textContent = error.dataset.message
  }
  touched.add(event.target)
  sync(event.target)
}, true)
document.addEventListener('blur', (event) => sync(event.target), true)
document.addEventListener('invalid', (event) => { touched.add(event.target); sync(event.target) }, true)
document.addEventListener('submit', () => {
  for (const toggle of toggles) {
    toggle.checked = false
    document.getElementById(toggle.dataset.reveal).type = 'password'
  }
}, true)
`

/**
 * One password field with its label, rule hint, Show password box and error text.
 * - The hint is above the input, so a password manager popover cannot cover it.
 * - A server error renders the field as invalid. Else the error shows only after interaction (`:user-invalid`).
 */
function passwordField(options: {
  id: string
  label: string
  autocomplete: 'new-password' | 'current-password'
  hint?: string | undefined
  error: string
  serverError?: string | undefined
}) {
  const hint = options.hint ? `<p id="${options.id}-hint" class="hint">${options.hint}</p>` : ''
  const described = [options.hint && `${options.id}-hint`, options.serverError && `${options.id}-error`]
    .filter(Boolean)
    .join(' ')
  const minimum = options.autocomplete === 'new-password' ? ` minlength="${localPasswordLimits.min}"` : ''
  return `<div class="field${options.serverError ? ' server-invalid' : ''}">
<label for="${options.id}">${options.label}</label>${hint}
<input type="password" id="${options.id}" name="password" autocomplete="${options.autocomplete}" required${minimum} maxlength="${localPasswordLimits.max}" enterkeyhint="done" autofocus data-error="${options.id}-error"${described ? ` aria-describedby="${described}"` : ''}${options.serverError ? ' aria-invalid="true"' : ''}>
<p id="${options.id}-error" class="field-error" data-message="${escape(options.error)}"><span role="img" aria-label="Error">!</span> <span class="text">${escape(options.serverError ?? options.error)}</span></p>
<label class="reveal" hidden><input type="checkbox" data-reveal="${options.id}"> Show password</label>
</div>`
}

/** Render the local password page. The form posts to `/auth/login`, so the page needs `form-action 'self'`. */
export function localPasswordPage(res: ServerResponse, page: LocalPage) {
  const next = encodeURIComponent(page.returnPath)
  const action = `/auth/login?return=${next}`
  const notice = page.message ? `<p class="auth-error" role="alert">${escape(page.message)}</p>` : ''
  // Password managers save the password under this fixed account name. It never changes.
  const account =
    '<input type="text" id="username" name="username" value="owner" autocomplete="username" spellcheck="false" autocapitalize="none" hidden>'
  let title: string
  let body: string
  if (page.step === LocalStep.Choose) {
    title = page.reset ? 'Choose a new password' : 'Choose your password'
    body = `${notice}<p>${page.reset ? 'The new password replaces the old one and signs out every browser.' : 'This install has one account. You use this password to open it.'}</p>
<form method="post" action="${action}">${account}
<input type="hidden" name="setup" value="${escape(page.token ?? '')}">
${passwordField({
  id: 'new-password',
  label: 'New password',
  autocomplete: 'new-password',
  hint: `Use ${localPasswordLimits.min} or more characters. Your browser can suggest a strong one.`,
  error: `Use ${localPasswordLimits.min} or more characters.`,
  serverError: page.fieldError,
})}
<button class="primary" type="submit">${page.reset ? 'Save and sign in' : 'Create account'}</button></form>`
  } else if (page.step === LocalStep.SignIn) {
    title = 'Sign in'
    body = `${notice}<form method="post" action="${action}">${account}
${passwordField({
  id: 'current-password',
  label: 'Password',
  autocomplete: 'current-password',
  error: 'Enter your password.',
  serverError: page.fieldError,
})}
<button class="primary" type="submit">Sign in</button></form>
<nav class="choices" aria-label="Other sign-in methods"><a id="passkey-link" href="${passkeyRoutes.login}?return=${next}">Sign in with a passkey</a></nav><p id="passkey-status" role="status"></p>
<p class="auth-hint">Forgot the password? Run <code>./intellagents reset-password</code> in the project folder.</p>`
  } else {
    title = 'Open your setup link'
    body = `${notice}<p>Run <code>./intellagents up</code> in the project folder. It prints a one-time link that creates your account.</p>
<p>Lost the link? Run <code>./intellagents reset-password</code> to get a new one.</p>`
  }
  res.writeHead(page.status ?? 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // A form POST needs the real Origin. With no-referrer, Chrome sends "Origin: null" and the server refuses it.
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      // connect-src: the passkey script posts to /auth/passkey/*. form-action: the password form posts to /auth/login.
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  }).end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Sign in to intellagents, your Claude Code and Codex history on this computer.">
<title>${title}</title>${siteIconLinks}<style>${signInStyles}</style>${page.step === LocalStep.NeedLink ? '' : `<script defer src="${localFormScriptPath}"></script>`}${page.step === LocalStep.SignIn ? `<script defer src="${passkeyRoutes.script}" data-preference="${passkeyPreferenceKey}"></script>` : ''}</head><body>${signInFrame(`
<h1>${title}</h1>${body}
`)}
</body></html>`)
}
