/** @packageDocumentation Exercise Vite with an isolated upstream and a browser session fixture. */
import { createServer as createHttpServer, get, request } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'vite'
import { afterEach, expect, it, vi } from 'vitest'
import { explorerDevConfig } from '../vite.explorer'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('checks pages and live reload, then forwards sign-in and API requests to one backend', async () => {
  vi.stubEnv('IDB_DEV_HOSTNAME', 'workstation.example.ts.net')
  const host = 'workstation.example.ts.net:8445'
  const origin = 'https://' + host
  const cookie = '__Host-intelligents-8445.session_token=fixture'
  const challenge = '__Host-intelligents-8445.passkey_challenge'
  const observedPasskeys: { path: string; cookie: string | undefined; origin: string | undefined }[] = []
  const backend = createHttpServer((req, res) => {
    if (req.headers['x-explorer-origin'] !== origin) return void res.writeHead(400).end()
    if (req.url?.startsWith('/auth/passkey/')) {
      observedPasskeys.push({ path: req.url, cookie: req.headers.cookie, origin: req.headers.origin })
      res.setHeader('Set-Cookie', [
        challenge + '=new; Secure; HttpOnly; Path=/',
        cookie + '; Secure; HttpOnly; Path=/',
        'unrelated=drop',
      ])
      return void res.writeHead(200).end()
    }
    if (req.url === '/auth/login') return void res.writeHead(302, { Location: '/fixture-provider' }).end()
    if (req.headers.cookie !== cookie) return void res.writeHead(401).end()
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ id: 'fixture', username: 'Example' }))
  })
  await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', resolve))
  const address = backend.address()
  if (!address || typeof address === 'string') throw new Error('Missing TCP port.')
  const root = await mkdtemp(join(tmpdir(), 'explorer-vite-'))
  await writeFile(join(root, 'index.html'), '<title>Explorer fixture</title>')
  const config = explorerDevConfig('http://127.0.0.1:' + address.port, 8445)
  const vite = await createServer({
    ...config,
    root,
    configFile: false,
    logLevel: 'error',
    server: { ...config.server, port: 0 },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    await vite.listen()
    const port = vite.httpServer?.address()
    if (!port || typeof port === 'string') throw new Error('Missing Vite port.')
    const base = 'http://127.0.0.1:' + port.port
    const read = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; text: string; location?: string }>((resolve, reject) => {
        get(base + path, { headers: { host, ...headers } }, async (res) => {
          const chunks: Buffer[] = []
          for await (const chunk of res) chunks.push(chunk)
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString(),
            ...(res.headers.location && { location: res.headers.location }),
          })
        }).on('error', reject)
      })
    expect((await read('/', { Accept: 'text/html' })).location).toBe('/auth/login?return=%2F')
    expect((await read('/@vite/client')).status).toBe(401)
    expect((await read('/auth/login')).location).toBe('/fixture-provider')
    const cookies = { cookie: cookie + '; unrelated=omit' }
    expect((await read('/', cookies)).text).toContain('Explorer fixture')
    expect(JSON.parse((await read('/api/account', cookies)).text)).toEqual({ id: 'fixture', username: 'Example' })
    const post = (path: string, headers: Record<string, string>) =>
      new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
        request(base + '/auth/passkey/' + path, { method: 'POST', headers: { host, ...headers } }, (res) => {
          res.resume()
          resolve({
            status: res.statusCode ?? 0,
            cookies: (res.headers['set-cookie'] || []).map((item) => item.split('=', 1)[0]!),
          })
        })
          .on('error', reject)
          .end('{}')
      })
    const mixed =
      cookie + '; ' + challenge + '=attempt; __Host-intelligents-8444.passkey_challenge=other; unrelated=omit'
    const sessionName = cookie.split('=', 1)[0]!
    for (const [path, incoming, outgoing] of [
      ['generate-authenticate-options', '', [challenge]],
      ['verify-authentication', challenge + '=attempt', [sessionName]],
      ['generate-register-options', cookie, [challenge]],
      ['verify-registration', cookie + '; ' + challenge + '=attempt', []],
      ['list-user-passkeys', cookie, []],
    ] as const) {
      expect(
        await post(path, {
          cookie: mixed,
          origin,
          'sec-fetch-site': 'same-origin',
          'x-explorer-origin': 'https://other.test',
        }),
      ).toEqual({ status: 200, cookies: outgoing })
      expect(observedPasskeys.at(-1)).toEqual({ path: '/auth/passkey/' + path, cookie: incoming, origin })
    }
    const forwarded = observedPasskeys.length
    for (const headers of [{}, { origin: 'https://other.test' }, { origin, 'sec-fetch-site': 'same-site' }]) {
      expect((await post('generate-authenticate-options', { cookie: mixed, ...headers })).status).toBe(403)
    }
    expect(observedPasskeys.length).toBe(forwarded)
    const upgrade = (session: string) =>
      new Promise<boolean>((resolve, reject) => {
        const req = get(base + '/?token=' + vite.config.webSocketToken, {
          headers: {
            host,
            origin,
            cookie: session,
            Upgrade: 'websocket',
            Connection: 'Upgrade',
            'Sec-WebSocket-Version': 13,
            'Sec-WebSocket-Protocol': 'vite-hmr',
            'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
          },
        })
        req.setTimeout(3000, () => {
          req.destroy()
          reject(new Error('Live reload timed out.'))
        })
        req.on('upgrade', (_, socket) => {
          socket.destroy()
          resolve(true)
        })
        req.on('error', () => resolve(false))
      })
    expect(await upgrade('')).toBe(false)
    expect(await upgrade(cookie)).toBe(true)
  } finally {
    await vite.close()
    await new Promise<void>((resolve) => backend.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
