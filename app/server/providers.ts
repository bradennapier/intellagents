/**
 * The model providers of the install and the model of each AI feature (spec settings-onboarding M2).
 * - The store is `providers.sqlite` in the app-state folder, next to `grants.sqlite`. The key file of the connector grants encrypts each key.
 * - Only an owner account reads or changes them ({@link isInstallOwner}). Every route needs a signed-in account.
 * <agent>Key rules: no answer, log or ClickHouse row gets a key. An answer gets a base address only for a provider with no key ({@link providerView}). Error messages here hold no key and no address.</agent>
 * @packageDocumentation
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  AiFeature,
  CLIPROXYAPI_ADDRESS,
  type DetectAnswer,
  DetectStatus,
  featureModelsSchema,
  type FeatureModels,
  INSTALLER_PROVIDER,
  type ModelChoice,
  NO_FEATURE_MODELS,
  PROVIDER_PROBLEM_TEXT,
  ProviderProblem,
  providerInputSchema,
  ProviderKind,
  ProviderPath,
  type ProvidersAnswer,
  type ProviderView,
} from '../shared/providers'
import { accountId, isInstallOwner } from './account'
import { encryptionKey } from './connector-store'
import { HttpMethod, HttpStatus, type ServerConfig } from './constants'
import { jsonResponse, RequestError } from './errors'
import { catalogRows, installerConnection, requestCatalog, type ProviderConnection } from './models'

/** A stored provider with its key in plain text. Server code only. */
interface StoredProvider {
  id: string
  name: string
  /** {@link ProviderKind.OpenAiCompatible} when the stored kind is not known ({@link ProviderProblem.Kind}). */
  kind: ProviderKind
  /** The normalized base address ({@link normalizeBase}). */
  baseUrl: string
  /** Empty for a provider with no key, and for a key that does not decrypt. */
  key: string
  /** Set when the server cannot use the row. {@link providerConnections} leaves such a row out. */
  problem?: ProviderProblem
}

const kindSchema = z.enum(ProviderKind)
const BAD_ADDRESS =
  'Enter a base address that starts with http:// or https://, with no user name, password, query or #. For example https://openrouter.ai/api.'
