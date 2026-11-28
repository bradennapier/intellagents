/** @packageDocumentation Manage external service sign-ins for the verified explorer account. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { accountId } from './account'
import { ConnectorId, CONNECTOR_NAMES, connectorIdSchema } from '../shared/connectors'
import {
  accessToken,
  callbackUri,
  endpoints,
  finishConnector,
  providerFetch,
  scopes,
  setupRequired,
  startConnector,
} from './connector-oauth'
import { ConnectorStore, digest, randomSecret } from './connector-store'
import { RequestError, jsonResponse } from './errors'

let store: ConnectorStore | undefined
export function connectorStore(): ConnectorStore {
  return (store ??= new ConnectorStore(process.env.ASK_CONNECTOR_DIR ?? join(homedir(), '.local/state/ask-connectors')))
}

export function connectorOwner(req: IncomingMessage): string {
  // Old rows use an unprefixed SHA-256 digest of a browser cookie.
  return 'account:' + accountId(req)
}

function cookieSecret(req: IncomingMessage, name: string): string | undefined {
  const matches = req.headers.cookie?.split(/;\s*/).filter((item) => item.startsWith(name + '='))
  const secret = matches?.length === 1 ? matches[0]?.slice(name.length + 1) : undefined
  return secret && /^[a-zA-Z0-9_-]{43}$/.test(secret) ? secret : undefined
}

/** Recheck the saved grant before every request and keep its token on the fixed provider host. */
export function connectorFetch(
  db: ConnectorStore,
  owner: string,
  id: ConnectorId,
  revision: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): typeof fetch {
  const remote = providerFetch(id, fetcher)
  return async (input, init) => {
    const request = new Request(input, init)
    if (new URL(request.url).origin !== new URL(endpoints[id]).origin)
      throw new RequestError('The service requested an unexpected MCP address.')
    const headers = new Headers(request.headers)
    const token = await accessToken(db, owner, id, revision, fetcher)
    headers.set('Authorization', 'Bearer ' + token)
    const args = { headers, signal: AbortSignal.any([signal, request.signal]) }
    // A tool request can change remote data. Only discovery may retry after a rejected token.
    const canRetry =
      request.method === 'POST' &&
      (await request
        .clone()
        .json()
        .then((body) => ['initialize', 'tools/list'].includes(body?.method))
        .catch(() => false))
    const snapshot = canRetry ? request.clone() : undefined
    const response = await remote(request, args)
    if (response.status === 401 && snapshot) {
      await response.body?.cancel()
      headers.set('Authorization', 'Bearer ' + (await accessToken(db, owner, id, revision, fetcher, token)))
      return remote(snapshot, args)
    }
    return response
  }
}

export async function handleConnectors(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  body?: unknown,
  store?: ConnectorStore,
  fetcher = fetch,
): Promise<void> {
  const owner = connectorOwner(req)
  const origin =
    'explorerAccountOrigin' in req && typeof req.explorerAccountOrigin === 'string'
      ? req.explorerAccountOrigin
      : undefined
  const db = store ?? connectorStore()
  const legacyCookie = cookieSecret(req, '__Host-ask-connector-owner')
  const legacy = legacyCookie && digest(legacyCookie)
  if (pathname === '/api/ai/connectors' && req.method === 'GET') {
    return jsonResponse(
      res,
      Object.values(ConnectorId).map((id) => {
        const detail = setupRequired(id)
        const connected = !!db.revision(owner, id)
        const status = connected ? 'connected' : detail ? 'setup-required' : 'disconnected'
        return {
          id,
          status,
          requestedScope: scopes[id],
          canImport: Boolean(legacy && db.revision(legacy, id) && !connected),
          redirectUri: callbackUri(id, origin),
          ...(detail && { detail }),
        }
      }),
    )
  }
  const route = /^\/api\/ai\/connectors\/([a-z]+)(?:\/(connect|callback|import))?$/.exec(pathname)
  const service = connectorIdSchema.safeParse(route?.[1])
  if (!service.success) throw new RequestError('This connector route does not exist.', 404)
  const id = service.data
  const cookie = '__Host-ask-signin-' + id
  if (route?.[2] === 'import' && req.method === 'POST') {
    z.strictObject({ consent: z.literal(true) }).parse(body)
    if (!legacy) throw new RequestError('Open intellagents Settings in the browser that holds the old connection.', 409)
    db.importGrant(legacy, owner, id)
    return jsonResponse(res, { ok: true })
  }
  const redirectUri = callbackUri(id, origin)
  if (route?.[2] === 'connect' || route?.[2] === 'callback') {
    if (!origin) throw new RequestError('Sign in on a registered intellagents site to connect a service.', 403)
    if (origin !== new URL(redirectUri).origin)
      throw new RequestError(`Open ${new URL('/settings', redirectUri).href} to connect ${CONNECTOR_NAMES[id]}.`, 409)
  }
  if (route?.[2] === 'connect' && req.method === 'POST') {
    try {
      const secret = randomSecret()
      const result = await startConnector(db, owner, id, digest(JSON.stringify([secret, origin])), fetcher, redirectUri)
      res.setHeader('Set-Cookie', `${cookie}=${secret}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`)
      return jsonResponse(res, result)
    } catch (error) {
      if (error instanceof RequestError) throw error
      throw new RequestError(
        `Could not start ${CONNECTOR_NAMES[id]} sign-in. Check the provider configuration and try again.`,
        502,
      )
    }
  }
  if (route?.[2] === 'callback' && req.method === 'GET') {
    const query = new URL(req.url ?? '/', callbackUri(id)).searchParams
    const secret = cookieSecret(req, cookie)
    if (!secret) throw new RequestError('Finish sign-in in the browser where you started it.')
    try {
      await finishConnector(db, owner, id, query, digest(JSON.stringify([secret, origin])), fetcher, redirectUri)
    } catch (error) {
      if (error instanceof RequestError) throw error
      throw new RequestError(
        `${CONNECTOR_NAMES[id]} did not accept the sign-in. Check the callback URL and try again.`,
        502,
      )
    }
    res.setHeader('Set-Cookie', `${cookie}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`)
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    res.end(`${CONNECTOR_NAMES[id]} is connected. Close this tab and return to intellagents Settings.`)
    return
  }
  if (route?.[2] === undefined && req.method === 'DELETE') {
    return jsonResponse(res, { ok: true, settings: db.disconnect(owner, id) })
  }
  throw new RequestError('This method is unavailable for this connector route.', 405)
}
