import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkBasicAuth } from './auth.mjs'
import { manageAgentTokens, TOKENS_PATH } from './agent-tokens.mjs'
import { ClickHouseError, queryClickHouse } from './clickhouse.mjs'
import { ParamError, buildParams, isQueryName, loadQueries } from './queries.mjs'
import { MEDIA_PATH, createMediaRoutes, isUnknownTable } from './media.mjs'
import { UPDATE_PATH, UpdateHttpError, createUpdates, isUpdaterPath } from './updates.mjs'

/** Most rows that one API answer sends to the browser. */
export const ROW_CAP = 10000
const MAX_BODY = 256 * 1024
const MAX_CHAT_BODY = 32 * 1024 * 1024
const EXPLORER_ROOT = fileURLToPath(new URL('../', import.meta.url))

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.md': 'text/plain; charset=utf-8',
}

/**
 * The page loads only its own files and calls only this server.
 * - Chart.js and the page set styles through the CSSOM, which `style-src 'self'` allows.
 * - Trusted Types: no page code writes to an HTML sink. Markdown goes through `Element.setHTML()`; only the
 *   DOMPurify fallback (browsers without `setHTML`) uses a policy, and DOMPurify names it `dompurify`.
 */
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types dompurify",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
}

/**
 * CSP for the React app at `/` (ask-agent spec M3 step 7, unified-explorer spec U5: not published, see docs/specs/README.md).
 * - `style-src 'unsafe-inline'`: Mermaid 12 puts a `<style>` element inside each diagram SVG; without it diagrams render as black boxes.
 * - `style-src-attr 'unsafe-inline'`: TanStack Charts puts a `style` attribute on its root `<svg>`.
 * - Scripts stay `'self'` with Trusted Types; the `default` policy (app/src/trusted-types.ts) runs DOMPurify and defines `createHTML` only.
 * - `frame-src 'self'`: the media viewer shows a recorded PDF from `/api/media/*` in a frame (explorer/lib/media.mjs).
 * - `/api/*` and `/healthz` keep {@link SECURITY_HEADERS}.
 */
const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types dompurify default"

const API_PATH = /^\/api(?:\/|$)/
/** A private install: no crawler may index any page. Served without a sign-in. */
const ROBOTS_TXT = 'User-agent: *\nDisallow: /\n'
/**
 * Tells an agent how to use this install ([llms.txt](https://llmstxt.org/) form). Served without a sign-in.
 * @see docs/agent-access.md for the token and MCP details.
 */
const LLMS_TXT = `# intellagents

> A private app that stores the Claude Code and Codex session history of its owner. Every page and API needs the owner's sign-in or an agent token.

Ask the owner for an agent token. The owner creates one in Settings, Agent tokens. Send it as \`Authorization: Bearer <token>\`.

## Agent access

- [Agent access guide](https://github.com/bradennapier/intellagents/blob/main/docs/agent-access.md): tokens, the HTTP API and MCP.
- [MCP endpoint](/api/ai/mcp): Streamable HTTP. Tools: \`list_queries\`, \`run_saved_query\`.
- [Saved queries](/api/queries): the list of queries. \`POST /api/query\` with \`{"name": "...", "params": {...}}\` runs one.

## Optional

- In a signed-in browser tab with WebMCP, the same two tools work without a token.
`
/**
 * The site icons in the app folder (`app/public/`), served without a sign-in.
 * - The sign-in pages and a phone home-screen icon load them before a browser has a session.
 */
const PUBLIC_ICON_PATHS = new Set(['/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png'])
/** Where the app lived before U5. Every path under it answers 308 ({@link appRedirectPath}). */
const OLD_APP_PATH = /^\/app(?:\/|$)/

/**
 * The route of an old `/app/*` path (spec unified-explorer U5, behavior row 4).
 * - `/app` and `/app/` → `/charts` (the gallery's old home, and what `link_to` built for Charts before U5); `/app/<p>` → `/<p>`.
 * - Leading slashes collapse to one, so `/app//host` can never become a protocol-relative `Location`.
 * <agent>The client matcher maps the same paths: `legacyAppPath` in `app/src/shell/nav.ts`. Change both together.</agent>
 */
export function appRedirectPath(pathname) {
  const rest = pathname.slice('/app'.length).replace(/^\/+/, '/')
  return rest === '' || rest === '/' ? '/charts' : rest
}