/** The host names of the computer itself: `localhost`, `localhost.`, `0.0.0.0`, `127.0.0.0/8`, `[::1]` and `127.0.0.0/8` mapped to IPv6, in the form that `URL` gives. */
const LOOPBACK = /^(localhost\.?|0\.0\.0\.0|127(\.\d{1,3}){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/

/**
 * The address as the app container sees it: in a container, a loopback host is the container itself.
 * - The rule of `container_address` in `./intellagents`, for every loopback host name and in any case.
 * - `ASK_LOCAL_HOST` replaces `host.docker.internal`, for a server that runs outside Docker.
 */
export function containerAddress(base: string): string {
  const url = URL.parse(base)
  if (!url || !LOOPBACK.test(url.hostname)) return base
  url.hostname = process.env.ASK_LOCAL_HOST || 'host.docker.internal'
  return url.href.replace(/\/+$/, '')
}

/** The stored form of a base address: no `/` or `/v1` at the end, and {@link containerAddress}. Another form gets 400. */
export function normalizeBase(input: string): string {
  let base = input.trim().replace(/\/+$/, '')
  if (base.endsWith('/v1')) base = base.slice(0, -3).replace(/\/+$/, '')
  const url = /[?#]/.test(base) ? null : URL.parse(base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new RequestError(BAD_ADDRESS)
  return containerAddress(base)
}

export class ProviderStore {
  readonly db: DatabaseSync
  private readonly secret: Buffer
  constructor(directory: string) {
    this.secret = encryptionKey(directory)
    const path = join(directory, 'providers.sqlite')
    this.db = new DatabaseSync(path)
    chmodSync(path, 0o600)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, base_url TEXT NOT NULL, key BLOB, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS feature_models (feature TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, updated_at INTEGER NOT NULL);
    `)
  }

  private seal(id: string, key: string): Buffer | null {
    if (!key) return null
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.secret, iv)
    cipher.setAAD(Buffer.from(JSON.stringify(['provider', id])))
    const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
  }
  private open(id: string, value: unknown): string {
    if (!(value instanceof Uint8Array)) return ''
    const decipher = createDecipheriv('aes-256-gcm', this.secret, value.subarray(0, 12))
    decipher.setAAD(Buffer.from(JSON.stringify(['provider', id])))
    decipher.setAuthTag(value.subarray(12, 28))
    return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
  }
  /** One row. It never throws for a key that does not decrypt or an unknown kind: it sets `problem`. */
  private provider(row: Record<string, unknown>): StoredProvider {
    const id = String(row.id)
    const kind = kindSchema.safeParse(row.kind)
    let key = ''
    let problem: ProviderProblem | undefined = kind.success ? undefined : ProviderProblem.Kind
    try {
      key = this.open(id, row.key)
    } catch {
      problem = ProviderProblem.Key
    }
    return {
      id,
      name: String(row.name),
      kind: kind.success ? kind.data : ProviderKind.OpenAiCompatible,
      baseUrl: String(row.base_url),
      key,
      ...(problem && { problem }),
    }
  }
  private transaction(action: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      action()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  list(): StoredProvider[] {
    return this.db
      .prepare('SELECT id, kind, name, base_url, key FROM providers ORDER BY created_at, id')
      .all()
      .map((row) => this.provider(row))
  }
  get(id: string): StoredProvider | undefined {
    const row = this.db.prepare('SELECT id, kind, name, base_url, key FROM providers WHERE id=?').get(id)
    return row ? this.provider(row) : undefined
  }
  /** True when the row exists. It reads no key. */
  exists(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM providers WHERE id=?').get(id) !== undefined
  }
  create(input: Omit<StoredProvider, 'id' | 'problem'>): StoredProvider {
    const provider = { ...input, id: randomBytes(9).toString('base64url') }
    const now = Date.now()
    this.db
      .prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?)')
      .run(provider.id, provider.kind, provider.name, provider.baseUrl, this.seal(provider.id, provider.key), now, now)
    return provider
  }
  update(provider: Omit<StoredProvider, 'problem'>): void {
    this.db
      .prepare('UPDATE providers SET kind=?, name=?, base_url=?, key=?, updated_at=? WHERE id=?')
      .run(
        provider.kind,
        provider.name,
        provider.baseUrl,
        this.seal(provider.id, provider.key),
        Date.now(),
        provider.id,
      )
  }
  /** Removes the provider and the feature models that use it. */
  remove(id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM providers WHERE id=?').run(id)
      this.db.prepare('DELETE FROM feature_models WHERE provider=?').run(id)
    })
  }
  /** The stored choices, also those of a provider that no longer exists. Use {@link featureModels} for the choices in effect. */
  features(): FeatureModels {
    const features = { ...NO_FEATURE_MODELS }
    const names = new Set<string>(Object.values(AiFeature))
    for (const row of this.db.prepare('SELECT feature, provider, model FROM feature_models').all()) {
      const feature = String(row.feature)
      if (names.has(feature))
        features[feature as AiFeature] = { provider: String(row.provider), model: String(row.model) }
    }
    return features
  }
  saveFeatures(features: FeatureModels): void {
    const now = Date.now()
    this.transaction(() => {
      this.db.exec('DELETE FROM feature_models')
      const insert = this.db.prepare('INSERT INTO feature_models VALUES (?,?,?,?)')
      for (const [feature, choice] of Object.entries(features))
        if (choice) insert.run(feature, choice.provider, choice.model, now)
    })
  }
}

let store: ProviderStore | undefined
export function providerStore(): ProviderStore {
  return (store ??= new ProviderStore(process.env.ASK_CONNECTOR_DIR ?? join(homedir(), '.local/state/ask-connectors')))
}

const connectionOf = (item: StoredProvider): ProviderConnection => ({
  id: item.id,
  name: item.name,
  kind: item.kind,
  baseURL: item.baseUrl,
  apiKey: item.key,
})

/**
 * Every provider that the server can use, with its key: the `./intellagents ask` connection first, then the stored providers.
 * - A stored row with a {@link ProviderProblem} is left out, and the log gets its ID only. So one bad row does not stop Ask.
 */
export async function providerConnections(
  config: ServerConfig,
  providers: ProviderStore = providerStore(),
  log: Pick<Console, 'warn'> = console,
): Promise<ProviderConnection[]> {
  const installer = await installerConnection(config)
  const usable = providers.list().filter((item) => {
    if (item.problem) log.warn('A stored model provider cannot be read.', item.id, item.problem)
    return !item.problem
  })
  return [...(installer ? [installer] : []), ...usable.map(connectionOf)]
}

/**
 * The stored feature models in effect.
 * - A choice whose provider no longer exists reads as `null`, for example after `./intellagents ask --remove`. The next save then leaves it out.
 * - A stored row with a {@link ProviderProblem} still exists, so its choices stay.
 */
export async function featureModels(
  config: ServerConfig,
  providers: ProviderStore = providerStore(),
): Promise<FeatureModels> {
  const known = await knownProviders(config, providers)
  const stored = providers.features()
  const features = { ...NO_FEATURE_MODELS }
  for (const feature of Object.values(AiFeature)) {
    const choice = stored[feature]
    features[feature] = choice && known.has(choice.provider) ? choice : null
  }
  return features
}

/** The model of one feature, or `null` ({@link featureModels}). */
export async function featureModel(
  config: ServerConfig,
  feature: AiFeature,
  providers: ProviderStore = providerStore(),
): Promise<ModelChoice | null> {
  return (await featureModels(config, providers))[feature]
}

/** The IDs of the providers that exist: the `./intellagents ask` connection when it is set, and each stored row. */
async function knownProviders(config: ServerConfig, providers: ProviderStore): Promise<Set<string>> {
  const installer = await installerConnection(config)
  return new Set([...(installer ? [installer.id] : []), ...providers.list().map((item) => item.id)])
}

/**
 * The browser form of a provider.
 * - `keyEnd` only for a key of 12 or more characters, so a short key does not show in full.
 * - `baseUrl` only for a provider with no key. A key that does not decrypt counts as a key.
 */
export function providerView(provider: ProviderConnection, readOnly = false, problem?: ProviderProblem): ProviderView {
  const hasKey = provider.apiKey !== '' || problem === ProviderProblem.Key
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    hasKey,
    keyEnd: provider.apiKey.length >= 12 ? provider.apiKey.slice(-4) : '',
    ...(!hasKey && { baseUrl: provider.baseURL }),
    readOnly,
    ...(problem && { problem }),
  }
}

function testFix(status: number): string {
  if (status === 401 || status === 403) return 'Check the key.'
  if (status === 404) return 'Check the base address.'
  if (status === 429) return 'The provider limits requests. Try again later.'
  if (status >= 500) return 'The provider has a problem. Try again later.'
  return 'Check the base address and the key.'
}

/**
 * The test before each save: `GET {base}/v1/models` with the key headers of the kind.
 * - It answers the number of models, or throws 400 with the status and a fix. The message holds no key and no address.
 */
export async function testProvider(
  connection: Pick<ProviderConnection, 'kind' | 'baseURL' | 'apiKey'>,
): Promise<number> {
  let response: Response
  try {
    response = await requestCatalog(connection, 10_000)
  } catch {
    throw new RequestError(
      'The test call got no answer. Check the base address, and check that the provider runs. Nothing is saved.',
    )
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new RequestError(
      `The test call to /v1/models answered ${response.status}. ${testFix(response.status)} Nothing is saved.`,
    )
  }
  try {
    return catalogRows(await response.json()).length
  } catch {
    throw new RequestError(
      'The test call did not get a model list. Check the base address. Do not add a path after /v1. Nothing is saved.',
    )
  }
}

/**
 * Looks for CLIProxyAPI on port 8317 of the computer of the install.
 * - 200 with a model list: found. 401 or 403: its config sets `api-keys`, and the key is missing or wrong. Else: not found.
 */
export async function detectCliProxy(key = '', base = containerAddress(CLIPROXYAPI_ADDRESS)): Promise<DetectAnswer> {
  try {
    const response = await requestCatalog({ kind: ProviderKind.OpenAiCompatible, baseURL: base, apiKey: key }, 3000)
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      return { status: DetectStatus.KeyRequired }
    }
    if (!response.ok) {
      await response.body?.cancel()
      return { status: DetectStatus.NotFound }
    }
    return { status: DetectStatus.Found, models: catalogRows(await response.json()).length }
  } catch {
    return { status: DetectStatus.NotFound }
  }
}

async function ownerAnswer(config: ServerConfig, providers: ProviderStore): Promise<ProvidersAnswer> {
  const installer = await installerConnection(config)
  return {
    canChange: true,
    providers: [
      ...(installer ? [providerView(installer, true)] : []),
      ...providers.list().map((item) => providerView(connectionOf(item), false, item.problem)),
    ],
    features: await featureModels(config, providers),
  }
}

const detectBodySchema = z.strictObject({ key: z.string().trim().max(1000).optional() })
const itemPath = /^\/api\/ai\/providers\/([^/]+)$/
const wrongMethod = () => new RequestError('This method is not available for this route.', HttpStatus.MethodNotAllowed)

/**
 * Routes `/api/ai/providers`, `/api/ai/providers/detect`, `/api/ai/providers/<id>` and `/api/ai/features`. Returns false for another path.
 * - `GET /api/ai/providers` answers every signed-in account. Another account than an owner gets empty lists.
 * - Each other route answers 403 to another account than an owner.
 * - A create or a change saves only after {@link testProvider} passes.
 * - It opens the store only for these paths, so another route does not make `providers.sqlite`.
 */
export async function handleProviders(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown; config: ServerConfig },
  store?: ProviderStore,
): Promise<boolean> {
  const { pathname, method, body, config } = ctx
  const item = pathname === ProviderPath.Detect ? null : itemPath.exec(pathname)
  if (pathname !== ProviderPath.List && pathname !== ProviderPath.Detect && pathname !== ProviderPath.Features && !item)
    return false
  const providers = store ?? providerStore()
  accountId(req)
  const owner = isInstallOwner(req)
  if (pathname === ProviderPath.List && method === HttpMethod.Get) {
    jsonResponse(
      res,
      owner ? await ownerAnswer(config, providers) : { canChange: false, providers: [], features: NO_FEATURE_MODELS },
    )
    return true
  }
  if (!owner) throw new RequestError('Only an owner account can change the AI providers.', HttpStatus.Forbidden)

  if (pathname === ProviderPath.Detect) {
    if (method !== HttpMethod.Post) throw wrongMethod()
    jsonResponse(res, await detectCliProxy(detectBodySchema.parse(body ?? {}).key))
    return true
  }
  if (pathname === ProviderPath.Features) {
    if (method !== HttpMethod.Put) throw wrongMethod()
    const features = featureModelsSchema.parse(body)
    const known = await knownProviders(config, providers)
    if (Object.values(features).some((choice) => choice && !known.has(choice.provider)))
      throw new RequestError('A chosen model belongs to a provider that does not exist. Reload the page.')
    providers.saveFeatures(features)
    jsonResponse(res, await ownerAnswer(config, providers))
    return true
  }
  if (pathname === ProviderPath.List) {
    if (method !== HttpMethod.Post) throw wrongMethod()
    const input = providerInputSchema.parse(body)
    if (!input.baseUrl) throw new RequestError('Enter the base address of the provider.')
    const baseUrl = normalizeBase(input.baseUrl)
    const key = input.key ?? ''
    await testProvider({ kind: input.kind, baseURL: baseUrl, apiKey: key })
    providers.create({ name: input.name, kind: input.kind, baseUrl, key })
    jsonResponse(res, await ownerAnswer(config, providers), HttpStatus.Created)
    return true
  }

  let id: string
  try {
    id = decodeURIComponent(item?.[1] ?? '')
  } catch {
    throw new RequestError('The provider ID is not a valid URL value.')
  }
  if (id === INSTALLER_PROVIDER)
    throw new RequestError('Change this provider with ./intellagents ask.', HttpStatus.Forbidden)
  if (!providers.exists(id))
    throw new RequestError('This provider does not exist. Reload the page.', HttpStatus.NotFound)
  if (method === HttpMethod.Delete) {
    providers.remove(id)
  } else if (method === HttpMethod.Put) {
    const input = providerInputSchema.parse(body)
    const existing = providers.get(id)
    if (!existing) throw new RequestError('This provider does not exist. Reload the page.', HttpStatus.NotFound)
    if (existing.problem === ProviderProblem.Key && !input.key)
      throw new RequestError(`${PROVIDER_PROBLEM_TEXT[ProviderProblem.Key]} Nothing is saved.`)
    const baseUrl = input.baseUrl ? normalizeBase(input.baseUrl) : existing.baseUrl
    if (baseUrl !== existing.baseUrl && existing.key && !input.key)
      throw new RequestError('Enter the key again when you change the base address. Nothing is saved.')
    const next = { id, name: input.name, kind: input.kind, baseUrl, key: input.key || existing.key }
    await testProvider({ kind: next.kind, baseURL: next.baseUrl, apiKey: next.key })
    providers.update(next)
  } else throw wrongMethod()
  jsonResponse(res, await ownerAnswer(config, providers))
  return true
}
