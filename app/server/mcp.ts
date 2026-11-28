/** @packageDocumentation Serve the explorer's read tools over authenticated, stateless MCP. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { toolDefinition, type AnyServerTool } from '@tanstack/ai'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import { z } from 'zod'
import { listQueriesTool, runSavedQueryTool } from '../shared/agent-queries'
import type { QueryInfo } from '../src/data/catalog'
import type { QueryResult } from '../src/data/client'
import type { AiStore } from './store'
import { createReadTools } from './tools'

export async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  store: AiStore,
): Promise<void> {
  return serveReadTools(req, res, body, Object.values(createReadTools(store)))
}

interface SavedQueryAccess {
  listQueries(): Promise<(QueryInfo & { sql: string })[]>
  runSaved(input: z.infer<typeof runSavedQueryTool.inputSchema>): Promise<QueryResult>
}

/** The token transport receives only the two operations available through the saved-query API. */
export function handleAgentMcp(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  access: SavedQueryAccess,
): Promise<void> {
  const list = toolDefinition({
    ...listQueriesTool,
    outputSchema: z.object({ queries: z.array(z.looseObject({ name: z.string() })) }),
  }).server(async () => ({ queries: (await access.listQueries()).map(({ sql: _sql, ...query }) => query) }))
  const run = toolDefinition({
    ...runSavedQueryTool,
    outputSchema: z.looseObject({ rows: z.array(z.record(z.string(), z.unknown())) }),
  }).server((input) => access.runSaved(input))
  return serveReadTools(req, res, body, [list, run])
}

async function serveReadTools(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  readTools: AnyServerTool[],
): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' }).end()
    return
  }
  const tools = readTools.map((tool) => ({
    ...tool,
    metadata: { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  }))
  const server = createMCPServer({ name: 'idb-analytics', version: '1.0.0', tools, sessions: 'stateless' })
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string' && (key.startsWith('mcp-') || key === 'accept' || key === 'content-type'))
      headers.set(key, value)
  }
  const abort = new AbortController()
  const onClose = () => {
    if (!res.writableFinished) abort.abort()
  }
  res.on('close', onClose)
  try {
    const request = new Request('http://localhost/api/ai/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: abort.signal,
    })
    const response = await server.fetch(request)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) await pipeline(response.body, res)
    else res.end()
  } finally {
    res.off('close', onClose)
  }
}