/**
 * SQL that names an Ask thread table, or can reach the ai database through a table function. A thread can be private to one account (app/shared/threads.ts),
 * and `reader` can read every table, so the SQL page refuses it.
 * - `ai.calls` (the AI call log) names accounts and Ask threads, so it has the same rule.
 * - `runAdHoc` tests the text and the ClickHouse form of the text (`formatQuerySingleLine`): that form has no comments and one spelling for each name,
 *   so a comment between `ai` and `.messages`, or an escaped name, cannot hide a thread table.
 * - merge, loop, mergeTreeIndex and mergeTreeProjection need a quoted database name other than ai: a bare name can be a WITH alias, and an expression can build "ai".
 * - A match in a string also refuses: that only refuses more. The Ask tools have the same rule in app/server/sql-guard.ts.
 * <agent>A text check is a stopgap. A ClickHouse user for the SQL page with no SELECT on these ai tables closes it: that is a production grant change and needs the owner's approval.</agent>
 */
const ASK_THREAD_SQL =
  /\bai[`"]?\s*\.\s*[`"]?(?:threads|messages|stream_runs|stream_chunks|calls)\b|\b(?:merge|loop|mergeTreeIndex|mergeTreeProjection)\s*\(\s*(?!'(?!ai')[^'\\]*'\s*,)/i
const ASK_THREAD_REFUSAL =
  "Ask threads can be private to one account. The SQL page cannot use ai.threads, ai.messages, ai.stream_runs, ai.stream_chunks or ai.calls. Give merge, loop, mergeTreeIndex and mergeTreeProjection a quoted database name other than ai, for example merge('idb', '^parts$')."

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** Writes one whole answer. Writes nothing when the client closed the connection first. */
function send(res, status, body, headers = {}) {
  if (res.destroyed) return
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': res.getHeader('Content-Security-Policy') ?? SECURITY_HEADERS['Content-Security-Policy'],
    'Content-Type':
      typeof body === 'string' || Buffer.isBuffer(body)
        ? 'text/plain; charset=utf-8'
        : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(res.req.method === 'HEAD' ? undefined : data)
}

async function readJson(req, maxBody = MAX_BODY, allowEmpty = false) {
  const isJson = /^application\/json\b/i.test(req.headers['content-type'] ?? '')
  if (!isJson && !allowEmpty) throw new HttpError(415, 'Send the request body as application/json.')
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBody) {
      req.pause()
      throw new HttpError(413, `The request body is larger than ${maxBody} bytes.`)
    }
    chunks.push(chunk)
  }
  if (size === 0 && allowEmpty) return {}
  if (!isJson) throw new HttpError(415, 'Send the request body as application/json.')
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object')
    return body
  } catch {
    throw new HttpError(400, 'The request body is not a JSON object.')
  }
}

/** Shapes ClickHouse JSON output for the browser and applies the row cap. */
function toResult(json, extra = {}) {
  const truncated = json.data.length > ROW_CAP
  return {
    columns: json.meta.map(({ name, type }) => ({ name, type })),
    rows: truncated ? json.data.slice(0, ROW_CAP) : json.data,
    truncated,
    rowCap: ROW_CAP,
    elapsedMs: Math.round((json.statistics?.elapsed ?? 0) * 1000),
    rowsRead: json.statistics?.rows_read ?? null,
    bytesRead: json.statistics?.bytes_read ?? null,
    ...extra,
  }
}

/** Drops a trailing `;` and blank space: ClickHouse HTTP runs one statement. */
const trimSql = (sql) => sql.trim().replace(/;\s*$/, '')

/**
 * The `@optional` tables of a saved query that a ClickHouse error names as unknown (code 60), else null.
 * - Only a listed table counts, so a wrong table name in the SQL still fails.
 */
function missingTablesOf(query, error) {
  if (!query.optional.length || !isUnknownTable(error)) return null
  const names = new Set(error.message.match(/\w+(?:\.\w+)*/g))
  const missing = query.optional.filter((table) => names.has(table))
  return missing.length ? missing : null
}

