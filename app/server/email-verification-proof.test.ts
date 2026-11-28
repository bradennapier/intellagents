/** Check the Gmail trial format with independent issuer and browser signing keys. @packageDocumentation */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EmailVerificationProof } from './email-verification-proof'

const time = 1_800_000_000
const issuer = 'https://accounts.google.com'
const metadataUrl = issuer + '/.well-known/email-verification'
const keysUrl = 'https://verifiablecredentials-pa.googleapis.com/.well-known/vc-public-jwks'
const metadata = {
  issuer,
  issuance_endpoint: issuer + '/gsi/email-verification/issue',
  jwks_uri: keysUrl,
  signing_alg_values_supported: ['EdDSA'],
}
const google = generateKeyPairSync('ed25519')
const browser = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')
const googleKey = {
  ...google.publicKey.export({ format: 'jwk' }),
  alg: 'EdDSA',
  kid: 'fixture',
  use: 'sig',
  key_ops: ['verify'],
}
const browserKey = { ...browser.publicKey.export({ format: 'jwk' }), alg: 'Ed25519' }
const form = {
  email: 'Trial.User+Enrollment@Gmail.com',
  expectedOrigin: 'https://app.example.test:8443',
  expectedNonce: 'one-generated-form-nonce',
  allowedEmails: new Set(['trial.user+enrollment@gmail.com']),
}
const failure = 'Email verification failed.'
const fetchPublic = vi.fn<typeof fetch>()
let verify: (input: EmailVerificationProof) => Promise<string>

