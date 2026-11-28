// This test uses the production MCP bundle. Run pnpm -C app build:server first.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { TOKENS_PATH } from '../lib/agent-tokens.mjs'
import { alice, machine, tokenFixture } from './agent-token-fixture.mjs'

test('MCP clients can list and run saved queries until the owner revokes the token', async (t) => {
  const { base, create, request, db } = await tokenFixture(t)
  const { token, item } = (await create()).json
  const fromApp = createRequire(new URL('../../app/package.json', import.meta.url))
  const { createMCPClient } = await import(
    pathToFileURL(fromApp.resolve('@tanstack/ai-mcp', { conditions: new Set(['import']) })).href
  )
  const clientFor = (authorization) =>
    createMCPClient({ transport: { type: 'http', url: base + '/api/ai/mcp', headers: { authorization } } })
  const client = await clientFor('Bearer ' + token)
  t.after(() => client.close())
  const tools = await client.tools()
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['list_queries', 'run_saved_query'])
  assert.ok(tools.every((tool) => tool.metadata.mcp.annotations.readOnlyHint))
  const list = await client.callTool('list_queries', {})
  assert.ok(list.structuredContent.queries.some((q) => q.name === 'overview_totals'))
  const result = await client.callTool('run_saved_query', { name: 'overview_totals', params: { group: 'host' } })
  assert.deepEqual(result.structuredContent.rows, [{ x: 1 }])
  // Send the method to the server directly. Client-side discovery also hides this tool.
  const refused = await request(
    '/api/ai/mcp',
    {
      authorization: 'Bearer ' + token,
      accept: 'application/json, text/event-stream',
    },
    'POST',
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'save_note', arguments: {} } },
  )
  assert.match(refused.text, /(?:not found|unknown tool|unrecognized tool)/i)
  assert.equal(db.requests.length, 1)
  assert.equal((await request(TOKENS_PATH + '/' + item.id, alice, 'DELETE')).status, 200)
  await assert.rejects(() => client.callTool('run_saved_query', { name: 'overview_totals' }))
  assert.equal(db.requests.length, 1)
  const legacy = await clientFor(machine)
  t.after(() => legacy.close())
  assert.ok((await legacy.tools()).some((tool) => tool.name === 'run_query'))
})
