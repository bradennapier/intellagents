// Use an isolated Chromium profile, test providers, and loopback servers for both tailnet ports.
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { delimiter, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer as createTlsServer } from 'node:tls'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

// A control can have focus before its opening animation exposes it to WebDriver.
const centerIsExposed = `
  const control = arguments[0];
  const { top, left, width, height } = control.getBoundingClientRect();
  return control.contains(document.elementFromPoint(left + width / 2, top + height / 2));
`

export async function withPasskeyBrowser(t, { site, sibling, upstream, directory, fetch }, exercise) {
  const binary = process.env.CHROMEDRIVER || 'chromedriver'
  if (spawnSync(binary, ['--version']).error?.code === 'ENOENT') {
    t.skip('Install a matching Chromium and ChromeDriver to run the virtual authenticator.')
    return
  }
  const app = fileURLToPath(new URL('../../app/', import.meta.url))
  const fromApp = createRequire(join(app, 'package.json'))
  const { createServer } = await import(pathToFileURL(fromApp.resolve('vite', { conditions: ['import'] })))
  const { explorerDevConfig } = await import('../../app/vite.explorer.ts')
  const cert = join(directory, 'test.crt'),
    key = join(directory, 'test.key')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  const tls = { cert: await readFile(cert), key: await readFile(key) }
  const maps = []
  for (const address of [site, sibling]) {
    const url = new URL(address)
    const config = explorerDevConfig(upstream, Number(url.port))
    const vite = await createServer({
      ...config,
      root: join(app, 'dist'),
      configFile: false,
      logLevel: 'silent',
      cacheDir: join(directory, 'vite-' + url.port),
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { ...config.server, port: 0 },
    })
    t.after(() => vite.close())
    await vite.listen()
    const front = createTlsServer(tls, (client) => {
      const target = connect(vite.httpServer.address().port, '127.0.0.1')
      target.on('error', () => client.destroy())
      client.on('error', () => target.destroy())
      client.on('close', () => target.destroy())
      client.pipe(target).pipe(client)
    })
    await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      front.close()
    })
    maps.push('MAP ' + url.host + ' 127.0.0.1:' + front.address().port)
  }

  const driver = spawn(binary, ['--port=0'], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(async () => {
    if (driver.exitCode === null && driver.signalCode === null) {
      const exit = once(driver, 'exit')
      driver.kill()
      await exit
    }
  })
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('ChromeDriver did not start.')), 8000)
    driver.stdout.on('data', (bytes) => {
      const match = String(bytes).match(/started successfully on port (\d+)/i)
      if (match) {
        clearTimeout(timeout)
        resolve(match[1])
      }
    })
    driver.once('exit', () => {
      clearTimeout(timeout)
      reject(new Error('ChromeDriver stopped.'))
    })
  })
  const command = async (method, path, body) => {
    const result = await fetch('http://127.0.0.1:' + port + path, {
      method,
      ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    })
    const { value } = await result.json()
    if (!result.ok) throw new Error('WebDriver ' + path + ': ' + value.message)
    return value
  }
  const chromium =
    process.env.CHROMIUM ||
    process.env.PATH?.split(delimiter)
      .map((dir) => join(dir, 'chromium'))
      .find(existsSync)
  const { sessionId } = await command('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'chrome',
        acceptInsecureCerts: true,
        'goog:chromeOptions': {
          ...(chromium && { binary: chromium }),
          args: [
            '--headless=new',
            '--disable-background-networking',
            '--no-proxy-server',
            '--disable-dev-shm-usage',
            '--host-resolver-rules=' + [...maps, 'MAP * ~NOTFOUND'].join(', '),
            '--user-data-dir=' + (await mkdtemp(join(directory, 'chromium-'))),
          ],
        },
      },
    },
  })
  const cmd = (method, path, body) => command(method, '/session/' + sessionId + path, body)
  try {
    const authenticator = await cmd('POST', '/webauthn/authenticator', {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserConsenting: true,
      isUserVerified: true,
    })
    const visit = (url) => cmd('POST', '/url', { url })
    const js = (script, ...args) => cmd('POST', '/execute/sync', { script, args })
    async function until(script, ...args) {
      const deadline = Date.now() + 10000
      do {
        const value = await js(script, ...args)
        if (value) return value
        await delay(80)
      } while (Date.now() < deadline)
      const feedback = await js(
        "return Array.from(document.querySelectorAll('[role=status], [role=alert]')).map(e => e.textContent).join(' / ')",
      )
      assert.fail('Browser condition timed out: ' + script + '. Status: ' + feedback)
    }
    // Send a native click to each button. WebAuthn requires a user gesture in some browsers.
    const click = async (label) => {
      const el = await until(
        `
        return [...document.querySelectorAll('button, a')].find(button =>
          button.textContent.trim() === arguments[0] && !button.disabled &&
          !button.closest('[inert]') && button.checkVisibility({ visibilityProperty: true }));
      `,
        label,
      )
      await js("arguments[0].scrollIntoView({ block: 'center', behavior: 'instant' })", el)
      await until(centerIsExposed, el)
      await cmd('POST', '/element/' + el['element-6066-11e4-a52e-4f735466cecf'] + '/click', {})
    }
    return await exercise({ visit, js, until, click, cmd, authenticator })
  } finally {
    await cmd('DELETE', '')
  }
}

