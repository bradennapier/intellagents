/** Verify Chrome email proofs for enrollment with an approved Gmail address. @packageDocumentation */
import { createHash } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { createLocalJWKSet, decodeProtectedHeader, errors, jwtVerify } from 'jose'
import { z } from 'zod'

const gmail = {
  delegation: '_email-verification.gmail.com',
  issuer: 'https://accounts.google.com',
  metadata: 'https://accounts.google.com/.well-known/email-verification',
  keys: 'https://verifiablecredentials-pa.googleapis.com/.well-known/vc-public-jwks',
} as const

const algorithm = z.enum(['Ed25519', 'EdDSA'])
const issuerHeader = z.object({ typ: z.literal('evt+jwt'), alg: algorithm, kid: z.string().min(1).optional() })
const bindingHeader = z.object({ typ: z.literal('kb+jwt'), alg: algorithm })
const metadata = z.object({
  issuer: z.literal(gmail.issuer),
  jwks_uri: z.literal(gmail.keys),
  issuance_endpoint: z.url({ protocol: /^https$/ }),
  signing_alg_values_supported: z.array(z.string()).default(['Ed25519']),
})
const keySet = z.object({
  keys: z
    .array(z.looseObject({ kty: z.string() }))
    .min(1)
    .max(16),
})
const holderKey = z.object({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.base64url().length(43),
  alg: algorithm,
  d: z.never().optional(),
  use: z.literal('sig').optional(),
  key_ops: z.tuple([z.literal('verify')]).optional(),
})
const gmailAddress = z
  .email()
  .max(254)
  .regex(/^[\x21-\x7e]+$/)
const issuerClaims = z.object({
  email: gmailAddress,
  email_verified: z.literal(true),
  cnf: z.object({ jwk: holderKey }),
  is_private_email: z.literal(false).optional(),
})
const dates = z.object({ iat: z.number(), exp: z.number().optional(), nbf: z.number().optional() })
const resolver = new Resolver({ timeout: 2000, tries: 2 })

export interface EmailVerificationProof {
  email: string
  evt: string
  expectedOrigin: string
  expectedNonce: string
  allowedEmails: ReadonlySet<string>
}

function invalid(): never {
  throw new Error('Email verification failed.')
}

async function readPublicJson(url: typeof gmail.metadata | typeof gmail.keys): Promise<unknown> {
  const response = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(5000),
  })
  if (response.status !== 200) invalid()
  return response.json()
}

async function discoverGmail() {
  const records = await resolver.resolveTxt(gmail.delegation)
  if (records.length !== 1 || records[0]?.join('') !== 'iss=accounts.google.com') invalid()
  const config = metadata.parse(await readPublicJson(gmail.metadata))
  const jwks = keySet.parse(await readPublicJson(gmail.keys))
  const hasKeyIds = jwks.keys.some((key) => key.kid !== undefined)
  // Gmail currently omits key identifiers. Try its published keys until one verifies the signature.
  const keySets = hasKeyIds ? [createLocalJWKSet(jwks)] : jwks.keys.map((key) => createLocalJWKSet({ keys: [key] }))
  return { algorithms: config.signing_alg_values_supported, hasKeyIds, keySets }
}

let discovery: { expires: number; result: ReturnType<typeof discoverGmail> } | undefined

function gmailProvider() {
  const now = Date.now()
  // Concurrent attempts share one lookup. A changed key or a failed lookup expires after one minute.
  if (!discovery || now >= discovery.expires) discovery = { expires: now + 60_000, result: discoverGmail() }
  return discovery.result
}

async function verifyIssuer(
  token: string,
  header: z.infer<typeof issuerHeader>,
  provider: Awaited<ReturnType<typeof discoverGmail>>,
) {
  if (!provider.algorithms.includes(header.alg) || provider.hasKeyIds !== (header.kid !== undefined)) invalid()
  for (const keys of provider.keySets) {
    try {
      const result = await jwtVerify(token, keys, { algorithms: [header.alg], issuer: gmail.issuer })
      return result.payload
    } catch (error) {
      if (!(error instanceof errors.JWSSignatureVerificationFailed || error instanceof errors.JWKSNoMatchingKey))
        throw error
    }
  }
  return invalid()
}

function checkDates(claims: unknown, now: number) {
  const { iat, exp } = dates.parse(claims)
  // Chromium accepts five minutes of age and one minute of forward clock error.
  if (iat < now - 300 || iat > now + 60 || (exp !== undefined && (exp <= now || exp <= iat))) invalid()
}

const compactJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/**
 * Supply the original form fields and the origin and nonce from the server's single-use attempt.
 * Use the returned lowercase address for enrollment. Any failure throws the same public error.
 */
export async function verifyEmailProof(input: EmailVerificationProof): Promise<string> {
  try {
    const { email, evt, expectedOrigin, expectedNonce, allowedEmails } = input
    const requested = gmailAddress.parse(email).toLowerCase()
    if (!requested.endsWith('@gmail.com') || !allowedEmails.size) invalid()
    const origin = new URL(expectedOrigin)
    if (
      origin.protocol !== 'https:' ||
      origin.origin !== expectedOrigin ||
      typeof expectedNonce !== 'string' ||
      !expectedNonce
    )
      invalid()

    if (typeof evt !== 'string' || evt.length > 16_384) invalid()
    const [issuerJwt, bindingJwt, extra] = evt.split('~')
    if (!issuerJwt || !bindingJwt || extra !== undefined || !compactJwt.test(issuerJwt) || !compactJwt.test(bindingJwt))
      invalid()
    const issuer = issuerHeader.parse(decodeProtectedHeader(issuerJwt))
    const binding = bindingHeader.parse(decodeProtectedHeader(bindingJwt))

    const provider = await gmailProvider()
    const payload = await verifyIssuer(issuerJwt, issuer, provider)
    const verified = issuerClaims.parse(payload)
    const address = verified.email.toLowerCase()
    if (address !== requested) invalid()
    const key = verified.cnf.jwk
    if (binding.alg !== key.alg || (key.alg === 'EdDSA' && !provider.algorithms.includes('EdDSA'))) invalid()
    const proof = await jwtVerify(
      bindingJwt,
      { kty: key.kty, crv: key.crv, x: key.x, alg: key.alg },
      {
        algorithms: [key.alg],
        audience: expectedOrigin,
      },
    )
    // The issuer's original wire format includes the tilde, even with no disclosures.
    const hash = createHash('sha256')
      .update(issuerJwt + '~', 'ascii')
      .digest('base64url')
    if (proof.payload.aud !== expectedOrigin || proof.payload.nonce !== expectedNonce || proof.payload.sd_hash !== hash)
      invalid()
    const now = Math.floor(Date.now() / 1000)
    checkDates(payload, now)
    checkDates(proof.payload, now)
    if (!allowedEmails.has(address)) invalid()
    return address
  } catch {
    // Library errors can include claims from the submitted proof.
    return invalid()
  }
}
