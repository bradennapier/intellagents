import { once } from 'node:events'
import { createServer } from 'node:http'
import { createMCPClient } from '@tanstack/ai-mcp'
import { expect, it } from 'vitest'
import { ToolName } from '../shared/contract'
import { handleMcp } from './mcp'
import { FakeDatabase } from './test-support'

it('serves a read-only query over the MCP HTTP transport', async () => {
  const db = new FakeDatabase()
  const http = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    await handleMcp(req, res, body ? JSON.parse(body) : undefined, db.store)
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('Expected a test server port.')
    const url = `http://127.0.0.1:${address.port}/api/ai/mcp`
    const client = await createMCPClient({ transport: { type: 'http', url } })
    try {
      const tools = await client.tools()
      expect(tools.map((tool) => tool.name).sort()).toEqual(
        [ToolName.DescribeData, ToolName.LinkTo, ToolName.ListTags, ToolName.RunQuery].sort(),
      )
      expect(tools.every((tool) => tool.metadata.mcp.annotations?.readOnlyHint)).toBe(true)
      const result = await client.callTool(ToolName.RunQuery, { sql: 'SELECT 1 AS value', title: 'One' })
      expect(result.structuredContent).toMatchObject({ rows: [{ value: 1 }], rowCount: 1 })
      const refused = await client.callTool(ToolName.RunQuery, { sql: 'DROP TABLE scratch.x', title: 'Remove a table' })
      expect(refused.isError).toBe(true)
      expect(db.command).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  } finally {
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }
})