export async function testBrowserPasskeys(t, options) {
  const { site, sibling, stats, directory, login, request, sessionCookie, setAccess } = options
  return withPasskeyBrowser(t, options, async ({ visit, js, until, click, cmd, authenticator }) => {
    const signIn = async (url, protectedPage = false, passkeyFirst = false) => {
      await visit(url + (protectedPage ? '/settings?tab=keys' : '/auth/login?return=%2Fsettings%3Ftab%3Dkeys'))
      assert.equal(await js('return location.pathname'), '/auth/login')
      assert.equal(await js("return document.querySelector('nav a').matches('#passkey-link.primary')"), passkeyFirst)
      assert.equal(
        await js(
          "return [...document.querySelectorAll('nav a')].some(link => link.textContent === 'Continue with Google via Cloudflare Access' && link.checkVisibility())",
        ),
        true,
      )
      await click('Sign in with a passkey')
      await until(
        "return location.pathname === '/settings' && location.search === '?tab=keys' && !!document.querySelector('.account-passkeys')",
      )
    }
    const api = async (origin, path, headers, body = {}) =>
      request(
        origin,
        '/auth/passkey/' + path,
        {
          'x-explorer-origin': origin,
          origin,
          'content-type': 'application/json',
          ...headers,
        },
        'POST',
        undefined,
        JSON.stringify(body),
      )
    const cookie = sessionCookie(await login(site, { provider: 'google' }))
    const owner = await (await request(site, '/api/account', { cookie })).json()
    assert.equal(owner.signInMethod, 'google')
    const settingsPath = '/api/ai/settings'
    const previous = await (await request(site, settingsPath, { cookie })).json()
    const updated = await request(
      site,
      settingsPath,
      {
        cookie,
        origin: site,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'x-expected-account': owner.id,
      },
      'PUT',
      undefined,
      JSON.stringify({
        revision: previous.revision,
        preferences: { ...previous.preferences, defaultModel: 'fixture-passkey-model' },
      }),
    )
    assert.equal(updated.status, 200)
    const savedSettings = await updated.json()
    assert.deepEqual(savedSettings.preferences.defaultModel, { provider: 'installer', model: 'fixture-passkey-model' })
    await visit(site + '/auth/passkey/login')
    const [cookieName, value] = cookie.split('=')
    await cmd('POST', '/cookie', { cookie: { name: cookieName, value, path: '/', secure: true, httpOnly: true } })
    await visit(site + '/settings')
    await click('Add a passkey')
    await until("return document.querySelector('.passkey-status')?.textContent.includes('Passkey added')")
    await click('Rename')
    const input = await until(
      "return document.activeElement.matches('.account-passkeys input') && document.activeElement",
    )
    await until(centerIsExposed, input)
    const field = '/element/' + input['element-6066-11e4-a52e-4f735466cecf']
    await cmd('POST', field + '/clear', {})
    await cmd('POST', field + '/value', { text: 'Fixture key' })
    await click('Save name')
    await until("return document.querySelector('.account-passkeys strong')?.textContent === 'Fixture key'")

    const managed = { cookie, 'x-expected-account': owner.id }
    const [record] = await (await api(site, 'list-user-passkeys', managed)).json()
    assert.ok(Number.isFinite(Date.parse(record.createdAt)))
    assert.deepEqual(record, { id: record.id, name: 'Fixture key', createdAt: record.createdAt, canRemove: true })
    const other = sessionCookie(await login(site, { provider: 'tailscale' }))
    const otherUser = await (await request(site, '/api/account', { cookie: other })).json()
    for (const [path, body] of [
      ['delete-passkey', { id: record.id }],
      ['update-passkey', { id: record.id, name: 'another' }],
    ]) {
      assert.ok(
        [401, 403, 404].includes(
          (await api(site, path, { cookie: other, 'x-expected-account': otherUser.id }, body)).status,
        ),
      )
    }
    const statsCookie = sessionCookie(await login(stats, { provider: 'google' }))
    assert.deepEqual(
      await (await api(stats, 'list-user-passkeys', { cookie: statsCookie, 'x-expected-account': owner.id })).json(),
      [],
    )

    // An older credential predates the stable account handle. It must still sign in.
    const legacyStore = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    try {
      assert.equal(legacyStore.prepare('DELETE FROM passkey_user_handle WHERE userId=?').run(owner.id).changes, 1)
    } finally {
      legacyStore.close()
    }
    // Sign out, then use the credential without an app session on the sibling port.
    await click('Sign out')
    await until("return document.title.startsWith('Signed out')")
    await signIn(sibling, true)
    assert.deepEqual(await js('return fetch(arguments[0]).then(r => r.json())', settingsPath), savedSettings)
    const me = () => js("return fetch('/api/account').then(r => r.json())")
    assert.deepEqual(await me(), { ...owner, signInMethod: 'passkey' })
    await signIn(site)
    assert.deepEqual(await me(), { ...owner, signInMethod: 'passkey' })
    const hintKey = await js("return Object.keys(localStorage).find(key => key === 'intelligents.prefersPasskey')")
    assert.equal(await js('return localStorage.getItem(arguments[0])', hintKey), 'true')
    const cdp = (name, params) => cmd('POST', '/goog/cdp/execute', { cmd: name, params })
    const blocked = await cdp('Page.addScriptToEvaluateOnNewDocument', {
      source:
        "Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });",
    })
    try {
      await signIn(site)
    } finally {
      await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocked.identifier })
    }

    // Obtain a real assertion in the browser. Submit it twice to the normal server verifier.
    const getAssertion = async (requireVerification = true, address = site) => {
      const options = await api(address, 'generate-authenticate-options', {})
      assert.equal(options.status, 200)
      const data = await options.json()
      assert.equal(data.userVerification, 'required')
      if (!requireVerification) data.userVerification = 'discouraged'
      const assertion = await js(
        'return navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(arguments[0])}).then(c => c.toJSON())',
        data,
      )
      return {
        challenge: data.challenge,
        body: { response: assertion },
        cookie: options.headers.getSetCookie()[0].split(';')[0],
      }
    }
    await cmd('POST', '/webauthn/authenticator/' + authenticator + '/uv', { isUserVerified: false })
    const unverified = await getAssertion(false)
    const deniedVerification = await api(site, 'verify-authentication', { cookie: unverified.cookie }, unverified.body)
    assert.equal(deniedVerification.ok, false)
    assert.equal(deniedVerification.headers.has('set-cookie'), false)
    await cmd('POST', '/webauthn/authenticator/' + authenticator + '/uv', { isUserVerified: true })

    // Both ports use the same RP. The signed origin still has to match the issuing port.
    const wrongOrigin = await getAssertion(true, sibling)
    assert.equal(
      (await api(sibling, 'verify-authentication', { cookie: wrongOrigin.cookie }, wrongOrigin.body)).ok,
      false,
    )
    const expired = await getAssertion()
    const store = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    try {
      assert.equal(
        store
          .prepare("UPDATE verification SET expiresAt = ? WHERE json_extract(value, '$.expectedChallenge') = ?")
          .run(new Date(Date.now() - 60000).toISOString(), expired.challenge).changes,
        1,
      )
    } finally {
      store.close()
    }
    assert.equal((await api(site, 'verify-authentication', { cookie: expired.cookie }, expired.body)).ok, false)

    const first = await getAssertion()
    const results = await Promise.all(
      [0, 1].map(() => api(site, 'verify-authentication', { cookie: first.cookie }, first.body)),
    )
    assert.equal(results.filter((r) => r.status === 204).length, 1)
    const verified = results.find((r) => r.status === 204)
    const session = verified.headers
      .getSetCookie()
      .find((c) => c.includes('.session_token='))
      .split(';')[0]

    // Keep an assertion across a policy reload. This exercises the policy before session creation.
    const pending = await getAssertion()
    await setAccess(false)
    const db = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    try {
      const count = () => db.prepare('SELECT count(*) AS n FROM session').get().n
      const before = count()
      const denied = await api(site, 'verify-authentication', { cookie: pending.cookie }, pending.body)
      assert.equal(denied.status, 403)
      assert.equal(denied.headers.has('set-cookie'), false)
      assert.equal(count(), before)
      assert.equal((await request(site, '/api/account', { cookie: session })).status, 401)
    } finally {
      db.close()
    }

    await setAccess(true)
    await signIn(site, false, true)
    const fixture = new DatabaseSync(join(directory, 'intelligents-auth.sqlite'))
    t.after(() => fixture.close())
    const model = 'passkey_' + createHash('sha256').update(new URL(site).hostname).digest('hex').slice(0, 24)
    fixture.prepare(`CREATE TEMP TABLE saved_credential AS SELECT * FROM ${model} WHERE id = ?`).run(record.id)
    await click('Remove')
    await click('Remove passkey')
    await until("return document.querySelector('.passkey-status')?.textContent.includes('Passkey removed')")
    assert.deepEqual(
      await js(
        "return fetch('/auth/passkey/list-user-passkeys', { method: 'POST', referrerPolicy: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-expected-account': arguments[0] }, body: '{}' }).then(r => r.json())",
        owner.id,
      ),
      [],
    )
    const removed = await getAssertion()
    assert.equal((await api(site, 'verify-authentication', { cookie: removed.cookie }, removed.body)).ok, false)
    const fallback = await login(site, { provider: 'google' })
    assert.equal(fallback.status, 303)
    await cmd('POST', '/cookie', {
      cookie: {
        name: cookieName,
        value: sessionCookie(fallback).split('=')[1],
        path: '/',
        secure: true,
        httpOnly: true,
      },
    })
    await visit(site + '/settings')
    await until('return localStorage.getItem(arguments[0]) === null', hintKey)

    // Seed an invited email owner's first verified credential. Only a real assertion can open Settings.
    const invited = 'passkey-fixture@gmail.com',
      invitedID = 'fixture-email-owner',
      now = new Date().toISOString()
    fixture
      .prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)')
      .run(invitedID, invited, invited, now, now)
    fixture.prepare('INSERT INTO email_owner(userId,email) VALUES(?,?)').run(invitedID, invited)
    fixture.prepare('UPDATE saved_credential SET userId = ?').run(invitedID)
    fixture.exec(`INSERT INTO ${model} SELECT * FROM saved_credential`)
    await signIn(site)
    assert.deepEqual(await me(), { id: invitedID, username: invited, signInMethod: 'passkey' })
    const protectedKey = "return document.querySelector('.account-passkeys button[aria-label^=Remove]')?.disabled"
    await until(protectedKey)
    assert.match(await js("return document.querySelector('.account-passkeys').textContent"), /Add a second passkey/)
    const browserApi = (path, body = {}) =>
      js(
        `return fetch('/auth/passkey/' + arguments[0], { method: 'POST', referrerPolicy: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-expected-account': arguments[1] }, body: JSON.stringify(arguments[2]) })
      .then(async r => ({ status: r.status, data: r.status === 204 ? null : await r.json() }))`,
        path,
        invitedID,
        body,
      )
    assert.equal((await browserApi('list-user-passkeys')).data[0].canRemove, false)
    const refusal = await browserApi('delete-passkey', { id: record.id })
    assert.equal(refusal.status, 409)
    assert.match(refusal.data.error, /Add a second passkey/)

    // Leave two enrolled keys in the open view. Another tab removes the backup first.
    const device = '/webauthn/authenticator/' + authenticator
    const [savedKey] = await cmd('GET', device + '/credentials')
    await cmd('DELETE', device + '/credentials')
    await click('Add a passkey')
    await until("return document.querySelectorAll('.account-passkeys li').length === 2")
    await cmd('POST', device + '/credential', savedKey)
    const keys = (await browserApi('list-user-passkeys')).data
    assert.ok(keys.every((key) => key.canRemove))
    const backup = keys.find((key) => key.id !== record.id)
    await js('document.querySelector(\'button[aria-label="Remove Fixture key"]\').click()')
    assert.equal((await browserApi('delete-passkey', { id: backup.id })).status, 204)
    await click('Remove passkey')
    await until(
      "return document.querySelector('.account-passkeys [role=alert]')?.textContent.includes('Add a second passkey')",
    )
    await until(protectedKey)
    assert.equal((await browserApi('list-user-passkeys')).data.length, 1)
  })
}