function lookup(config: unknown = metadata, keys: unknown = { keys: [googleKey] }) {
  fetchPublic.mockImplementation(async (url, options) => {
    if (options?.redirect !== 'error' || options.credentials !== 'omit') throw new Error('Unexpected fetch options.')
    if (url === metadataUrl) return Response.json(config)
    if (url === keysUrl) return Response.json(keys)
    throw new Error('Unexpected URL.')
  })
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(time * 1000)
  vi.resetModules()
  vi.spyOn(Resolver.prototype, 'resolveTxt').mockImplementation(async (name) => {
    if (name !== '_email-verification.gmail.com') throw new Error('Unexpected DNS name.')
    return [['iss=accounts.', 'google.com']]
  })
  vi.stubGlobal('fetch', fetchPublic.mockReset())
  lookup()
  verify = (await import('./email-verification-proof')).verifyEmailProof
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function jwt(header: object, claims: object, key: KeyObject) {
  // Preserve this whitespace. The browser hashes the issuer's bytes.
  const encoded = [header, claims]
    .map((value) => Buffer.from(JSON.stringify(value, null, 2)).toString('base64url'))
    .join('.')
  return encoded + '.' + sign(null, Buffer.from(encoded), key).toString('base64url')
}

interface Fixture {
  issuerHeader?: Record<string, unknown>
  issuerClaims?: Record<string, unknown>
  bindingHeader?: Record<string, unknown>
  bindingClaims?: Record<string, unknown>
  issuerSigner?: KeyObject
  bindingSigner?: KeyObject
  hashBareJwt?: boolean
}

function presentation(options: Fixture = {}) {
  const evt = jwt(
    { typ: 'evt+jwt', alg: 'EdDSA', kid: 'fixture', ...options.issuerHeader },
    {
      iss: issuer,
      email: form.email,
      email_verified: true,
      iat: time,
      cnf: { jwk: browserKey },
      ...options.issuerClaims,
    },
    options.issuerSigner ?? google.privateKey,
  )
  const hash = createHash('sha256')
    .update(options.hashBareJwt ? evt : evt + '~')
    .digest('base64url')
  const binding = jwt(
    { typ: 'kb+jwt', alg: 'Ed25519', ...options.bindingHeader },
    {
      aud: form.expectedOrigin,
      nonce: form.expectedNonce,
      iat: time,
      sd_hash: hash,
      ...options.bindingClaims,
    },
    options.bindingSigner ?? browser.privateKey,
  )
  return evt + '~' + binding
}

test('returns the exact listed mailbox in lowercase with current Chrome and Gmail algorithm names', async () => {
  const result = await verify({ ...form, email: form.email.toLowerCase(), evt: presentation() })
  expect(result).toBe('trial.user+enrollment@gmail.com')
  expect(fetchPublic.mock.calls.map(([url]) => url)).toEqual([metadataUrl, keysUrl])
})

test('accepts the older trial holder spelling on an Ed25519 key', async () => {
  const evt = presentation({
    issuerClaims: { cnf: { jwk: { ...browserKey, alg: 'EdDSA' } } },
    bindingHeader: { alg: 'EdDSA' },
  })
  await expect(verify({ ...form, evt })).resolves.toBe(form.email.toLowerCase())
})

test('checks the signature against the pinned Gmail keys when all identifiers are absent', async () => {
  const { kid: _kid, ...anonymousKey } = googleKey
  const nextKey = { ...anonymousKey, ...other.publicKey.export({ format: 'jwk' }) }
  lookup(metadata, { keys: [nextKey, anonymousKey] })
  const noId = { issuerHeader: { kid: undefined } }
  await expect(verify({ ...form, evt: presentation(noId) })).resolves.toBe(form.email.toLowerCase())
  await expect(verify({ ...form, evt: presentation() })).rejects.toThrow(failure)
  await expect(verify({ ...form, evt: presentation({ ...noId, issuerSigner: browser.privateKey }) })).rejects.toThrow(
    failure,
  )
  await expect(
    verify({ ...form, evt: presentation({ ...noId, issuerClaims: { email_verified: false } }) }),
  ).rejects.toThrow(failure)
})

test('requires an identifier when any pinned key has one', async () => {
  const { kid: _kid, ...anonymousKey } = googleKey
  lookup(metadata, { keys: [anonymousKey, { ...googleKey, ...other.publicKey.export({ format: 'jwk' }) }] })
  await expect(verify({ ...form, evt: presentation({ issuerHeader: { kid: undefined } }) })).rejects.toThrow(failure)
  await expect(verify({ ...form, evt: presentation() })).rejects.toThrow(failure)
})

test('bounds the number of public keys per discovery result', async () => {
  lookup(metadata, { keys: Array(17).fill(googleKey) })
  await expect(verify({ ...form, evt: presentation() })).rejects.toThrow(failure)
})

test('accepts a provider that uses the fully specified draft algorithm', async () => {
  lookup({ ...metadata, signing_alg_values_supported: undefined }, { keys: [{ ...googleKey, alg: 'Ed25519' }] })
  const evt = presentation({
    issuerHeader: { alg: 'Ed25519' },
    issuerClaims: { exp: time + 10 },
    bindingClaims: { exp: time + 5 },
  })
  await expect(verify({ ...form, evt })).resolves.toBe(form.email.toLowerCase())
})

const invalidProofs: [string, Fixture][] = [
  ['issuer signature', { issuerSigner: other.privateKey }],
  ['holder signature', { bindingSigner: other.privateKey }],
  ['issuer purpose', { issuerHeader: { typ: 'JWT' } }],
  ['holder purpose', { bindingHeader: { typ: 'evt+jwt' } }],
  ['issuer algorithm', { issuerHeader: { alg: 'ES256' } }],
  ['issuer algorithm absent from metadata', { issuerHeader: { alg: 'Ed25519' } }],
  ['unknown issuer key', { issuerHeader: { kid: 'unlisted' } }],
  ['missing issuer key identifier', { issuerHeader: { kid: undefined } }],
  ['issuer', { issuerClaims: { iss: issuer + '/' } }],
  ['missing issuer', { issuerClaims: { iss: undefined } }],
  ['missing signed email', { issuerClaims: { email: undefined } }],
  ['different signed email', { issuerClaims: { email: 'other@gmail.com' } }],
  ['unverified email', { issuerClaims: { email_verified: false } }],
  ['text verification flag', { issuerClaims: { email_verified: 'true' } }],
  ['missing verification flag', { issuerClaims: { email_verified: undefined } }],
  ['private relay address', { issuerClaims: { is_private_email: true } }],
  ['missing confirmation key', { issuerClaims: { cnf: undefined } }],
  ['missing holder algorithm', { issuerClaims: { cnf: { jwk: { ...browserKey, alg: undefined } } } }],
  ['holder algorithm differs from the signed key', { bindingHeader: { alg: 'EdDSA' } }],
  ['wrong holder curve', { issuerClaims: { cnf: { jwk: { ...browserKey, crv: 'X25519' } } } }],
  ['private holder key', { issuerClaims: { cnf: { jwk: { ...browserKey, d: 'private-field' } } } }],
  ['key restricted to encryption', { issuerClaims: { cnf: { jwk: { ...browserKey, use: 'enc' } } } }],
  ['audience without the form port', { bindingClaims: { aud: 'https://app.example.test' } }],
  ['audience list', { bindingClaims: { aud: [form.expectedOrigin] } }],
  ['missing audience', { bindingClaims: { aud: undefined } }],
  ['different form nonce', { bindingClaims: { nonce: 'a-second-form-nonce' } }],
  ['missing form nonce', { bindingClaims: { nonce: undefined } }],
  ['missing hash', { bindingClaims: { sd_hash: undefined } }],
  ['hash of the token without its tilde', { hashBareJwt: true }],
  ['missing issuer time', { issuerClaims: { iat: undefined } }],
  ['missing binding time', { bindingClaims: { iat: undefined } }],
  ['old issuer time', { issuerClaims: { iat: time - 301 } }],
  ['old binding time', { bindingClaims: { iat: time - 301 } }],
  ['future issuer time', { issuerClaims: { iat: time + 61 } }],
  ['future binding time', { bindingClaims: { iat: time + 61 } }],
  ['expired issuer token', { issuerClaims: { exp: time } }],
  ['expired browser token', { bindingClaims: { exp: time } }],
  ['invalid expiry type', { bindingClaims: { exp: String(time + 5) } }],
  ['future start time', { issuerClaims: { nbf: time + 1 } }],
]
test.each(invalidProofs)('rejects a proof with %s', async (_label, options) => {
  await expect(verify({ ...form, evt: presentation(options) })).rejects.toThrow(failure)
})

test('checks the allowlist on the signed address and preserves Gmail dots and tags', async () => {
  const evt = presentation()
  for (const address of ['trialuser+enrollment@gmail.com', 'trial.user@gmail.com', '*@gmail.com']) {
    await expect(verify({ ...form, evt, allowedEmails: new Set([address]) })).rejects.toThrow(failure)
  }
})

test('requires a Gmail address, an exact HTTPS origin, a nonce and two compact tokens', async () => {
  const evt = presentation()
  for (const email of [
    'user@workspace.example',
    'trial.user+enrollment@googlemail.com',
    ' trial.user+enrollment@gmail.com',
  ]) {
    await expect(verify({ ...form, email, allowedEmails: new Set([email]), evt })).rejects.toThrow(failure)
  }
  for (const expectedOrigin of [form.expectedOrigin + '/', 'http://app.example.test', 'null']) {
    await expect(verify({ ...form, expectedOrigin, evt })).rejects.toThrow(failure)
  }
  await expect(verify({ ...form, evt, expectedNonce: '' })).rejects.toThrow(failure)
  await expect(verify({ ...form, evt, allowedEmails: new Set() })).rejects.toThrow(failure)
  for (const invalid of ['', '.', 'header.payload.signature', evt + '~', '~' + evt, evt + ' '.repeat(16_384)]) {
    await expect(verify({ ...form, evt: invalid })).rejects.toThrow(failure)
  }
  expect(fetchPublic).not.toHaveBeenCalled()
})

test.each([
  ['missing delegation', []],
  ['different delegation', [['iss=other.example']]],
  ['multiple records', [['iss=accounts.google.com'], ['iss=accounts.google.com']]],
] satisfies [string, string[][]][])('refuses %s in Gmail DNS', async (_label, records) => {
  vi.mocked(Resolver.prototype.resolveTxt).mockResolvedValue(records)
  await expect(verify({ ...form, evt: presentation() })).rejects.toThrow(failure)
  expect(fetchPublic).not.toHaveBeenCalled()
})

test.each([{ issuer: issuer + '/' }, { jwks_uri: 'https://keys.example.test/jwks' }, { jwks_uri: keysUrl + '?other' }])(
  'rejects changes to the pinned issuer or key URL before fetching keys',
  async (change) => {
    lookup({ ...metadata, ...change })
    await expect(verify({ ...form, evt: presentation() })).rejects.toThrow(failure)
    expect(fetchPublic.mock.calls.map(([url]) => url)).toEqual([metadataUrl])
  },
)

test('rejects a redirect at either pinned URL', async () => {
  const evt = presentation()
  for (const url of [metadataUrl, keysUrl]) {
    fetchPublic.mockImplementation(async (input) =>
      input === url ? Response.redirect('https://keys.example.test/') : Response.json(metadata),
    )
    await expect(verify({ ...form, evt })).rejects.toThrow(failure)
    vi.setSystemTime(Date.now() + 60_000)
  }
  expect(
    fetchPublic.mock.calls.every(
      ([url, options]) => (url === metadataUrl || url === keysUrl) && options?.redirect === 'error',
    ),
  ).toBe(true)
})

test('shares discovery and rejects expired keys when DNS discovery fails', async () => {
  const evt = presentation()
  await Promise.all([verify({ ...form, evt }), verify({ ...form, evt })])
  expect(fetchPublic).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 60_000)
  vi.mocked(Resolver.prototype.resolveTxt).mockRejectedValueOnce(new Error('DNS unavailable'))
  await expect(verify({ ...form, evt })).rejects.toThrow(failure)
  expect(fetchPublic).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 60_000)
  await expect(verify({ ...form, evt })).resolves.toBe(form.email.toLowerCase())
  expect(fetchPublic).toHaveBeenCalledTimes(4)
})
