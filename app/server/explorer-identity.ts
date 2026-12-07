/** @packageDocumentation Connect Better Auth to the registered intellagents client and the production account volume. */
import { googleClient, googleOwners, verifyGoogleOwner } from './google-one-tap'
import { googlePromptCookie, googlePromptFinish, googlePromptPath, googlePromptScript } from '../shared/google-one-tap'
import googleScript from './google-one-tap-client.js?auth-client'
import { oneTap } from 'better-auth/plugins/one-tap'
import { samePasskeyOrigin } from '../shared/passkeys'
import { authCookiePrefix, localReturnPath, signInPage } from './explorer-sign-in'
import {
  clearSetupToken,
  createAttemptLimiter,
  ensureSetupToken,
  isLoopbackHttpOrigin,
  LocalStep,
  localOwnerEmail,
  localPasswordLimits,
  localFormScript,
  localFormScriptPath,
  localPasswordPage,
  readForm,
  readSetupToken,
  sameToken,
} from './local-sign-in'
import { enrollmentRoot } from '../shared/email-enrollment'
import { createEnrollment } from './email-enrollment.ts'
import { emailTrialTokens } from './email-trial'
import { enrollmentPage } from './email-enrollment-page'
import { explorerPasskeyPlugin, handlePasskey } from './explorer-passkeys'
import { passkeyFreshSeconds, passkeyRoot } from '../shared/passkeys'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

interface IdentityConfig {
  issuer?: string
  clientId?: string
  secret?: string
  emailVerificationOriginTrials?: unknown
  allowedEmails?: unknown
  /**
   * Exact addresses of the owner accounts of an OIDC install. Only an owner can change the hook script text setting (`app/server/hooks.ts`).
   * - An account is an owner when the email that its sign-in verified is on this list ({@link SignIn}). Lowercase compare, like `allowedEmails`.
   * - Missing or empty: no owner. An invalid entry stops the start. The local mode uses `localOwner()` and never reads this list.
   */
  ownerEmails?: unknown
  googleMigrationOwners?: unknown
  googleOneTapClientId?: unknown
  additionalProviders?: unknown
  /**
   * One owner account with a password and optional passkeys. No outside sign-in provider.
   * - The default of a local install. `explorer/server.mjs` sets it when no OIDC setting exists.
   * - Permits plain HTTP only for loopback origins ({@link isLoopbackHttpOrigin}).
   * @see {@link localPasswordPage} for the pages and `./intellagents up` for the setup link.
   */
  localPassword?: boolean
  origins: string[]
  directory: string
}

/** The sign-in method that admits an account, and the email that this method verified. */
interface SignIn {
  provider: string
  /**
   * The lowercase email claim of the stored OIDC token ({@link ownerClaimEmail}), or the saved address of email setup or Google One Tap.
   * - Undefined for the local password and for a token with no exact email claim. A display name never goes here.
   */
  email: string | undefined
}

/**
 * The email claim in the form that the owner check compares, or undefined.
 * - Only an exact address counts, as in `ownerEmails`. A Tailscale login name such as `name@github` is not one.
 * - Sign-in does not use this function: the `allowedEmails` check in {@link identityClaims} stays as it is.
 */
function ownerClaimEmail(email: string | undefined): string | undefined {
  return email !== undefined && z.email().safeParse(email).success ? email.toLowerCase() : undefined
}

function signingKey(directory: string) {
  const file = join(directory, 'intelligents-auth.key')
  const temp = mkdtempSync(join(directory, '.auth-key-'))
  try {
    // Publish a complete key atomically. Concurrent starts must use the same winning key.
    const candidate = join(temp, 'key')
    writeFileSync(candidate, randomBytes(32), { mode: 0o600 })
    try {
      linkSync(candidate, file)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  const key = readFileSync(file)
  if (key.length !== 32) throw new Error('Check the intellagents session signing key.')
  return key
}

const profile = z.object({
  iss: z.string(),
  sub: z.string().min(1),
  exp: z.number(),
  aud: z.union([z.string(), z.array(z.string()).min(1)]),
  azp: z.string().optional(),
  email: z.string().optional(),
  preferred_username: z.string().optional(),
  email_verified: z.union([z.literal(true), z.literal('true')]).optional(),
})

const providerSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  issuer: z.url({ protocol: /^https$/ }),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
})
type Provider = z.infer<typeof providerSchema>
const callbackPath = (id: string) => (id === 'tailscale' ? '/auth/callback' : '/auth/callback/' + id)

