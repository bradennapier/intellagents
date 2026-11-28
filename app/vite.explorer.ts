/**
 * @packageDocumentation Use the Explorer server's session for Vite pages, API calls, and live reload.
 * - Default: a local install. Vite on `http://localhost:5199` forwards to the app container on `http://localhost:$IDB_PORT`.
 * - Add `IDB_DEV_ORIGINS=http://localhost:5199` to `.env` and run `./intellagents up`, so the server accepts this origin.
 * - An HTTPS site: set `IDB_DEV_UPSTREAM`, `IDB_DEV_HOSTNAME` and `IDB_PUBLIC_PORT`.
 */
import { createServer, type IncomingMessage } from 'node:http'
import { authCookiePrefix } from './shared/auth-cookies.ts'
import { googlePromptCookie, googlePromptFinish } from './shared/google-one-tap.ts'
import { enrollmentCookie, enrollmentRoot, enrollmentRoutes } from './shared/email-enrollment.ts'
import { passkeyChallengeCookie, passkeyRoot, passkeyRoutes, samePasskeyOrigin } from './shared/passkeys.ts'
import { defineConfig, type Plugin, type ProxyOptions } from 'vite'

// Both browser sites must read the same connector store. Only the Explorer server holds the client secret.
export function explorerDevConfig(
  target = process.env.IDB_DEV_UPSTREAM ?? 'http://localhost:' + (process.env.IDB_PORT ?? '7317'),
  port = Number(process.env.IDB_PUBLIC_PORT ?? process.env.IDB_DEV_PORT ?? 5199),
) {
  const hostname = process.env.IDB_DEV_HOSTNAME ?? 'localhost'
  const secure = hostname !== 'localhost'
  const origin = new URL(`${secure ? 'https' : 'http'}://${hostname}:${port}`).origin
  const upgrades = createServer()
  const prefix = authCookiePrefix(origin)
  const sessionCookie = `${prefix}.session_token`
  const setupCookie = enrollmentCookie(new URL(origin).port)
  const challengeCookie = `${prefix}.${passkeyChallengeCookie}`
  function explorerCookies(req: IncomingMessage, pathname = '/api/account') {
    const allowed = new Set([sessionCookie])
    if (pathname === googlePromptFinish) allowed.add(googlePromptCookie(new URL(origin).port))
    if (pathname.startsWith(enrollmentRoot)) {
      allowed.clear()
      if (pathname !== enrollmentRoutes.script) allowed.add(setupCookie)
    }
    if (
      pathname === passkeyRoutes.authenticate ||
      pathname === passkeyRoutes.verify ||
      pathname === passkeyRoutes.login ||
      pathname === passkeyRoutes.script
    )
      allowed.clear()
    if (pathname === passkeyRoutes.verify || pathname === passkeyRoutes.save) allowed.add(challengeCookie)
    if (/^\/auth\/callback(?:\/[a-z][a-z0-9-]{0,63})?$/.test(pathname)) allowed.add(`${prefix}.state`)
    const connector =
      /^\/api\/ai\/connectors(?:\/(linear|github|slack|cloudflare)(?:\/(connect|callback|import))?)?$/.exec(pathname)
    if (connector) {
      if (!connector[1] || connector[2] === 'import') allowed.add('__Host-ask-connector-owner')
      if (connector[2] === 'callback') allowed.add('__Host-ask-signin-' + connector[1])
    }
    return (req.headers.cookie ?? '')
      .split(/;\s*/)
      .filter((item) => allowed.has(item.split('=', 1)[0] ?? ''))
      .join('; ')
  }
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    configure(server) {
      server.on('proxyRes', (response, req) => {
        const path = new URL(req.url ?? '/', origin).pathname
        if (!response.headers['set-cookie']) return
        if (path.startsWith(enrollmentRoot)) {
          response.headers['set-cookie'] = response.headers['set-cookie'].filter((cookie) =>
            cookie.startsWith(setupCookie + '='),
          )
          return
        }
        if (!path.startsWith(passkeyRoot)) return
        const name =
          path === passkeyRoutes.register || path === passkeyRoutes.authenticate
            ? challengeCookie
            : path === passkeyRoutes.verify
              ? sessionCookie
              : undefined
        response.headers['set-cookie'] = response.headers['set-cookie'].filter(
          (cookie) => name && cookie.startsWith(name + '='),
        )
      })
      server.on('proxyReq', (outgoing, incoming) => {
        outgoing.setHeader('x-explorer-origin', origin)
        outgoing.setHeader('cookie', explorerCookies(incoming, new URL(incoming.url ?? '/', origin).pathname))
      })
    },
  }

  async function session(req: IncomingMessage) {
    if (req.headers.host !== new URL(origin).host) return 403
    if (req.headers.authorization !== undefined) return 401
    const response = await fetch(target + '/api/account', {
      headers: { Cookie: explorerCookies(req), 'X-Explorer-Origin': origin },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    // During rollout the old server can answer with a page or Basic challenge.
    if (!response.ok) {
      await response.body?.cancel()
      return response.status === 401 ? 401 : 503
    }
    const account = await response.json()
    return typeof account?.id === 'string' && typeof account?.username === 'string' ? 200 : 503
  }
  const auth: Plugin = {
    name: 'explorer-session',
    configureServer(server) {
      server.httpServer?.on('upgrade', (req, socket, head) => {
        if (req.headers.origin !== origin) {
          socket.destroy()
          return
        }
        void session(req)
          .then((status) => {
            if (status === 200) upgrades.emit('upgrade', req, socket, head)
            else socket.destroy()
          })
          .catch(() => socket.destroy())
      })
      server.middlewares.use(async (req, res, next) => {
        if ((req.headersDistinct.authorization?.length ?? 0) > 1) {
          res.writeHead(401).end('Send one Authorization header.')
          return
        }
        if (req.headers.host !== new URL(origin).host) {
          res.writeHead(403).end('Use the Explorer site address.')
          return
        }
        const url = new URL(req.url ?? '/', origin)
        if (
          (url.pathname.startsWith(passkeyRoot) || url.pathname.startsWith(enrollmentRoot)) &&
          req.method === 'POST' &&
          !samePasskeyOrigin(origin, req.headers.origin, req.headers['sec-fetch-site'])
        ) {
          res.writeHead(403).end('Start the passkey request on this site.')
          return
        }
        if (/^\/(auth|api|classic)(\/|$)/.test(url.pathname)) return next()
        const status = await session(req).catch(() => 503)
        if (status === 200) {
          res.setHeader('Cache-Control', 'private, no-store')
          return next()
        }
        if (status === 401 && req.headers.accept?.includes('text/html')) {
          res
            .writeHead(302, {
              Location: '/auth/login?return=' + encodeURIComponent(url.pathname + url.search),
              'Cache-Control': 'no-store',
            })
            .end()
        } else
          res.writeHead(status).end(status === 401 ? 'Sign in to Explorer.' : 'Explorer could not check your session.')
      })
    },
  }

  return defineConfig({
    plugins: [auth],
    server: {
      host: '127.0.0.1',
      allowedHosts: [hostname],
      strictPort: true,
      port: Number(process.env.IDB_DEV_PORT ?? 5199),
      ws: { server: upgrades, host: hostname, clientPort: port, protocol: secure ? 'wss' : 'ws' },
      proxy: { '/api': proxy, '/classic': proxy, '/auth': proxy },
    },
  })
}
