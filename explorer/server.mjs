/**
 * Entry point of the `app` container in `compose.yaml`.
 * - Sign-in: OIDC providers when `EXPLORER_OIDC_ISSUER` or `EXPLORER_OIDC_CLIENT_FILE` is set ([docs/sign-in.md](../docs/sign-in.md)).
 *   Otherwise one local owner with a password and optional passkeys (`app/server/local-sign-in.ts`).
 * - Ask: `ASK_BASE_URL` and `ASK_API_KEY_FILE`. The older names `PROXY_BASE_URL` and `PROXY_KEY_FILE` still work.
 */
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createApp } from './lib/app.mjs'
import { AgentTokenStore } from './lib/agent-tokens.mjs'

const env = process.env
for (const name of ['EXPLORER_PASSWORD', 'IDB_READER_PASSWORD']) {
  if (!env[name]) {
    console.error(`${name} is not set. The explorer does not start without it.`)
    process.exit(1)
  }
}

const port = Number(env.PORT ?? 8080)
let identity
const accountDirectory = env.ASK_CONNECTOR_DIR ?? '/var/lib/ask-connectors'
if (env.EXPLORER_OIDC_ISSUER || env.EXPLORER_OIDC_CLIENT_FILE) {
  const module = env.IDB_IDENTITY_MODULE
    ? pathToFileURL(env.IDB_IDENTITY_MODULE)
    : new URL('./server-ai/identity.mjs', import.meta.url)
  const { createIdentity } = await import(module.href)
  let credentials
  try {
    credentials = JSON.parse(await readFile(env.EXPLORER_OIDC_CLIENT_FILE, 'utf8'))
  } catch {
    throw new Error('Cannot read the Explorer OIDC client file. Check its mount and JSON format.')
  }
  identity = await createIdentity({
    issuer: credentials.googleOnly === true ? undefined : env.EXPLORER_OIDC_ISSUER,
    clientId: credentials.googleOnly === true ? undefined : credentials.client_id,
    secret: credentials.googleOnly === true ? undefined : credentials.client_secret,
    googleMigrationOwners: credentials.googleMigrationOwners,
    allowedEmails: credentials.allowedEmails,
    ownerEmails: credentials.ownerEmails,
    additionalProviders: credentials.googleOnly === true ? [] : credentials.additionalProviders,
    emailVerificationOriginTrials: credentials.emailVerificationOriginTrials,
    googleOneTapClientId: credentials.googleOneTapClientId,
    origins: (env.EXPLORER_ORIGINS || '').split(',').map((origin) => origin.trim()),
    directory: accountDirectory,
  })
} else if (env.EXPLORER_ORIGINS) {
  const module = env.IDB_IDENTITY_MODULE
    ? pathToFileURL(env.IDB_IDENTITY_MODULE)
    : new URL('./server-ai/identity.mjs', import.meta.url)
  const { createIdentity } = await import(module.href)
  identity = await createIdentity({
    localPassword: true,
    origins: env.EXPLORER_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    directory: accountDirectory,
  })
}
const agentTokens = identity && new AgentTokenStore(accountDirectory)
const server = createApp({
  identity,
  agentTokens,
  queriesDir: env.IDB_QUERIES_DIR ?? '/queries',
  clickhouseUrl: env.CLICKHOUSE_URL ?? 'http://db:8123',
  readerPassword: env.IDB_READER_PASSWORD,
  explorerPassword: env.EXPLORER_PASSWORD,
  agentPassword: env.IDB_AGENT_PASSWORD,
  proxyBaseUrl: env.ASK_BASE_URL || env.PROXY_BASE_URL,
  proxyKeyFile: env.ASK_API_KEY_FILE || env.PROXY_KEY_FILE,
  aiModule: env.IDB_AI_MODULE,
  appDir: env.IDB_APP_DIR,
  mediaAttachmentsDir: env.IDB_T3_ATTACHMENTS_DIR,
  updaterKey: env.IDB_UPDATER_PASSWORD,
  curatorPassword: env.IDB_CURATOR_PASSWORD,
})
server.once('close', () => agentTokens?.close())

/** `HOST` lets `mise run dev` listen on 127.0.0.1 only. The container keeps the default (all interfaces). */
const host = env.HOST || undefined
server.listen(port, host, () =>
  console.log(
    `explorer listening on ${host ?? ''}:${server.address().port}, queries from ${env.IDB_QUERIES_DIR ?? '/queries'}`,
  ),
)

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
  })
}