// The callback supplies a token that Better Auth verified. Later checks read that same token
// from the private account table. Neither path reads identity from request headers or UserInfo.
function identityClaims(token: unknown, provider: Provider, emails: ReadonlySet<string> | undefined) {
  if (typeof token !== 'string') return
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1] || !parts[2]) return
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return
  }
  const parsed = profile.safeParse(raw)
  if (!parsed.success) return
  const claims = parsed.data
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== provider.issuer || !audiences.includes(provider.client_id)) return
  if ((claims.azp !== undefined || audiences.length > 1) && claims.azp !== provider.client_id) return
  if (emails && (!claims.email || !emails.has(claims.email.toLowerCase()))) return
  if (provider.id === 'google' && !claims.email_verified) {
    // A dedicated Access SaaS client can attest its Google email without this optional claim.
    const issuer = new URL(provider.issuer)
    if (
      !issuer.hostname.endsWith('.cloudflareaccess.com') ||
      issuer.pathname !== '/cdn-cgi/access/sso/oidc/' + provider.client_id
    )
      return
  }
  return claims
}

function providerConfig(entry: Provider, origin: string, emails: ReadonlySet<string> | undefined): GenericOAuthConfig {
  const { issuer, id: providerId, client_id: clientId, client_secret: secret } = entry
  return {
    providerId,
    clientId,
    clientSecret: secret,
    discoveryUrl: issuer + '/.well-known/openid-configuration',
    requireIdTokenVerification: true,
    redirectURI: origin + callbackPath(providerId),
    scopes: ['openid', 'email', 'profile'],
    pkce: true,
    authentication: providerId === 'google' ? 'basic' : 'post',
    disableProviderLogout: true,
    async getUserInfo(tokens) {
      const claims = identityClaims(tokens.idToken, entry, emails)
      if (!claims || claims.exp <= Date.now() / 1000) return null
      return { ...claims, emailVerified: false }
    },
    accountSubject({ profile }) {
      return JSON.stringify([issuer, profile.sub])
    },
    mapProfileToUser(raw) {
      // Better Auth requires a unique local email. The provider email is only a display label.
      const address = createHash('sha256')
        .update(JSON.stringify([issuer, raw.sub]))
        .digest('hex')
      return {
        email: address + '@users.invalid',
        emailVerified: false,
        name: String(raw.email || raw.preferred_username || raw.sub),
      }
    },
    overrideUserInfo: true,
  }
}

