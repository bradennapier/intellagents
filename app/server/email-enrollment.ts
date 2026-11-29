/** @packageDocumentation Verify the Gmail proof and enroll one passkey without issuing a private session. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { generateRegistrationOptions, verifyRegistrationResponse } from '@simplewebauthn/server'
import { z } from 'zod'
import { enrollmentCookie, enrollmentRoutes } from '../shared/email-enrollment'
import { samePasskeyOrigin } from '../shared/passkeys'
import { localReturnPath } from './explorer-sign-in'
import { enrollmentPage } from './email-enrollment-page'
import { activeEmailTrialToken, type EmailTrial } from './email-trial'
import { enrollmentStore, setupSeconds, signupHandle } from './email-enrollment-store'
import { verifyEmailProof } from './email-verification-proof'
import script from './email-enrollment-client.js?raw'

const registration = z.strictObject({
  response: z.object({
    id: z.base64url().min(1).max(1364),
    rawId: z.base64url().min(1).max(1364),
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: z.base64url().min(1),
      attestationObject: z.base64url().min(1),
      transports: z
        .array(z.enum(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']))
        .max(8)
        .default([]),
    }),
    clientExtensionResults: z.object({}),
  }),
})

async function readProofForm(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded')
    return { status: 415 } as const
  const limit = 32 * 1024
  if (Number(req.headers['content-length']) > limit) return { status: 413 } as const
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) return { status: 413 } as const
    chunks.push(chunk)
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  const email = form.get('email')
  const evt = form.get('evt')
  if (form.size !== 2 || !email || email.length > 254 || !evt || evt.length > 16 * 1024) return { status: 400 } as const
  return { status: 200, email, evt } as const
}

export function createEnrollment(
  file: string,
  origins: readonly string[],
  trials: ReadonlyMap<string, EmailTrial>,
  emails: ReadonlySet<string> | undefined,
  google: boolean | 'one-tap',
) {
  const store = enrollmentStore(file, origins)
  const invited = new Set([...(emails ?? [])].filter((email) => email.endsWith('@gmail.com')))
  const tokenFor = (origin: string) => (invited.size ? activeEmailTrialToken(trials, origin) : undefined)
  return {
    userHandle: store.userHandle,
    attempts: { start: store.start, attempt: store.attempt, rate: store.rate },
    close: store.close,
    enabled: (origin: string) => Boolean(tokenFor(origin)),
    ownerAllowed(userId: string) {
      const address = store.ownerEmail(userId)
      return address === undefined ? undefined : invited.has(address)
    },
    /**
     * The address that email setup verified for this account, while `allowedEmails` still invites it.
     * - Undefined otherwise. The owner check (`explorer-identity.ts` `isOwner`) compares it with `ownerEmails`.
     */
    verifiedEmail(userId: string): string | undefined {
      const address = store.ownerEmail(userId)
      return address !== undefined && invited.has(address) ? address : undefined
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL, readJson: () => Promise<unknown>) {
      const { origin, pathname: path } = url
      const token = tokenFor(origin)
      const next = localReturnPath(url.searchParams.get('return'), origin)
      const fail = (status: number, error: string) =>
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }))
      const fallback = (status: number, returnPath: string, message: string, retry = false) =>
        enrollmentPage(
          res,
          { step: 'fallback', status, title: 'Choose how to continue', message, retry },
          returnPath,
          google,
        )
      const existing =
        'If you already have an account, sign in with your usual method. After email setup, use your saved passkey.'
      const restart = 'Setup expired or finished in another tab. Use your saved passkey or start setup again.'
      if (!token) return fallback(404, next, 'Email setup is unavailable on this site. Choose a sign-in method below.')
      if (req.headers.authorization !== undefined) return fail(403, 'Open setup in your browser.')
      if (path === enrollmentRoutes.script && req.method === 'GET')
        return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(script)
      const form = path === enrollmentRoutes.email
      const page = path === enrollmentRoutes.passkey
      const options = path === enrollmentRoutes.options
      const save = path === enrollmentRoutes.save
      if (!form && !page && !options && !save) return fail(404, 'Unknown setup request.')
      if (req.method === 'POST') {
        if (!samePasskeyOrigin(origin, req.headers.origin, req.headers['sec-fetch-site']))
          return fail(403, 'Start setup on this site.')
        if (page) return fail(405, 'Open the passkey setup page.')
      } else if (req.method !== 'GET' || (!form && !page)) return fail(405, 'Use the setup form on this site.')
      if (!store.rate(origin, req.socket.remoteAddress || 'unknown')) {
        res.setHeader('Retry-After', '60')
        return form || page
          ? fallback(429, next, 'Too many attempts. Wait a minute before starting setup again.', true)
          : fail(429, 'Too many attempts. Wait a minute and try again.')
      }
      const name = enrollmentCookie(url.port)
      const setCookie = (value: string, seconds: number) =>
        res.setHeader(
          'Set-Cookie',
          name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + seconds,
        )
      const rawCookie =
        (req.headers.cookie || '')
          .split(/;\s*/)
          .find((item) => item.startsWith(name + '='))
          ?.slice(name.length + 1) || ''
      const browser = /^[\w-]{43}$/.test(rawCookie) ? rawCookie : ''
      function showForm(returnPath: string, retry = false) {
        const attempt = store.start(origin, returnPath, null)
        setCookie(attempt.browser, setupSeconds)
        return enrollmentPage(
          res,
          { step: 'email', nonce: attempt.challenge, trial: token!, retry },
          returnPath,
          google,
        )
      }
      if (form && req.method === 'GET') return showForm(next)
      if (form) {
        // Claim the nonce before awaiting verification. A second worker cannot verify the same attempt.
        const attempt = store.attempt(browser, origin, false, true)
        if (!attempt) return fallback(409, next, restart, true)
        const input = await readProofForm(req)
        if (input.status === 413) {
          res.setHeader('Connection', 'close')
          res.once('finish', () => req.destroy())
        }
        if (input.status === 400) return showForm(attempt.returnPath, true)
        if (input.status !== 200)
          return fallback(
            input.status,
            attempt.returnPath,
            'Chrome did not send an email verification. To try again, use a Chrome profile signed in to Gmail, choose your address from the suggestions, and wait for Chrome to confirm it before you continue.',
            true,
          )
        let email: string
        try {
          email = await verifyEmailProof({
            email: input.email,
            evt: input.evt,
            expectedOrigin: origin,
            expectedNonce: attempt.challenge,
            allowedEmails: invited,
          })
        } catch {
          return fallback(
            403,
            attempt.returnPath,
            'We could not verify an invited Gmail address. Choose a sign-in method below.',
            true,
          )
        }
        if (Date.now() >= attempt.expires) return fallback(409, attempt.returnPath, restart, true)
        if (email !== input.email.toLowerCase() || !invited.has(email))
          return fallback(403, attempt.returnPath, 'Use the Gmail address on your invitation.')
        if (store.unavailable(email)) {
          return enrollmentPage(
            res,
            {
              step: 'fallback',
              status: 200,
              title: 'Gmail address verified',
              message:
                'You already have an intellagents account. Sign in with your usual method to keep your settings. You can add a passkey in Settings.',
            },
            attempt.returnPath,
            google,
          )
        }
        const setup = store.start(origin, attempt.returnPath, email)
        setCookie(setup.browser, setupSeconds)
        return res
          .writeHead(303, { Location: enrollmentRoutes.passkey + '?return=' + encodeURIComponent(attempt.returnPath) })
          .end()
      }
      const setup = store.attempt(browser, origin, true, save)
      if (!setup?.email || !invited.has(setup.email))
        return page ? fallback(409, next, restart, true) : fail(409, restart)
      if (page) return enrollmentPage(res, { step: 'passkey', email: setup.email }, setup.returnPath, google)
      const body = await readJson()
      if (options) {
        if (!z.strictObject({}).safeParse(body).success) return fail(400, 'Start setup again.')
        const result = await generateRegistrationOptions({
          rpID: url.hostname,
          rpName: 'intellagents',
          userName: setup.email,
          userDisplayName: setup.email,
          userID: signupHandle(setup.challenge),
          challenge: Buffer.from(setup.challenge, 'base64url'),
          authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        })
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
      }
      const data = registration.safeParse(body)
      if (!data.success) return fail(400, 'Your device returned incomplete passkey details. Start setup again.')
      const proof = await verifyRegistrationResponse({
        response: data.data.response,
        expectedOrigin: origin,
        expectedRPID: url.hostname,
        expectedChallenge: setup.challenge,
        requireUserVerification: true,
        requireUserPresence: true,
      }).catch(() => null)
      if (!proof?.verified) return fail(400, 'We could not verify the passkey. Start setup again.')
      if (Date.now() >= setup.expires) return fail(409, restart)
      if (
        !store.publish(
          origin,
          setup.email,
          setup.challenge,
          proof.registrationInfo,
          data.data.response.response.transports,
        )
      )
        return fail(409, existing)
      setCookie('', 0)
      return res.writeHead(204).end()
    },
  }
}
