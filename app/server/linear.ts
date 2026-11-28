/** @packageDocumentation Read Linear issue summaries through the account's saved Settings connection. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createMCPClient } from '@tanstack/ai-mcp'
import { z } from 'zod'
import {
  LINEAR_ISSUE_PATH,
  linearIdentifierSchema,
  linearIssueSchema,
  type LinearIssue,
  type LinearIssueResult,
} from '../shared/linear'
import { endpoints } from './connector-oauth'
import type { ConnectorStore } from './connector-store'
import { connectorFetch, connectorOwner, connectorStore } from './connectors'
import { jsonResponse, RequestError } from './errors'

const nameSchema = z.object({ name: z.string(), key: z.string().optional() })
const namedValueSchema = z.union([z.string(), nameSchema]).nullish()
// Keep provider fields separate from the public preview.
const sourceIssueSchema = z.object({
  id: z.string(),
  uuid: z.string().optional(),
  identifier: z.string().optional(),
  title: z.string(),
  url: z.string(),
  status: z
    .union([
      z.string(),
      z.object({
        name: z.string(),
        color: z
          .string()
          .regex(/^#[\da-f]{6}$/i)
          .optional(),
        type: z.string().optional(),
      }),
    ])
    .nullish(),
  statusType: z.string().nullish(),
  priority: z.object({ value: z.number(), name: z.string().optional(), label: z.string().optional() }).nullish(),
  team: namedValueSchema,
  project: namedValueSchema,
  assignee: namedValueSchema,
  updatedAt: z.string().nullish(),
})
const errorSchema = z.object({ message: z.string(), status: z.number().optional() })
const CACHE_TTL_MS = 60_000
const CACHE_LIMIT = 200
interface CacheEntry {
  expires: number
  issue: Promise<LinearIssue>
}
const caches = new WeakMap<ConnectorStore, Map<string, CacheEntry>>()

function parseContent(result: { structuredContent?: unknown; content?: unknown }): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent
  const blocks = z.array(z.object({ type: z.string(), text: z.string().optional() })).safeParse(result.content)
  const text = blocks.success
    ? blocks.data
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('\n')
    : ''
  try {
    return JSON.parse(text)
  } catch {
    throw new RequestError('Linear returned an issue preview that this app cannot read.', 502)
  }
}

function normalizeIssue(value: unknown, identifier: string): LinearIssue {
  const source = sourceIssueSchema.parse(value)
  const received = source.identifier ?? (linearIdentifierSchema.safeParse(source.id).success ? source.id : identifier)
  if (received.toUpperCase() !== identifier)
    throw new RequestError('Linear returned a different issue. Try the issue link.', 502)
  const named = (value: z.infer<typeof namedValueSchema>) =>
    typeof value === 'string' ? { name: value } : (value ?? undefined)
  const status =
    typeof source.status === 'string'
      ? { name: source.status, ...(source.statusType && { type: source.statusType }) }
      : source.status
  const priorityLabel = source.priority?.name ?? source.priority?.label
  return linearIssueSchema.parse({
    id: source.uuid ?? source.id,
    identifier,
    title: source.title,
    url: source.url,
    ...(status && { status }),
    ...(source.priority && priorityLabel && { priority: { value: source.priority.value, label: priorityLabel } }),
    ...(source.team && { team: named(source.team) }),
    ...(source.project && { project: named(source.project) }),
    ...(source.assignee && { assignee: named(source.assignee) }),
    ...(source.updatedAt && { updatedAt: source.updatedAt }),
  })
}

async function readIssue(
  db: ConnectorStore,
  owner: string,
  revision: string,
  identifier: string,
  fetcher: typeof fetch,
): Promise<LinearIssue> {
  const signal = AbortSignal.timeout(30_000)
  const client = await createMCPClient({
    name: 'Explorer issue preview',
    transport: {
      type: 'http',
      url: endpoints.linear,
      fetch: connectorFetch(db, owner, 'linear', revision, signal, fetcher),
    },
    signal,
    requestOptions: { timeout: 30_000 },
    toolFilter: (tool) => tool.name === 'get_issue' && tool.annotations?.readOnlyHint !== false,
  })
  try {
    const tools = await client.tools({ signal })
    if (!tools.some((tool) => tool.name === 'get_issue'))
      throw new RequestError('Linear does not provide the issue preview tool.', 502)
    // Keep the tool and its arguments fixed. A preview must never call a write operation.
    const result = await client.callTool('get_issue', { id: identifier }, { signal })
    const value = parseContent(result)
    if (result.isError) {
      const error = errorSchema.safeParse(value)
      if (error.success && error.data.message === 'Could not find referenced Issue.')
        throw new RequestError('This issue does not exist or your Linear account cannot read it.', 404)
      throw new RequestError('Linear could not load this issue. Try again later.', 502)
    }
    return normalizeIssue(value, identifier)
  } finally {
    await client.close().catch(() => {})
  }
}

async function cachedIssue(
  db: ConnectorStore,
  owner: string,
  revision: string,
  identifier: string,
  fetcher: typeof fetch,
): Promise<LinearIssue> {
  let cache = caches.get(db)
  if (!cache) {
    cache = new Map()
    caches.set(db, cache)
  }
  const key = JSON.stringify([owner, revision, identifier])
  const previous = cache.get(key)
  if (previous && previous.expires > Date.now()) return previous.issue
  for (const [key, entry] of cache) if (entry.expires <= Date.now()) cache.delete(key)
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  const issue = readIssue(db, owner, revision, identifier, fetcher)
  const entry = { issue, expires: Date.now() + CACHE_TTL_MS }
  cache.set(key, entry)
  try {
    return await issue
  } catch (error) {
    if (cache.get(key) === entry) cache.delete(key)
    throw error
  }
}

export async function handleLinearIssue(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  db = connectorStore(),
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (req.method !== 'GET') throw new RequestError('Use GET to read a Linear issue preview.', 405)
  const identifier = linearIdentifierSchema.safeParse(pathname.slice(LINEAR_ISSUE_PATH.length))
  if (!pathname.startsWith(LINEAR_ISSUE_PATH) || !identifier.success)
    throw new RequestError('Use a Linear issue identifier, for example SHOP-142.', 400)
  const owner = connectorOwner(req)
  let result: LinearIssueResult
  let status = 200
  try {
    const revision = db.revision(owner, 'linear')
    if (!revision)
      throw new RequestError('Connect Linear in intellagents Settings for your account to see issue previews.', 409)
    const issue = await cachedIssue(db, owner, revision, identifier.data, fetcher)
    // A cached or pending read must not survive disconnect or a replacement grant.
    if (db.revision(owner, 'linear') !== revision)
      throw new RequestError('The Linear connection changed. Check Settings and try again.', 409)
    result = { status: 'available', issue }
  } catch (error) {
    status = error instanceof RequestError && [404, 409].includes(error.status) ? error.status : 502
    const message =
      status === 409
        ? 'Connect Linear in intellagents Settings for your account to see issue previews.'
        : status === 404
          ? 'This issue does not exist or your Linear account cannot read it.'
          : 'Linear could not load this issue. Try again later.'
    result = {
      status: status === 409 ? 'disconnected' : status === 404 ? 'not_found' : 'unavailable',
      issue: null,
      message,
    }
  }
  jsonResponse(res, result, status)
}