/**
 * Builds the explorer HTTP server (not yet listening).
 * @param {object} config
 * @param {string} config.queriesDir - folder with the saved `*.sql` files (`IDB_QUERIES_DIR`)
 * @param {string} config.clickhouseUrl - for example `http://db:8123`
 * @param {string} config.readerPassword - password of the ClickHouse user `reader`
 * @param {string} config.explorerPassword - Password for machine API clients
 * @param {string} [config.appDir] - the React app build (`app/dist`, released to `explorer/app`), served at `/`
 * @param {string} [config.mediaAttachmentsDir] - the T3 Code attachment folder, read only by a preview server on the T3 machine (`IDB_T3_ATTACHMENTS_DIR`)
 * @param {() => number} [config.now] - the clock of the update rules (`Date.now` by default). Tests move it.
 * @param {string} [config.updaterKey] - `IDB_UPDATER_PASSWORD`, the key that signs the requests of the host updater. Empty: `/api/updater/*` always answers 401.
 * @param {string} [config.curatorPassword] - `IDB_CURATOR_PASSWORD`, the database password of the session delete. Set: the server runs the due second passes of each delete at start and once a minute.
 */
export function createApp({
  queriesDir,
  clickhouseUrl,
  readerPassword,
  explorerPassword,
  identity,
  agentTokens,
  agentPassword,
  proxyBaseUrl,
  proxyKeyFile,
  telemetry,
  aiModule = path.join(EXPLORER_ROOT, 'server-ai/ai.mjs'),
  appDir = path.join(EXPLORER_ROOT, 'app'),
  log = console,
  mediaAttachmentsDir,
  now = Date.now,
  updaterKey,
  curatorPassword,
}) {
  if (!explorerPassword) throw new Error('explorerPassword is required')
  /** `signal`: the close signal of the browser request (`closed` in the server callback). Without it the query runs to its end. */
  const clickhouse = (sql, params, settings, signal) =>
    queryClickHouse({ url: clickhouseUrl, user: 'reader', password: readerPassword, sql, params, settings, signal })
  const handleMedia = createMediaRoutes({ clickhouseUrl, readerPassword, attachmentsDir: mediaAttachmentsDir })

  const updates = createUpdates({ key: updaterKey, now, send, readJson })

  let aiModulePromise

  /**
   * Loads the server module once, on the first Ask request. A missing file returns 503.
   * The module exports `async function handleAi(req, res, ctx)` and writes the response itself.
   * It streams the response for `/api/chat`.
   * `ctx` contains `{ pathname, method, body, config, log }`.
   * `body` is parsed JSON for non-GET requests and `undefined` for GET requests.
   * `config` contains the Ask database and proxy settings, with an optional separate read-only telemetry connection.
   * `log` is the explorer logger. The module must await its work so errors reach the request handler.
   */
  async function loadAi() {
    if (!aiModulePromise) {
      try {
        if (!(await stat(aiModule)).isFile()) throw new HttpError(503, 'The Ask agent is not deployed.')
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
          throw new HttpError(503, 'The Ask agent is not deployed.')
        throw error
      }
      aiModulePromise ??= import(pathToFileURL(aiModule).href)
    }
    return aiModulePromise
  }

  async function routeAi(req, res, pathname) {
    const site = req.headers['sec-fetch-site']
    const origin = req.headers.origin
    const nativeMcp = pathname === '/api/ai/mcp' && req.method === 'POST' && site === undefined && origin === undefined
    if (
      pathname === '/api/ai/mcp' &&
      origin !== undefined &&
      !req.explorerAccountOrigin &&
      origin !== `https://${req.headers.host}` &&
      origin !== `http://${req.headers.host}`
    ) {
      throw new HttpError(403, 'Use the explorer origin for MCP requests.')
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && site !== 'same-origin' && !nativeMcp) {
      throw new HttpError(403, 'Send Ask changes from the same origin.')
    }
    const module = await loadAi()
    const body =
      req.method === 'GET'
        ? undefined
        : await readJson(
            req,
            pathname === '/api/chat' ? MAX_CHAT_BODY : MAX_BODY,
            ['PATCH', 'DELETE'].includes(req.method),
          )
    try {
      await module.handleAi(req, res, {
        pathname,
        method: req.method,
        body,
        config: {
          clickhouseUrl,
          readerPassword,
          agentPassword,
          curatorPassword,
          proxyBaseUrl,
          proxyKeyFile,
          telemetry,
        },
        log,
      })
    } catch (error) {
      log.error(error)
      if (!res.headersSent) send(res, 500, { error: 'Internal error. See the explorer log.' })
      else if (!res.writableEnded) res.destroy()
    }
  }

  async function listQueries() {
    const queries = await loadQueries(queriesDir)
    return [...queries.values()].map(({ errors, ...q }) => ({ ...q, error: errors.length ? errors.join('; ') : null }))
  }

  /**
   * Runs one saved query for `POST /api/query` and the agent tools.
   * - A query with `@optional` tables that do not exist yet answers no rows and `missingTables` ({@link missingTablesOf}), not 400.
   */
  async function runSaved(body, signal) {
    const { name, params = {}, page = 0 } = body
    if (!isQueryName(name)) throw new HttpError(404, 'Unknown saved query.')
    const queries = await loadQueries(queriesDir)
    const query = queries.get(name)
    if (!query) throw new HttpError(404, `Unknown saved query "${name}".`)
    if (query.errors.length)
      throw new HttpError(500, `The saved query ${name} is not valid: ${query.errors.join('; ')}`)
    const chParams = buildParams(query, params)
    const settings = { log_comment: `explorer:${name}` }
    const extra = {}
    if (query.paged) {
      if (!Number.isSafeInteger(page) || page < 0 || page > 1e6)
        throw new ParamError('page must be a whole number from 0.')
      Object.assign(settings, { limit: String(query.paged), offset: String(page * query.paged) })
      Object.assign(extra, { page, pageSize: query.paged })
    } else {
      settings.limit = String(ROW_CAP + 1)
    }
    const chosen = {
      group: chParams.group ?? null,
      split: chParams.split ?? null,
      sort: chParams.sort ?? null,
      metric: chParams.metric ?? null,
    }
    let json
    try {
      json = await clickhouse(trimSql(query.sql), chParams, settings, signal)
    } catch (error) {
      const missingTables = missingTablesOf(query, error)
      if (!missingTables) throw error
      return toResult({ meta: [], data: [] }, { name, ...chosen, ...extra, missingTables })
    }
    return toResult(json, { name, ...chosen, ...extra })
  }

  /**
   * The SQL as ClickHouse prints it, for the {@link ASK_THREAD_SQL} check.
   * - The text goes in a string literal of the POST body, escaped so that ClickHouse reads it back unchanged. A query parameter would unescape its backslashes, and the formatter would then read another text.
   * - A text that ClickHouse cannot parse fails here, with the ClickHouse message of the query itself, so no unchecked text runs.
   */
  async function formattedSql(sql, signal) {
    const literal = sql.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    try {
      const json = await clickhouse(
        `SELECT formatQuerySingleLine('${literal}') AS sql`,
        {},
        { max_query_size: '16777216', log_comment: 'explorer:adhoc-check' },
        signal,
      )
      const text = json.data[0]?.sql
      return typeof text === 'string' ? text : sql
    } catch (error) {
      if (error instanceof ClickHouseError)
        error.message = error.message.replace(/: In scope SELECT formatQuerySingleLine\([\s\S]*\) AS sql\./, '.')
      throw error
    }
  }

  async function runAdHoc(body, signal) {
    if (typeof body.sql !== 'string' || !body.sql.trim()) throw new HttpError(400, 'Write a SQL query first.')
    const sql = trimSql(body.sql)
    if (ASK_THREAD_SQL.test(sql) || ASK_THREAD_SQL.test(await formattedSql(sql, signal)))
      throw new HttpError(400, ASK_THREAD_REFUSAL)
    return toResult(await clickhouse(sql, {}, { limit: String(ROW_CAP + 1), log_comment: 'explorer:adhoc' }, signal))
  }

  const savedReads = new Map([
    ['GET /api/queries', async () => ({ queries: await listQueries() })],
    ['POST /api/query', async (req, signal) => runSaved(await readJson(req), signal)],
  ])

  /**
   * Serves one file of `root`.
   * @param {string} encodedRel - the URL path below the mount point, still percent-encoded. `''` serves `index.html`.
   * @param {boolean} clientRoutes - a path without an extension gets `index.html`, so router URLs (and `/missing`) load the app.
   */
  async function serveStatic(req, res, root, encodedRel, clientRoutes) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.')
    let rel
    try {
      rel = decodeURIComponent(encodedRel) || 'index.html'
    } catch {
      throw new HttpError(404, 'Not found.')
    }
    const base = path.resolve(root)
    let file = path.resolve(base, rel)
    if (file !== base && !file.startsWith(base + path.sep)) throw new HttpError(404, 'Not found.')
    if (clientRoutes && !path.extname(rel)) file = path.join(base, 'index.html')
    const type = CONTENT_TYPES[path.extname(file)]
    if (!type) throw new HttpError(404, 'Not found.')
    let data
    try {
      data = await readFile(file)
    } catch {
      throw new HttpError(404, 'Not found.')
    }
    send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
  }

  async function handle(req, res, signal) {
    const { pathname, search } = new URL(req.url, 'http://localhost')
    const savedRead = savedReads.get(req.method + ' ' + pathname)
    const authorization = req.headers.authorization
    // A proxy can combine multiple Authorization headers. Only one credential can authorize a request.
    if (req.headersDistinct.authorization?.length > 1 || authorization?.includes(',')) {
      return send(res, 401, { error: 'Send one Authorization header.' })
    }
    if (/^Bearer\b/i.test(authorization ?? '')) {
      const owner = agentTokens?.ownerForBearer(authorization)
      if (!owner || !(await identity?.permitsAccount?.(owner))) {
        return send(
          res,
          401,
          { error: 'The agent token is invalid, expired, or no longer has access.' },
          { 'WWW-Authenticate': 'Bearer' },
        )
      }
      const { origin, 'sec-fetch-site': site } = req.headers
      if (
        (origin !== undefined && origin !== identity?.requestOrigin?.(req)) ||
        (site !== undefined && site !== 'same-origin')
      ) {
        return send(res, 403, { error: 'Send browser requests from the Explorer site.' })
      }
      if (savedRead) return send(res, 200, await savedRead(req, signal))
      if (pathname === '/api/ai/mcp' && req.method === 'POST') {
        res.setHeader('Cache-Control', 'no-store')
        const module = await loadAi()
        return module.handleAgentMcp(req, res, await readJson(req), { listQueries, runSaved })
      }
      return send(res, 403, { error: 'Agent tokens can only list and run saved queries.' })
    }
    if (isUpdaterPath(pathname)) return updates.handleUpdater(req, res, pathname)
    const machine = checkBasicAuth(authorization, explorerPassword)
    if (authorization !== undefined && !machine)
      return send(res, 401, { error: 'The Authorization header is invalid.' })
    if (pathname === '/healthz') return send(res, 200, 'ok\n')
    if (PUBLIC_ICON_PATHS.has(pathname)) return serveStatic(req, res, appDir, pathname.slice(1), false)
    if (pathname === '/robots.txt') return send(res, 200, ROBOTS_TXT, { 'Content-Type': 'text/plain; charset=utf-8' })
    if (pathname === '/llms.txt') return send(res, 200, LLMS_TXT, { 'Content-Type': 'text/markdown; charset=utf-8' })
    const isApi = API_PATH.test(pathname)
    if (!isApi) res.setHeader('Content-Security-Policy', APP_CSP)
    if (
      pathname === '/auth/login' ||
      ['/auth/google', '/auth/google/client.js', '/auth/one-tap/callback'].includes(pathname) ||
      pathname.startsWith('/auth/enroll/') ||
      pathname.startsWith('/auth/passkey/') ||
      pathname.startsWith('/auth/local/') ||
      /^\/auth\/callback(?:\/[a-z][a-z0-9-]{0,63})?$/.test(pathname) ||
      pathname === '/auth/logout'
    ) {
      if (!identity) return send(res, 503, 'Explorer sign-in is not configured.')
      return identity.handle(req, res, pathname, () => readJson(req, 64 * 1024))
    }
    // Machine credentials take precedence. A machine request never inherits a browser grant.
    const account = machine ? undefined : await identity?.account(req)
    if (account) {
      req.explorerAccountId = account.id
      // The display name, stored beside the ID on dashboard versions (app/server/dashboards-rest.ts accountName).
      req.explorerAccountName = account.username
      req.explorerAccountOrigin = identity.requestOrigin?.(req)
      // Read by app/server/account.ts isInstallOwner. An identity module with no isOwner gives false (fail closed).
      req.explorerInstallOwner = identity.isOwner?.(account.id) === true
      if (req.explorerAccountOrigin && req.headers.origin && req.headers.origin !== req.explorerAccountOrigin) {
        return send(res, 403, { error: 'Use the site where you signed in.' })
      }
    }
    const machineRoute =
      isApi &&
      (['/api/query', '/api/queries', '/api/sql', '/api/ai/mcp', '/api/chat', '/api/ai/models'].includes(pathname) ||
        /^\/api\/ai\/threads(?:\/[^/]+(?:\/messages)?)?$/.test(pathname))
    if (!account && !(machine && machineRoute)) {
      if (
        req.method === 'GET' &&
        req.headers.accept?.includes('text/html') &&
        (!isApi || pathname.endsWith('/callback'))
      ) {
        return send(res, 302, '', { Location: '/auth/login?return=' + encodeURIComponent(pathname + search) })
      }
      return send(res, 401, { error: 'Sign in to Explorer to continue.' })
    }
    if (
      savedRead &&
      req.headers['x-expected-account'] !== undefined &&
      req.headers['x-expected-account'] !== account?.id
    ) {
      return send(res, 409, { error: 'Your account changed. Reload the page to run this query.' })
    }
    if (pathname === '/api/account' && req.method === 'GET') return send(res, 200, account)
    if (pathname === TOKENS_PATH || pathname.startsWith(TOKENS_PATH + '/')) {
      return manageAgentTokens({ req, res, pathname, store: agentTokens, readJson, send })
    }
    if (pathname === UPDATE_PATH) return updates.handleUpdate(req, res)
    if (OLD_APP_PATH.test(pathname)) return send(res, 308, '', { Location: `${appRedirectPath(pathname)}${search}` })
    if (pathname === '/api/chat' || pathname === '/api/setup' || pathname.startsWith('/api/ai/'))
      return routeAi(req, res, pathname)
    if (MEDIA_PATH.test(pathname)) return handleMedia(req, res, new URL(req.url, 'http://localhost'), send, signal)
    if (isApi) {
      if (savedRead) return send(res, 200, await savedRead(req, signal))
      if (pathname === '/api/sql' && req.method === 'POST')
        return send(res, 200, await runAdHoc(await readJson(req), signal))
      throw new HttpError(404, 'Unknown API route.')
    }
    return serveStatic(req, res, appDir, pathname.slice(1), true)
  }

  /**
   * The second pass of a session delete must run also after a restart, so this timer does not wait for the first Ask request.
   * - `runDueDeletes` (app/server/session-delete.ts) reads the due rows of `idb.deleted_sessions`. It logs its own failures.
   */
  const runDueDeletes = () =>
    loadAi()
      .then((module) => module.runDueDeletes?.({ clickhouseUrl, curatorPassword }, log))
      .catch((error) => log.error('Session delete: the second pass did not start.', error?.message ?? error))
  const deleteTimer = curatorPassword ? setInterval(runDueDeletes, 60_000).unref() : undefined
  if (curatorPassword) setImmediate(runDueDeletes)

  /**
   * The AI jobs (spec settings-onboarding M5) check for work every 10 minutes. The first check comes 10 minutes after the start.
   * - `runAiJobs` (app/server/ai-jobs.ts) needs the `agent` user to write titles, summaries and hook analyses. It logs its own failures.
   */
  const runAiJobs = () =>
    loadAi()
      .then((module) =>
        module.runAiJobs?.(
          { clickhouseUrl, readerPassword, agentPassword, curatorPassword, proxyBaseUrl, proxyKeyFile, telemetry },
          log,
        ),
      )
      .catch((error) => log.error('AI jobs: the run did not start.', error?.message ?? error))
  const jobTimer = agentPassword ? setInterval(runAiJobs, 10 * 60_000).unref() : undefined

  const server = http.createServer((req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
    const started = Date.now()
    /**
     * Aborts when the connection closes before the whole answer: the page left, or TanStack Query cancelled the fetch.
     * - Each ClickHouse read of the request gets this signal, so its query stops.
     * - A proxy in front (Vite on 5240, `tailscale serve` on 8446) closes its upstream connection when the browser aborts.
     */
    const closed = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) closed.abort()
    })
    handle(req, res, closed.signal)
      .catch((error) => {
        if (closed.signal.aborted) return
        const status =
          error instanceof HttpError || error instanceof ClickHouseError || error instanceof UpdateHttpError
            ? error.status
            : error instanceof ParamError
              ? 400
              : 500
        if (status === 500) log.error(error)
        if (status === 413) {
          res.setHeader('Connection', 'close')
          res.once('finish', () => req.destroy())
        }
        if (!res.headersSent)
          send(res, status, {
            error:
              status === 500 && !(error instanceof HttpError) ? 'Internal error. See the explorer log.' : error.message,
          })
        else if (!res.writableEnded) res.destroy()
      })
      .finally(() => {
        /** `req.explorerQuiet`: a 200 answer that writes no log line (`updates.mjs`, rule 9). */
        if (req.url.startsWith('/api/') && !(req.explorerQuiet && res.statusCode === 200))
          log.log(
            `${req.method} ${req.url.split('?')[0]} ${closed.signal.aborted ? 'closed' : res.statusCode} ${Date.now() - started}ms`,
          )
      })
  })
  server.once('close', () => {
    clearInterval(deleteTimer)
    clearInterval(jobTimer)
  })
  return server
}
