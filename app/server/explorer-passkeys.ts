/** @packageDocumentation Limit the Better Auth passkey plugin to interactive sign-in and account Settings. */
import { getAuthenticatorName, passkey } from '@better-auth/passkey'
import { APIError } from 'better-auth/api'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  keepLastPasskey,
  passkeyChallengeCookie,
  passkeyFreshSeconds,
  passkeyPreferenceKey,
  passkeyRoutes,
  samePasskeyOrigin,
} from '../shared/passkeys'
import { authCookiePrefix, localReturnPath } from './explorer-sign-in'
import { signInFrame, signInStyles, signInTransitionScript, siteIconLinks } from './sign-in-frame'
import loginScript from './passkey-login.js?raw'

/**
 * The passkey script as the server sends it at `passkeyRoutes.script`: {@link signInTransitionScript}, then `passkey-login.js`.
 * - A passkey sign-in, and Google One Tap on the OIDC page, lead from a sign-in page into the app.
 */
export const passkeyLoginScript = signInTransitionScript + loginScript

type PermitUser = (userId: string) => boolean

// Both ports of a host share credentials. The table name contains only a fixed prefix and hex digits.
export function passkeyModelName(rpID: string) {
  return 'passkey_' + createHash('sha256').update(rpID).digest('hex').slice(0, 24)
}

export function explorerPasskeyPlugin(origin: string, permitted: PermitUser) {
  const rpID = new URL(origin).hostname
  const modelName = passkeyModelName(rpID)
  const plugin = passkey({
    origin,
    rpID,
    rpName: 'intellagents',
    schema: { passkey: { modelName } },
    advanced: { webAuthnChallengeCookie: passkeyChallengeCookie },
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    registration: {
      requireSession: true,
      afterVerification({ verification }) {
        return { name: getAuthenticatorName(verification.registrationInfo?.aaguid) || 'Passkey' }
      },
    },
    authentication: {
      async afterVerification({ ctx, clientData }) {
        const owner = await ctx.context.adapter.findOne<{ userId: string }>({
          model: 'passkey',
          where: [{ field: 'credentialID', value: clientData.id }],
        })
        if (!owner || !permitted(owner.userId)) throw new APIError('FORBIDDEN')
      },
    },
  })
  const model = plugin.schema.passkey
  const fields = { ...model.fields, credentialID: { ...model.fields.credentialID, unique: true } }
  // Preserve the official ownership middleware and endpoint metadata. Translate only the last-key trigger.
  const deletePasskey = new Proxy(plugin.endpoints.deletePasskey, {
    async apply(endpoint, receiver, args) {
      try {
        return await Reflect.apply(endpoint, receiver, args)
      } catch (error) {
        if (
          error instanceof Error &&
          'errcode' in error &&
          error.errcode === 1811 &&
          error.message === 'Add a second passkey before removing this one.'
        ) {
          throw new APIError('CONFLICT', { message: keepLastPasskey })
        }
        throw error
      }
    },
  })
  return { ...plugin, endpoints: { ...plugin.endpoints, deletePasskey }, schema: { passkey: { ...model, fields } } }
}

const empty = z.strictObject({})
const name = z.string().trim().min(1).max(80)
const id = z.string().min(1).max(256)
const credential = z.looseObject({
  id: z.string().min(1).max(1364),
  response: z.looseObject({ clientDataJSON: z.string() }),
})
const endpoints = new Map<string, { method: 'GET' | 'POST'; body: z.ZodType }>([
  [passkeyRoutes.authenticate, { method: 'GET', body: empty }],
  [passkeyRoutes.verify, { method: 'POST', body: z.strictObject({ response: credential }) }],
  [passkeyRoutes.register, { method: 'GET', body: empty }],
  [passkeyRoutes.save, { method: 'POST', body: z.strictObject({ response: credential }) }],
  [passkeyRoutes.list, { method: 'GET', body: empty }],
  [passkeyRoutes.rename, { method: 'POST', body: z.strictObject({ id, name }) }],
  [passkeyRoutes.remove, { method: 'POST', body: z.strictObject({ id }) }],
])
const summaries = z.array(z.object({ id, name: z.string().nullish(), createdAt: z.iso.datetime().nullish() }))