export async function createIdentity({
  issuer,
  clientId,
  secret,
  allowedEmails,
  ownerEmails,
  emailVerificationOriginTrials,
  googleOneTapClientId,
  googleMigrationOwners,
  additionalProviders = [],
  localPassword = false,
  origins,
  directory,
}: IdentityConfig) {
  const legacy =
    issuer !== undefined || clientId !== undefined || secret !== undefined
      ? [{ id: 'tailscale', issuer, client_id: clientId, client_secret: secret }]
      : []
  const records = Array.isArray(additionalProviders) ? [...legacy, ...additionalProviders] : null
  const directClient = googleClient.optional().parse(googleOneTapClientId)
  const parsed = z
    .array(providerSchema)
    .min(directClient || localPassword ? 0 : 1)
    .safeParse(records)
  if (!parsed.success || !origins.length) throw new Error('Check the intellagents OIDC configuration.')
  const providers = parsed.data.sort((a, b) => Number(b.id === 'google') - Number(a.id === 'google'))
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  if (byId.size !== providers.length) throw new Error('Each sign-in provider needs its own ID.')
  const addresses = z.array(z.string().trim().pipe(z.email())).min(1).optional().safeParse(allowedEmails)
  if (!addresses.success || ((directClient || byId.has('google')) && !addresses.data)) {
    throw new Error('Set allowedEmails to a nonempty list of exact email addresses in the OIDC client file.')
  }
  const emails = addresses.data && new Set(addresses.data.map((address) => address.toLowerCase()))
  const ownerList = z.array(z.string().trim().pipe(z.email())).optional().safeParse(ownerEmails)
  if (!ownerList.success) throw new Error('Set ownerEmails to a list of exact email addresses in the OIDC client file.')
  const ownerAddresses: ReadonlySet<string> = new Set((ownerList.data ?? []).map((address) => address.toLowerCase()))
  for (const origin of origins) {
    const local = localPassword && isLoopbackHttpOrigin(origin)
    if (new URL(origin).origin !== origin || (!origin.startsWith('https://') && !local))
      throw new Error('Configure exact HTTPS origins for intellagents, or http://localhost:PORT for a local install.')
  }

  const trials = emailTrialTokens(emailVerificationOriginTrials, origins)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const key = signingKey(directory)
  const file = join(directory, 'intelligents-auth.sqlite')
  const db = new DatabaseSync(file)
  chmodSync(file, 0o600)
  function options(origin: string, oidcProviders = providers) {
    const sessionSecret = createHmac('sha256', key).update(origin).digest('base64url')
    const secure = origin.startsWith('https://')
    return {
      appName: 'intellagents',
      baseURL: origin,
      basePath: '/auth',
      trustedOrigins: [origin],
      database: db,
      secret: sessionSecret,
      telemetry: { enabled: false },
      logger: { disabled: true },
      rateLimit: { enabled: true, storage: 'database', customRules: { '/passkey/*': { window: 60, max: 20 } } },
      ...(localPassword && {
        emailAndPassword: {
          enabled: true,
          minPasswordLength: localPasswordLimits.min,
          maxPasswordLength: localPasswordLimits.max,
          autoSignIn: true,
        },
      }),
      session: {
        freshAge: passkeyFreshSeconds,
        // A local install has one owner on one computer: keep the session 30 days and renew it daily.
        expiresIn: localPassword ? 30 * 24 * 3600 : 8 * 3600,
        disableSessionRefresh: !localPassword,
        updateAge: 24 * 3600,
        cookieCache: { enabled: false },
        additionalFields: { signInMethod: { type: 'string', required: false, input: false } },
      },
      databaseHooks: {
        session: {
          create: {
            async before(session, ctx) {
              const method =
                ctx?.path === '/one-tap/callback'
                  ? 'google-one-tap'
                  : ctx?.path === '/passkey/verify-authentication'
                    ? 'passkey'
                    : localPassword && (ctx?.path === '/sign-in/email' || ctx?.path === '/sign-up/email')
                      ? 'password'
                      : ctx?.params?.id
              if (
                method &&
                (method === 'passkey' || method === 'google-one-tap' || method === 'password' || byId.has(method))
              )
                return { data: { ...session, signInMethod: method } }
            },
          },
        },
      },
      account: { accountLinking: { enabled: false }, encryptOAuthTokens: true, storeStateStrategy: 'database' },
      advanced: {
        // Supply the __Host- prefix ourselves. Better Auth otherwise prepends __Secure-.
        // A local install on http://localhost cannot set a Secure cookie in every browser, so it uses a plain name.
        useSecureCookies: false,
        defaultCookieAttributes: { secure, httpOnly: true, sameSite: 'lax', path: '/' },
        cookiePrefix: authCookiePrefix(origin),
      },
      plugins: [
        oneTap({ clientId: directClient, disableSignup: true }),
        explorerPasskeyPlugin(origin, (id) => isPermittedUser(id)),
        genericOAuth({ config: oidcProviders.map((entry) => providerConfig(entry, origin, emails)) }),
      ],
    } satisfies BetterAuthOptions
  }
  const primary = origins[0]!
  for (const origin of origins) await (await getMigrations(options(origin))).runMigrations()
  const owners = googleOwners(
    db,
    new Map(Object.entries(z.record(z.email(), z.string().min(1)).parse(googleMigrationOwners ?? {}))),
  )
  const apps = new Map(origins.map((origin) => [origin, betterAuth(options(origin))]))
  // A Google broker and Google One Tap use the same provider ID in Better Auth.
  // Keep the broker's profile lookup out of the native Google callback.
  const nativeApps =
    directClient && byId.has('google')
      ? new Map(origins.map((origin) => [origin, betterAuth(options(origin, []))]))
      : apps
  const googleChoice = directClient ? 'one-tap' : byId.has('google')
  const enrollment = createEnrollment(file, origins, trials, emails, googleChoice)
  const storedAccount = db.prepare(
    "SELECT providerId, accountId, idToken FROM account a WHERE userId = ? AND NOT EXISTS (SELECT 1 FROM google_prompt_owner g WHERE g.userId=a.userId AND g.subject=a.accountId AND a.providerId='google')",
  )
  /**
   * The own sign-in of an account: email setup, the local password or an OIDC provider.
   * - Undefined when none admits it, so `permittedSignIn` falls back to Google One Tap.
   */
  function originalSignIn(userId: string): SignIn | undefined {
    // Account linking is disabled. Refuse ambiguous ownership if an imported database has multiple rows.
    const rows = storedAccount.all(userId)
    const emailAllowed = enrollment.ownerAllowed(userId)
    if (emailAllowed !== undefined)
      return emailAllowed && !rows.length ? { provider: 'passkey', email: enrollment.verifiedEmail(userId) } : undefined
    if (rows.length !== 1) return
    const row = rows[0]!
    if (localPassword && row.providerId === 'credential')
      return localOwner() === userId ? { provider: 'password', email: undefined } : undefined
    const provider = typeof row.providerId === 'string' && byId.get(row.providerId)
    if (!provider) return
    const claims = identityClaims(row.idToken, provider, emails)
    if (claims && row.accountId === JSON.stringify([provider.issuer, claims.sub]))
      return { provider: provider.id, email: ownerClaimEmail(claims.email) }
  }
  function oneTapSignIn(userId: string): SignIn | undefined {
    const email = owners.verifiedEmail(userId, directClient, emails)
    return email === undefined ? undefined : { provider: 'google-one-tap', email }
  }
  function permittedSignIn(userId: string): SignIn | undefined {
    return originalSignIn(userId) ?? oneTapSignIn(userId)
  }
  function permittedProvider(userId: string) {
    return permittedSignIn(userId)?.provider
  }
  function isPermittedUser(userId: string): boolean {
    return permittedProvider(userId) !== undefined
  }
  const ownerQuery = db.prepare("SELECT userId FROM account WHERE providerId = 'credential' ORDER BY createdAt LIMIT 2")
  /**
   * The local owner's user ID, or undefined before setup.
   * - Exactly one password account may exist. A second row means a copied or damaged file, so nobody is the owner.
   */
  function localOwner(): string | undefined {
    if (!localPassword) return
    const rows = ownerQuery.all()
    return rows.length === 1 && typeof rows[0]!.userId === 'string' ? rows[0]!.userId : undefined
  }
  if (localPassword && !localOwner()) ensureSetupToken(directory)
  const attempts = createAttemptLimiter()
  /** One setup or reset at a time. The owner check and the account write must not interleave. */
  let setupBusy = false
  function requestOrigin(req: IncomingMessage) {
    // Caddy rewrites Host. Vite selects one registered callback with this header.
    // Neither value proves identity. Each site's session requires its own signature.
    // A local install: the browser's Host selects http://localhost:PORT or http://127.0.0.1:PORT.
    // OrbStack ends HTTPS for https://app.<project>.orb.local and sends X-Forwarded-Proto: https.
    // The result must still be a configured origin, so the header selects one and grants nothing.
    const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https://' : 'http://'
    const origin = req.headers['x-explorer-origin'] ?? (localPassword ? scheme + req.headers.host : primary)
    return typeof origin === 'string' && apps.has(origin) ? origin : undefined
  }
  return {
    close: () => {
      enrollment.close()
      db.close()
    },
    requestOrigin,
    isPermittedUser,
    permitsAccount: isPermittedUser,
    /**
     * True only for an owner account of this install.
     * - Local mode: the one password account ({@link localOwner}). False before setup and when the file has more than one.
     * - OIDC mode: the email of the sign-in that admits the account ({@link permittedSignIn}) is on `ownerEmails`. No list: false.
     * - An account with two sign-in methods (a One Tap link and an OIDC broker account) is judged by the first one that admits it.
     * - Sync: `explorer/lib/app.mjs` compares the result with `true`, so a Promise gives false.
     */
    isOwner(userId: string): boolean {
      if (typeof userId !== 'string' || userId === '') return false
      if (localPassword) return localOwner() === userId
      const email = permittedSignIn(userId)?.email
      return email !== undefined && ownerAddresses.has(email)
    },
    async account(req: IncomingMessage) {
      const origin = requestOrigin(req)
      if (!origin || !req.headers.cookie) return
      const session = await apps.get(origin)!.api.getSession({ headers: { cookie: req.headers.cookie } })
      if (!session) return
      const method = session.session.signInMethod
      const provider =
        method === 'passkey'
          ? permittedProvider(session.user.id)
          : method === 'google-one-tap'
            ? owners.allowed(session.user.id, directClient, emails)
              ? method
              : undefined
            : originalSignIn(session.user.id)?.provider
      if (provider === 'passkey' && session.session.signInMethod !== 'passkey') return
      const mayConnectGoogle =
        directClient && provider === 'google' && !owners.allowed(session.user.id, directClient, emails)
      if (provider)
        return {
          ...(mayConnectGoogle ? { mayConnectGoogle: true } : {}),
          id: session.user.id,
          username: session.user.name,
          signInMethod: session.session.signInMethod || provider,
        }
    },
    async handle(req: IncomingMessage, res: ServerResponse, path: string, readBody: () => Promise<unknown>) {
      const origin = requestOrigin(req)
      res.setHeader('Cache-Control', 'no-store')
      const caller = req.headers.origin
      if (!origin || (caller && caller !== origin)) {
        res.writeHead(403).end('Use the intellagents site address.')
        return
      }
      const app = apps.get(origin)!
      const headers = new Headers({ cookie: req.headers.cookie ?? '', origin })
      const url = new URL(req.url ?? '/', origin)
      if (url.origin !== origin) {
        res.writeHead(403).end()
        return
      }
      const returnPath = localReturnPath(url.searchParams.get('return'), origin)
      if (localPassword && path === localFormScriptPath && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(localFormScript)
        return
      }
      if (localPassword && path === '/auth/login') {
        const owner = localOwner()
        const token = readSetupToken(directory)
        if (req.method === 'GET') {
          const offered = url.searchParams.get('setup')
          if (sameToken(offered, token))
            return localPasswordPage(res, { step: LocalStep.Choose, returnPath, token: offered!, reset: !!owner })
          if (offered !== null)
            return localPasswordPage(res, {
              step: owner ? LocalStep.SignIn : LocalStep.NeedLink,
              returnPath,
              status: 403,
              message: 'This setup link is no longer valid.',
            })
          return localPasswordPage(res, { step: owner ? LocalStep.SignIn : LocalStep.NeedLink, returnPath })
        }
        if (req.method !== 'POST') return void res.writeHead(405).end()
        if (caller !== origin) return void res.writeHead(403).end('Sign in from the intellagents site address.')
        const peer = req.socket.remoteAddress || 'local'
        if (!attempts.allowed(peer))
          return localPasswordPage(res, {
            step: owner ? LocalStep.SignIn : LocalStep.NeedLink,
            returnPath,
            status: 429,
            message: 'Too many attempts. Wait five minutes and try again.',
          })
        const form = await readForm(req)
        if (!form) return void res.writeHead(400).end('Send the sign-in form.')
        const password = form.get('password') ?? ''
        const offered = form.get('setup')
        let response: Response
        if (offered !== null) {
          if (!sameToken(offered, token)) {
            attempts.fail(peer)
            return localPasswordPage(res, {
              step: owner ? LocalStep.SignIn : LocalStep.NeedLink,
              returnPath,
              status: 403,
              message: 'This setup link is no longer valid.',
            })
          }
          const problem =
            password.length < localPasswordLimits.min
              ? `Use ${localPasswordLimits.min} or more characters.`
              : password.length > localPasswordLimits.max
                ? `Use ${localPasswordLimits.max} or fewer characters.`
                : undefined
          if (problem)
            return localPasswordPage(res, {
              step: LocalStep.Choose,
              returnPath,
              token: offered,
              reset: !!owner,
              status: 400,
              fieldError: problem,
            })
          if (setupBusy) return void res.writeHead(409).end('Setup is already running. Reload the page.')
          setupBusy = true
          try {
            const current = localOwner()
            if (current) {
              const context = await app.$context
              await context.internalAdapter.updatePassword(current, await context.password.hash(password))
              await context.internalAdapter.deleteUserSessions(current)
              response = await app.api.signInEmail({
                body: { email: localOwnerEmail, password },
                headers,
                asResponse: true,
              })
            } else {
              response = await app.api.signUpEmail({
                body: { email: localOwnerEmail, password, name: 'Owner' },
                headers,
                asResponse: true,
              })
            }
            if (response.ok) clearSetupToken(directory)
          } finally {
            setupBusy = false
          }
        } else {
          response = await app.api.signInEmail({
            body: { email: localOwnerEmail, password },
            headers,
            asResponse: true,
          })
        }
        if (!response.ok || !localOwner()) {
          attempts.fail(peer)
          return localPasswordPage(res, {
            step: owner ? LocalStep.SignIn : LocalStep.NeedLink,
            returnPath,
            status: 401,
            ...(owner ? { fieldError: 'The password is not correct.' } : { message: 'The password is not correct.' }),
          })
        }
        attempts.clear(peer)
        res.setHeader('Set-Cookie', response.headers.getSetCookie())
        return void res.writeHead(303, { Location: returnPath }).end()
      }
      const cookie = googlePromptCookie(url.port)
      const googleAttempts = 'google-one-tap:' + origin
      if (path === googlePromptScript && req.method === 'GET' && directClient) {
        res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(googleScript)
        return
      }
      if (path === googlePromptFinish && req.method === 'POST' && directClient) {
        const reply = (status: number, data: object) =>
          res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
        if (!samePasskeyOrigin(origin, caller, req.headers['sec-fetch-site']?.toString()))
          return reply(403, { error: 'Sign in from this site.' })
        const browser = req.headers.cookie
          ?.split(/;\s*/)
          .find((value) => value.startsWith(cookie + '='))
          ?.slice(cookie.length + 1)
        const attempt = browser && enrollment.attempts.attempt(browser, googleAttempts, true, true)
        if (!attempt) return reply(401, { error: 'This sign-in request expired. Reload this page to try again.' })
        const parsed = z.strictObject({ idToken: z.string().min(1).max(16384) }).safeParse(await readBody())
        if (!parsed.success)
          return reply(400, { error: 'Google did not send a credential. Reload this page to try again.' })
        let link
        if (attempt.email) {
          const session = await app.api.getSession({ headers })
          if (
            !session ||
            session.user.id !== attempt.email ||
            session.session.signInMethod !== 'google' ||
            permittedProvider(session.user.id) !== 'google' ||
            Date.now() - session.session.createdAt.getTime() > passkeyFreshSeconds * 1000
          )
            return reply(403, {
              error: 'Sign in through Cloudflare Access again, then connect Google One Tap from Settings.',
            })
          link = { owner: session.user.id, email: session.user.name.toLowerCase() }
        }
        try {
          await verifyGoogleOwner(directClient, emails, owners.identify, parsed.data.idToken, attempt.challenge, link)
        } catch (error) {
          const conflict = error instanceof Error && 'status' in error && error.status === 'CONFLICT'
          return reply(conflict ? 409 : 403, {
            error: conflict
              ? 'This Google account already uses another sign-in method.'
              : 'Google could not verify this sign-in.',
          })
        }
        const verified = await nativeApps
          .get(origin)!
          .api.oneTapCallback({ headers, body: { idToken: parsed.data.idToken }, asResponse: true })
        if (!verified.ok) {
          const error =
            verified.status === 409
              ? 'Google verified your address. This account already uses another sign-in method.'
              : 'Google could not verify this sign-in. Use your invited address or choose another method.'
          return reply(verified.status, { error })
        }
        res.setHeader('Set-Cookie', [
          ...verified.headers.getSetCookie(),
          cookie + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
        ])
        return reply(200, { next: attempt.returnPath })
      }
      if (
        directClient &&
        req.method === 'GET' &&
        (path === googlePromptPath || (path === '/auth/login' && !url.searchParams.has('provider')))
      ) {
        let owner = ''
        const connect = path === googlePromptPath && url.searchParams.get('connect') === '1'
        if (connect) {
          const session = await app.api.getSession({ headers })
          if (
            !session ||
            session.session.signInMethod !== 'google' ||
            permittedProvider(session.user.id) !== 'google' ||
            Date.now() - session.session.createdAt.getTime() > passkeyFreshSeconds * 1000
          ) {
            res.writeHead(302, { Location: '/auth/login?provider=google&return=%2Fsettings' }).end()
            return
          }
          owner = session.user.id
        }
        if (!enrollment.attempts.rate(googleAttempts, req.socket.remoteAddress || 'local'))
          return signInPage(res, providers, returnPath, false, enrollment.enabled(origin))
        const attempt = enrollment.attempts.start(googleAttempts, connect ? '/settings' : returnPath, owner)
        res.setHeader(
          'Set-Cookie',
          cookie + '=' + attempt.browser + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300',
        )
        return signInPage(res, providers, returnPath, false, enrollment.enabled(origin), {
          client: directClient,
          challenge: attempt.challenge,
          connect,
        })
      }
      if (path.startsWith(enrollmentRoot)) {
        try {
          return await enrollment.handle(req, res, url, readBody)
        } catch (error) {
          // Another process can hold SQLite's write lock during a provider callback.
          if (!(error instanceof Error && 'errcode' in error && error.errcode === 5)) throw error
          res.setHeader('Retry-After', '1')
          return enrollmentPage(
            res,
            {
              step: 'fallback',
              status: 503,
              title: 'Setup is busy',
              message: 'Try your saved passkey or start setup again in a moment.',
              retry: true,
            },
            returnPath,
            googleChoice,
          )
        }
      }
      if (path.startsWith(passkeyRoot))
        return handlePasskey(req, res, url, app, permittedProvider, enrollment.userHandle, readBody)
      let response: Response
      if (path === '/auth/login' && req.method === 'GET') {
        const returnPath = localReturnPath(url.searchParams.get('return'), origin)
        const providerId = url.searchParams.get('provider')
        if (providerId === null) return signInPage(res, providers, returnPath, false, enrollment.enabled(origin))
        const selected = byId.get(providerId)
        if (!selected) {
          res.writeHead(404).end('Unknown sign-in provider.')
          return
        }
        const errorURL = new URL('/auth/error', origin)
        errorURL.searchParams.set('return', returnPath)
        response = await app.api.signInSocial({
          body: { provider: selected.id, callbackURL: origin + returnPath, errorCallbackURL: errorURL.href },
          headers,
          asResponse: true,
        })
        if (response.ok) {
          const result = z.object({ url: z.string().url() }).parse(await response.json())
          // Better Auth builds this address from the configured issuer's discovery document.
          if (new URL(result.url).protocol !== 'https:') throw new Error('The sign-in provider requires HTTPS.')
          res.setHeader('Set-Cookie', response.headers.getSetCookie())
          res.writeHead(302, { Location: result.url }).end()
          return
        }
      } else if (path.startsWith('/auth/callback') && req.method === 'GET') {
        const selected = providers.find((p) => callbackPath(p.id) === path)
        if (!selected) {
          res.writeHead(404).end('Unknown sign-in provider.')
          return
        }
        response = await app.handler(new Request(origin + '/auth/callback/' + selected.id + url.search, { headers }))
        const location = response.headers.get('location')
        if (location) {
          const next = new URL(location, origin)
          if (
            selected.id === 'tailscale' &&
            next.origin === origin &&
            next.pathname === '/auth/error' &&
            next.searchParams.get('error') === 'access_denied' &&
            next.searchParams.get('error_description') === "tagged node doesn't have a user identity"
          ) {
            return signInPage(
              res,
              providers,
              localReturnPath(next.searchParams.get('return'), origin),
              true,
              enrollment.enabled(origin),
            )
          }
          if (selected.id === 'google' && next.origin === origin && next.pathname === '/auth/error') {
            return enrollmentPage(
              res,
              {
                step: 'fallback',
                status: 401,
                title: 'Google sign-in did not finish',
                message:
                  'If you set up your account with a Gmail address and a passkey, sign in with that passkey. Otherwise, try Google again.',
              },
              localReturnPath(next.searchParams.get('return'), origin),
              googleChoice,
            )
          }
          if (next.origin === origin && !next.pathname.startsWith('/auth/')) {
            res.setHeader('Set-Cookie', response.headers.getSetCookie())
            res.writeHead(303, { Location: localReturnPath(next.pathname + next.search + next.hash, origin) }).end()
            return
          }
        }
      } else if (path === '/auth/logout' && req.method === 'POST') {
        if (req.headers.origin !== origin) {
          res.writeHead(403).end('Sign out from the same site.')
          return
        }
        response = await app.api.signOut({ headers, asResponse: true })
        if (response.ok) {
          res.setHeader('Set-Cookie', response.headers.getSetCookie())
          res.writeHead(204).end()
          return
        }
      } else {
        res.writeHead(405).end()
        return
      }
      if (path === '/auth/logout') {
        res.writeHead(401).end('Sign-out failed. Open Settings and try again.')
        return
      }
      res
        .writeHead(path === '/auth/login' ? 503 : 401)
        .end('Sign-in failed. Open Settings again to start a new sign-in.')
    },
  }
}
