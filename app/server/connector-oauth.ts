/** @packageDocumentation Sign in with a fixed MCP service using OAuth discovery, PKCE, and one-use browser state. */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/client'
import type { ConnectorId } from '../shared/connectors'
import { CONNECTOR_NAMES } from '../shared/connectors'
import { ConnectorStore, type ConnectorCredential } from './connector-store'
import { RequestError } from './errors'
import { EXPLORER_ORIGIN } from './links'

export const endpoints = {
  linear: 'https://mcp.linear.app/mcp',
  slack: 'https://mcp.slack.com/mcp',
  github: 'https://api.githubcopilot.com/mcp/',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
} satisfies Record<ConnectorId, string>

export const scopes = {
  linear: 'read write',
  github: 'repo read:org',
  slack: 'search:read.public channels:history channels:read users:read chat:write',
  cloudflare:
    'offline_access user:read account:read workers-scripts.read workers-scripts.write workers-observability.read',
} satisfies Record<ConnectorId, string>

export function callbackUri(service: ConnectorId, verifiedOrigin?: string): string {
  const canonical = process.env.ASK_PUBLIC_ORIGIN ?? EXPLORER_ORIGIN
  const fixed = service === 'github' || service === 'slack' || credentials(service) !== undefined
  return new URL(`/api/ai/connectors/${service}/callback`, fixed ? canonical : (verifiedOrigin ?? canonical)).href
}
function credentials(service: ConnectorId) {
  const prefix = `ASK_${service.toUpperCase()}_CLIENT`
  const id = process.env[`${prefix}_ID`]
  const secret = process.env[`${prefix}_SECRET`]
  return id && secret
    ? { client_id: id, client_secret: secret, token_endpoint_auth_method: 'client_secret_post' as const }
    : undefined
}
export function setupRequired(service: ConnectorId): string | undefined {
  if ((service === 'slack' || service === 'github') && !credentials(service)) {
    const prefix = `ASK_${service.toUpperCase()}_CLIENT`
    const app = service === 'slack' ? 'an internal or Marketplace Slack app' : 'a GitHub OAuth app'
    return `Register ${app} with the callback URL below. Set ${prefix}_ID and ${prefix}_SECRET on the intellagents server.`
  }
}

/** Redirects cannot carry bearer tokens or secrets to a different host. */
export function providerFetch(service: ConnectorId, fetcher: typeof fetch = fetch): typeof fetch {
  const origins = new Set([new URL(endpoints[service]).origin])
  if (service === 'github') origins.add('https://github.com')
  if (service === 'slack') origins.add('https://slack.com')
  return (input, init) => {
    const request = new Request(input, init)
    if (!origins.has(new URL(request.url).origin))
      throw new RequestError('The service returned an unexpected connection address.')
    return fetcher(request, {
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
    })
  }
}

function oauthProvider(service: ConnectorId, data: ConnectorCredential, state?: string) {
  const redirectUrl = data.redirectUri ?? callbackUri(service)
  let redirect: URL | undefined
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'intellagents',
      redirect_uris: [redirectUrl],
      response_types: ['code'],
      grant_types: service === 'github' ? ['authorization_code'] : ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: credentials(service) ? 'client_secret_post' : 'none',
    },
    ...(state ? { state: () => state } : {}),
    clientInformation: () => data.client ?? credentials(service),
    saveClientInformation: (info) => {
      data.client = info
    },
    tokens: () => data.tokens,
    saveTokens: (tokens) => {
      data.tokens = tokens
      if (tokens.expires_in !== undefined) data.expiresAt = Date.now() + tokens.expires_in * 1000
      else delete data.expiresAt
    },
    saveDiscoveryState: (discovery) => {
      data.discovery = discovery
    },
    discoveryState: () => data.discovery,
    saveCodeVerifier: (verifier) => {
      data.verifier = verifier
    },
    codeVerifier: () => {
      if (!data.verifier) throw new RequestError('Start sign-in again to generate a new verification code.')
      return data.verifier
    },
    redirectToAuthorization: (url) => {
      if (!state) throw new RequestError(`Connect ${CONNECTOR_NAMES[service]} again to renew access.`, 409)
      redirect = url
    },
  }
  return { provider, authorizationUrl: () => redirect }
}
function authOptions(service: ConnectorId, fetcher: typeof fetch) {
  // GitHub's discovery URL retains the trailing slash. Slack publishes metadata at its host root.
  const endpoint = new URL(endpoints[service])
  const path = service === 'slack' ? '' : endpoint.pathname
  return {
    serverUrl: endpoint,
    resourceMetadataUrl: new URL('/.well-known/oauth-protected-resource' + path, endpoint),
    scope: scopes[service],
    fetchFn: providerFetch(service, fetcher),
  }
}