function showLogin(res: ServerResponse, url: URL) {
  const next = localReturnPath(url.searchParams.get('return'), url.origin)
  const setup = url.searchParams.get('from') === 'setup'
  const escape = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Passkey sign-in · intellagents</title>${siteIconLinks}
<style>${signInStyles}</style><script defer src="${passkeyRoutes.script}" data-preference="${passkeyPreferenceKey}"></script></head><body>${signInFrame(`<h1>${setup ? 'Sign in with your new passkey' : 'Sign in to intellagents'}</h1>
<p>Use your screen lock or security key to continue.</p><nav aria-label="Sign-in methods"><button class="primary" id="sign-in" type="button" data-return="${escape(next)}" disabled>Sign in with a passkey</button>
<a href="/auth/login?return=${encodeURIComponent(next)}">Choose another sign-in method</a></nav><p id="status" role="status"></p><noscript>Enable JavaScript to use a passkey.</noscript>`)}
</body></html>`)
}

interface BrowserAuth {
  handler: (req: Request) => Promise<Response>
  api: {
    getSession: (options: { headers: Headers }) => Promise<{
      user: { id: string; name: string }
      session: { createdAt: Date; signInMethod?: string | null | undefined }
    } | null>
  }
}

export async function handlePasskey(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  app: BrowserAuth,
  permittedProvider: (userId: string) => string | undefined,
  userHandle: (id: string, hostname: string) => string,
  readBody: () => Promise<unknown>,
) {
  const path = url.pathname
  const fail = (status: number, error: string) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }))
  if (req.method === 'GET' && path === passkeyRoutes.login) return showLogin(res, url)
  if (req.method === 'GET' && path === passkeyRoutes.script)
    return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(passkeyLoginScript)
  const endpoint = endpoints.get(path)
  if (!endpoint) return fail(404, 'Unknown passkey operation.')
  if (req.method !== 'POST') return fail(405, 'Use a passkey button on this site.')
  if (
    !samePasskeyOrigin(url.origin, req.headers.origin, req.headers['sec-fetch-site']) ||
    req.headers.authorization !== undefined
  ) {
    return fail(403, 'Use your browser on the site where you signed in.')
  }
  const input = await readBody()
  const auth = path === passkeyRoutes.authenticate || path === passkeyRoutes.verify
  const headers = new Headers({ origin: url.origin, cookie: req.headers.cookie || '' })
  if (auth) {
    const challenge = `${authCookiePrefix(url.origin)}.${passkeyChallengeCookie}=`
    headers.set('cookie', (req.headers.cookie || '').split(/;\s*/).find((cookie) => cookie.startsWith(challenge)) || '')
  }
  let ownerId: string | undefined
  let accountName: string | undefined
  let needsPasskey = false
  if (!auth) {
    const session = await app.api.getSession({ headers })
    const provider = session && permittedProvider(session.user.id)
    needsPasskey = provider === 'passkey'
    if (!session || !provider || (needsPasskey && session.session.signInMethod !== 'passkey')) {
      return fail(401, 'Sign in to an account with access to intellagents.')
    }
    ownerId = session.user.id
    accountName = session.user.name
    if (session.user.id !== req.headers['x-expected-account'])
      return fail(409, 'Your account changed. Reload Settings.')
    if (Date.now() - session.session.createdAt.getTime() >= passkeyFreshSeconds * 1000)
      return fail(403, 'Sign in again to manage your passkeys.')
  }
  const body = endpoint.body.safeParse(input)
  if (!body.success) return fail(400, 'Check the passkey details and try again.')
  // Only a socket peer can contribute to the limit. Each reverse proxy can share one rate bucket.
  if (req.socket.remoteAddress) headers.set('x-forwarded-for', req.socket.remoteAddress)
  if (endpoint.method === 'POST') headers.set('content-type', 'application/json')
  const result = await app.handler(
    new Request(url.origin + path, {
      method: endpoint.method,
      headers,
      ...(endpoint.method === 'POST' && { body: JSON.stringify(body.data) }),
    }),
  )
  if (!result.ok) {
    if (result.status === 429) {
      res.setHeader('Retry-After', result.headers.get('x-retry-after') || '60')
      return fail(429, 'Too many attempts. Wait a minute and try again.')
    }
    if (path === passkeyRoutes.remove && result.status === 409) return fail(409, keepLastPasskey)
    return fail(result.status, 'The passkey request failed. Try again or use another sign-in method.')
  }
  const cookies = result.headers.getSetCookie()
  if (cookies.length) res.setHeader('Set-Cookie', cookies)
  if (endpoint.method === 'POST') return res.writeHead(204).end()
  const data: unknown = await result.json()
  if (path === passkeyRoutes.register && ownerId) {
    // Use the signed-in account label in the device prompt. Reuse one opaque user handle for this account and hostname.
    const options = z.looseObject({ user: z.looseObject({ id: z.string() }) }).parse(data)
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        ...options,
        user: { ...options.user, id: userHandle(ownerId, url.hostname), name: accountName, displayName: accountName },
      }),
    )
  }
  let output = data
  if (path === passkeyRoutes.list) {
    const keys = summaries.parse(data)
    output = keys.map((key) => ({ ...key, canRemove: !needsPasskey || keys.length > 1 }))
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(output))
}
