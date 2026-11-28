// Exercise the bundled verifier and Better Auth through Explorer. All provider keys belong to this fixture.
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { withPasskeyBrowser } from './passkey-browser.mjs'

const issued = generateKeyPairSync('ed25519')
const holder = generateKeyPairSync('ed25519')
const gmail = 'invited.signup+fixture@gmail.com'
const googleOwner = 'existing.signup@gmail.com'
const race = 'signup.race@gmail.com'
export const enrollmentEmails = [gmail, googleOwner, race]
const issuer = 'https://accounts.google.com'
const keys = 'https://verifiablecredentials-pa.googleapis.com/.well-known/vc-public-jwks'
const routes = '/auth/enroll/'

export function trialToken(origin) {
  const payload = Buffer.from(JSON.stringify({ origin, feature: 'EmailVerificationProtocol', expiry: 4102444800 }))
  const envelope = Buffer.alloc(69)
  envelope[0] = 3
  envelope.writeUInt32BE(payload.length, 65)
  return Buffer.concat([envelope, payload]).toString('base64')
}

function installGmailFixture(t) {
  t.mock.method(Resolver.prototype, 'resolveTxt', async (name) => {
    assert.equal(name, '_email-verification.gmail.com')
    return [['iss=accounts.google.com']]
  })
  const previous = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === issuer + '/.well-known/email-verification')
      return Response.json({
        issuer,
        jwks_uri: keys,
        issuance_endpoint: issuer + '/fixture',
        signing_alg_values_supported: ['EdDSA'],
      })
    if (url === keys)
      return Response.json({
        keys: [{ ...issued.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'EdDSA', use: 'sig' }],
      })
    return previous(url, init)
  })
}

function proof(email, origin, nonce) {
  const jwt = (header, claims, key) => {
    const body = [header, claims].map((data) => Buffer.from(JSON.stringify(data)).toString('base64url')).join('.')
    return body + '.' + sign(null, Buffer.from(body), key).toString('base64url')
  }
  const iat = Math.floor(Date.now() / 1000)
  const evt = jwt(
    { typ: 'evt+jwt', kid: 'fixture', alg: 'EdDSA' },
    {
      iss: issuer,
      iat,
      email,
      email_verified: true,
      cnf: { jwk: { ...holder.publicKey.export({ format: 'jwk' }), alg: 'Ed25519' } },
    },
    issued.privateKey,
  )
  return (
    evt +
    '~' +
    jwt(
      { typ: 'kb+jwt', alg: 'Ed25519' },
      {
        aud: origin,
        nonce,
        iat,
        sd_hash: createHash('sha256')
          .update(evt + '~')
          .digest('base64url'),
      },
      holder.privateKey,
    )
  )
}
const cookie = (response) => response.headers.getSetCookie()[0]?.split(';')[0] || ''
function enrollmentRequests(site, request) {
  async function form() {
    const response = await request(site, routes + 'email?return=%2Fsettings')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('origin-trial'), trialToken(site))
    assert.match(response.headers.get('content-security-policy'), /form-action 'self'/)
    assert.match(response.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Strict/)
    const html = await response.text()
    assert.match(html, /method="post"/)
    assert.ok(response.headers.get('origin-trial'))
    assert.equal(
      html.match(/<meta http-equiv="origin-trial" content="([^"]+)">/)?.[1],
      response.headers.get('origin-trial'),
    )
    return {
      nonce: html.match(/autocomplete="email-verification-token" nonce="([\w-]{43})"/)[1],
      cookie: cookie(response),
    }
  }
  const submit = (attempt, email = gmail, evt = proof(email, site, attempt.nonce), headers = {}) =>
    request(
      site,
      routes + 'email',
      { origin: site, cookie: attempt.cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers },
      'POST',
      undefined,
      new URLSearchParams({ email, evt }).toString(),
    )
  const post = (path, cookie, body = {}, headers = {}) =>
    request(
      site,
      path,
      { origin: site, cookie, 'content-type': 'application/json', ...headers },
      'POST',
      undefined,
      JSON.stringify(body),
    )
  return { form, submit, post }
}