export async function startConnector(
  store: ConnectorStore,
  owner: string,
  service: ConnectorId,
  browser: string,
  fetcher = fetch,
  redirectUri = callbackUri(service),
) {
  const setup = setupRequired(service)
  if (setup) throw new RequestError(setup, 409)
  const state = store.begin(owner, service, browser)
  const data: ConnectorCredential = { redirectUri }
  const { provider, authorizationUrl } = oauthProvider(service, data, state)
  await auth(provider, authOptions(service, fetcher))
  const url = authorizationUrl()
  // The browser must only receive the provider's consent URL. The SDK sets the S256 challenge and the state above.
  const consentOrigin =
    service === 'slack'
      ? 'https://slack.com'
      : service === 'github'
        ? 'https://github.com'
        : new URL(endpoints[service]).origin
  if (
    !url ||
    url.origin !== consentOrigin ||
    url.searchParams.get('state') !== state ||
    url.searchParams.get('code_challenge_method') !== 'S256' ||
    !data.verifier
  )
    throw new RequestError('The provider could not start a secure sign-in.')
  store.ready(owner, service, state, data, browser)
  return { authorizationUrl: url.href }
}
export async function finishConnector(
  store: ConnectorStore,
  owner: string,
  service: ConnectorId,
  query: URLSearchParams,
  browser: string,
  fetcher = fetch,
  redirectUri = callbackUri(service),
) {
  const state = query.get('state') ?? ''
  const data = store.take(owner, service, state, browser)
  if (data.redirectUri !== redirectUri)
    throw new RequestError('Finish sign-in on the intellagents site where you started it.')
  const code = query.get('code')
  if (!code || query.has('error'))
    throw new RequestError('Sign-in did not finish. Return to intellagents Settings and connect again.')
  const iss = query.get('iss')
  const result = await auth(oauthProvider(service, data).provider, {
    ...authOptions(service, fetcher),
    authorizationCode: code,
    ...(iss ? { iss } : {}),
  })
  if (result !== 'AUTHORIZED' || !data.tokens?.access_token)
    throw new RequestError('The provider did not issue an access token.')
  delete data.verifier
  store.finish(owner, service, state, data, browser)
}

const refreshes = new Map<string, Promise<string>>()
export async function accessToken(
  store: ConnectorStore,
  owner: string,
  service: ConnectorId,
  revision: string,
  fetcher: typeof fetch,
  rejected?: string,
): Promise<string> {
  const data = store.credential(owner, service, revision)
  const token = data.tokens?.access_token
  if (token && token !== rejected && (data.expiresAt === undefined || data.expiresAt > Date.now() + 10_000))
    return token
  if (!data.tokens?.refresh_token)
    throw new RequestError(`Connect ${CONNECTOR_NAMES[service]} again to renew access.`, 409)
  let renewal = refreshes.get(revision)
  if (!renewal) {
    renewal = (async () => {
      const result = await auth(oauthProvider(service, data).provider, authOptions(service, fetcher))
      if (result !== 'AUTHORIZED' || !data.tokens?.access_token)
        throw new RequestError(`Connect ${CONNECTOR_NAMES[service]} again to renew access.`, 409)
      store.refresh(owner, service, revision, data)
      return data.tokens.access_token
    })().finally(() => refreshes.delete(revision))
    refreshes.set(revision, renewal)
  }
  return renewal
}
