import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { checkBasicAuth } from '../lib/auth.mjs'
import { EXPLORER_PASSWORD, basic, call, startApp } from './helpers.mjs'

describe('login', () => {
  let app
  before(async () => {
    app = await startApp()
  })
  after(() => app.close())

  test('/healthz answers 200 without login', async () => {
    const res = await call(app.base, '/healthz', { auth: false })
    assert.equal(res.status, 200)
    assert.equal(res.text, 'ok\n')
  })

  test('the site icons load without login, so the sign-in pages show them', async () => {
    const icon = await call(app.base, '/favicon.svg', { auth: false })
    assert.equal(icon.status, 200)
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml')
    const missing = await call(app.base, '/apple-touch-icon.png', { auth: false })
    assert.equal(missing.status, 404, 'a missing icon is not found, not a sign-in prompt')
    assert.equal(app.ch.requests.length, 0, 'no request reached ClickHouse')
  })

  test('protected routes require a verified login', async () => {
    for (const [pathname, method, body] of [
      ['/', 'GET'],
      ['/sessions', 'GET'],
      ['/main.js', 'GET'],
      ['/classic', 'GET'],
      ['/classic/', 'GET'],
      ['/classic/app.js', 'GET'],
      ['/app', 'GET'],
      ['/app/sessions', 'GET'],
      ['/api/queries', 'GET'],
      ['/api/query', 'POST', { name: 'by_group' }],
      ['/api/sql', 'POST', { sql: 'SELECT 1' }],
      ['/nothing', 'GET'],
    ]) {
      const res = await call(app.base, pathname, { method, body, auth: false })
      assert.equal(res.status, 401, pathname)
      assert.equal(res.headers.has('www-authenticate'), false, pathname)
    }
    assert.equal(app.ch.requests.length, 0, 'no request reached ClickHouse')
  })

  test('a wrong password is refused', async () => {
    for (const auth of [
      basic('admin', 'wrong'),
      basic('admin', `${EXPLORER_PASSWORD}x`),
      basic('admin', ''),
      'Bearer abc',
      'Basic !!!',
      `Basic ${Buffer.from('no-colon').toString('base64')}`,
    ]) {
      const res = await call(app.base, '/api/queries', { auth })
      assert.equal(res.status, 401, auth)
    }
  })

  test('machine API credentials work independently of the supplied user name', async () => {
    for (const user of ['admin', 'alex', '']) {
      const res = await call(app.base, '/api/queries', { auth: basic(user, EXPLORER_PASSWORD) })
      assert.equal(res.status, 200, user)
    }
    const lower = await call(app.base, '/api/queries', {
      auth: basic('x', EXPLORER_PASSWORD).replace('Basic', 'basic'),
    })
    assert.equal(lower.status, 200)
  })

  test('checkBasicAuth refuses everything when no password is configured', () => {
    assert.equal(checkBasicAuth(basic('a', ''), ''), false)
    assert.equal(checkBasicAuth(undefined, 'secret'), false)
    assert.equal(checkBasicAuth(basic('a', 'secret'), 'secret'), true)
    assert.equal(checkBasicAuth(basic('a', 'pass:with:colons'), 'pass:with:colons'), true)
  })
})