export async function checkEnrollmentRoutes(t, { site, stats, directory, request, login }) {
  installGmailFixture(t)
  const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
  try {
    const { form, submit, post } = enrollmentRequests(site, request)
    const page = await request(site, '/auth/login')
    assert.match(await page.text(), /Verify Gmail address/)
    assert.equal(page.headers.has('origin-trial'), false)
    assert.doesNotMatch(await (await request(stats, '/auth/login')).text(), /auth\/enroll/)
    assert.equal((await request(stats, routes + 'email')).status, 404)
    assert.equal((await request(stats, '/auth/passkey/login')).status, 200)
    const count = (table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
    const before = ['user', 'email_owner', 'session'].map(count)
    const attempt = await form()
    const other = await form()
    assert.notEqual(attempt.nonce, other.nonce)
    assert.equal((await submit(other, gmail, proof(gmail, site, attempt.nonce))).status, 403)
    assert.equal((await submit(attempt, gmail, '', { origin: stats })).status, 403)
    assert.equal((await submit(attempt, gmail, '', { 'sec-fetch-site': 'same-site' })).status, 403)
    assert.equal((await submit(attempt, gmail, '', { cookie: '' })).status, 409)
    const fallback = await submit(attempt, gmail, '')
    assert.equal(fallback.status, 400)
    assert.equal(fallback.headers.has('origin-trial'), true)
    const choices = await fallback.text()
    assert.match(choices, /href="\/auth\/passkey\/login\?/)
    assert.match(choices, /href="\/auth\/login\?provider=google/)
    assert.equal((await submit(attempt)).status, 409)
    assert.equal((await submit(await form(), 'invited.signup@gmail.com')).status, 403)
    assert.equal((await submit(await form(), gmail, 'x'.repeat(33000))).status, 413)
    const expired = await form()
    db.prepare('UPDATE email_setup SET expires = 0 WHERE challenge = ?').run(expired.nonce)
    assert.equal((await submit(expired)).status, 409)
    const once = await form()
    const concurrent = await Promise.all([submit(once), submit(once)])
    assert.deepEqual(concurrent.map((r) => r.status).sort(), [303, 409])
    const setup = cookie(concurrent.find((r) => r.status === 303))
    assert.equal((await request(site, '/api/account', { cookie: setup })).status, 401)
    assert.equal((await post('/auth/passkey/generate-register-options', setup)).status, 401)
    assert.equal((await post(routes + 'options', setup)).status, 200)
    assert.equal((await post(routes + 'save', setup, { createSession: true })).status, 400)
    assert.equal((await post(routes + 'options', setup)).status, 409)
    assert.deepEqual(['user', 'email_owner', 'session'].map(count), before)
    // A user who abandons setup can verify again and use Google instead.
    assert.equal(
      (await login(site, { provider: 'google', claims: { sub: 'existing-google-enrollment', email: googleOwner } }))
        .status,
      303,
    )
    const existing = await submit(await form(), googleOwner)
    assert.equal(existing.status, 200)
    const confirmed = await existing.text()
    assert.match(confirmed, /<h1>Gmail address verified<\/h1>/)
    assert.match(confirmed, /your usual method/)
    let limited
    // The burst can cross a minute boundary. Each window permits 40 requests.
    for (let i = 0; i < 81; i++) {
      limited = await request(site, routes + 'email', { 'x-forwarded-for': '192.0.2.' + i })
      if (limited.status === 429) break
    }
    assert.equal(limited.status, 429)
    assert.equal(limited.headers.get('retry-after'), '60')
  } finally {
    db.exec('DELETE FROM email_setup_rate')
    db.close()
  }
}

export async function checkBrowserEnrollment(t, options) {
  installGmailFixture(t)
  const { site, stats, directory, request, login, setAccess } = options
  return withPasskeyBrowser(t, options, async ({ js, visit, click, until, cmd, authenticator }) => {
    const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    const { form, submit, post } = enrollmentRequests(site, request)
    try {
      await visit(site + '/auth/login')
      const raceEntries = []
      for (let i = 0; i < 2; i++) {
        const setup = cookie(await submit(await form(), race))
        const options = await (await post(routes + 'options', setup)).json()
        const response = await js(
          'return navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(arguments[0]) }).then(k => k.toJSON())',
          options,
        )
        raceEntries.push({ setup, response })
      }
      const results = await Promise.all(
        raceEntries.map(({ setup, response }) => post(routes + 'save', setup, { response })),
      )
      assert.deepEqual(results.map((r) => r.status).sort(), [204, 409])
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user WHERE email=?').get(race).n, 1)
      for (const entry of raceEntries)
        await cmd('DELETE', '/webauthn/authenticator/' + authenticator + '/credentials/' + entry.response.id)
      // Keep a second fully verified signup outstanding until after the first browser creates its key.
      const pending = cookie(await submit(await form()))
      const competing = await (await post(routes + 'options', pending)).json()
      await visit(site + '/auth/login?return=%2Fsettings')
      await click('Verify Gmail address')
      const nonce = await js('return document.querySelector("[name=evt]").nonce')
      assert.match(nonce, /^[\w-]{43}$/)
      // Chrome 155 reads the content attribute. Newer Chrome reads the DOM property.
      assert.equal(await js('return document.querySelector("[name=evt]").getAttribute("nonce")'), nonce)
      await js(
        'document.querySelector("[name=email]").value = arguments[0]; document.querySelector("[name=evt]").value = arguments[1]',
        gmail,
        proof(gmail, site, nonce),
      )
      // A fixture replaces Gmail issuance here. Chrome still posts the native form and performs both passkey ceremonies.
      assert.equal(await js("return document.querySelector('form').checkValidity()"), true)
      await click('Verify email')
      await until("return location.pathname === '/auth/enroll/passkey' || !document.querySelector('input[name=email]')")
      assert.equal(
        await js('return location.pathname'),
        '/auth/enroll/passkey',
        await js('return document.body.innerText'),
      )
      assert.equal(await js("return fetch('/api/account').then(r => r.status)"), 401)
      const otherKey = await js(
        'return navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(arguments[0]) }).then(k => k.toJSON())',
        competing,
      )
      await cmd('DELETE', '/webauthn/authenticator/' + authenticator + '/credentials/' + otherKey.id)
      await click('Create a passkey')
      await until("return location.pathname === '/auth/passkey/login'")
      assert.equal(await js("return fetch('/api/account').then(r => r.status)"), 401)
      const owner = db.prepare('SELECT userId FROM email_owner WHERE email=?').get(gmail).userId
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session WHERE userId=?').get(owner).n, 0)
      assert.equal((await post(routes + 'save', pending, { response: otherKey })).status, 409)
      assert.equal((await submit(await form())).status, 200)
      const google = await login(site, { provider: 'google', claims: { sub: 'email-signup-google', email: gmail } })
      assert.equal(google.status, 401)
      assert.match(await google.text(), /sign in with that passkey/i)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user WHERE lower(name)=?').get(gmail).n, 1)
      await click('Sign in with a passkey')
      await until("return location.pathname === '/settings'")
      const account = await js("return fetch('/api/account').then(r => r.json())")
      assert.equal(account.id, owner)
      assert.equal(account.signInMethod, 'passkey')
      const session = (await cmd('GET', '/cookie')).find((c) => c.name.endsWith('.session_token'))
      const browser = session.name + '=' + session.value
      const headers = { 'x-expected-account': owner }
      const list = async () => (await post('/auth/passkey/list-user-passkeys', browser, {}, headers)).json()
      const remove = (id) => post('/auth/passkey/delete-passkey', browser, { id }, headers)
      const first = (await list())[0]
      assert.ok(first)
      assert.equal(first.canRemove, false)
      const blocked = await remove(first.id)
      assert.equal(blocked.status, 409)
      assert.match((await blocked.json()).error, /second passkey/)
      const [firstCredential] = await cmd('GET', '/webauthn/authenticator/' + authenticator + '/credentials')
      await cmd('DELETE', '/webauthn/authenticator/' + authenticator)
      const secondDevice = await cmd('POST', '/webauthn/authenticator', {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserConsenting: true,
        isUserVerified: true,
      })
      const register = await post('/auth/passkey/generate-register-options', browser, {}, headers)
      const settingsOptions = await register.json()
      assert.equal(settingsOptions.user.id, Buffer.from(firstCredential.userHandle, 'base64').toString('base64url'))
      const settingsKey = await js(
        'return navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(arguments[0]) }).then(k => k.toJSON())',
        settingsOptions,
      )
      assert.equal(
        (
          await post(
            '/auth/passkey/verify-registration',
            browser + '; ' + cookie(register),
            { response: settingsKey },
            headers,
          )
        ).status,
        204,
      )
      const two = await list()
      assert.equal(two.length, 2)
      const deletions = await Promise.all(two.map((key) => remove(key.id)))
      assert.deepEqual(deletions.map((result) => result.status).sort(), [204, 409])
      assert.equal((await list()).length, 1)
      // The other host has a distinct key table. A record there cannot recover this host's account.
      const model = (host) =>
        'passkey_' + createHash('sha256').update(new URL(host).hostname).digest('hex').slice(0, 24)
      db.prepare(`INSERT INTO ${model(stats)} SELECT * FROM ${model(site)} WHERE userId=?`).run(owner)
      assert.throws(() => db.prepare(`DELETE FROM ${model(stats)} WHERE userId=?`).run(owner), /second passkey/)
      assert.equal((await remove((await list())[0].id)).ok, false)
      await setAccess(true)
      assert.equal((await request(site, routes + 'email')).status, 404)
      const credentialID = db.prepare(`SELECT credentialID FROM ${model(site)} WHERE userId=?`).get(owner).credentialID
      if (credentialID === firstCredential.credentialId) {
        await cmd('POST', '/webauthn/authenticator/' + secondDevice + '/credential', firstCredential)
      }
      const assertion = async () => {
        const challenge = await post('/auth/passkey/generate-authenticate-options', '')
        const options = await challenge.json()
        options.allowCredentials = [{ type: 'public-key', id: credentialID }]
        const response = await js(
          'return navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(arguments[0]) }).then(k => k.toJSON())',
          options,
        )
        return post('/auth/passkey/verify-authentication', cookie(challenge), { response })
      }
      const nextLogin = await assertion()
      assert.equal(nextLogin.status, 204)
      assert.equal((await (await request(site, '/api/account', { cookie: cookie(nextLogin) })).json()).id, owner)
      await setAccess(false)
      assert.equal((await assertion()).status, 403)
      assert.equal((await request(site, '/api/account', { cookie: browser })).status, 401)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_owner WHERE email=?').get(gmail).n, 1)
    } finally {
      db.close()
    }
  })
}
