/** @packageDocumentation Check issue previews with the real MCP transport and isolated saved account grants. */
import { mkdtempSync, rmSync } from 'node:fs'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toolDefinition } from '@tanstack/ai'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LINEAR_ISSUE_PATH, linearIssueResultSchema } from '../shared/linear'
import { ConnectorStore, randomSecret } from './connector-store'
import { connectorOwner } from './connectors'
import { handleLinearIssue } from './linear'
import { invokeHandler } from './test-support'

// Field types were checked against Linear's get_issue response on 2026-11-18.
const issue = {
  id: 'SHOP-142',
  uuid: '8fe3fa07-63ca-4167-9684-06fff9ac0f3d',
  title: 'Fixture issue title',
  url: 'https://linear.app/example/issue/SHOP-142/fixture-issue-title',
  status: 'In Progress',
  statusType: 'started',
  priority: { value: 4, name: 'Low' },
  team: 'Engineering',
  project: 'Example project',
  assignee: 'Example user',
  updatedAt: '2026-11-18T00:28:10.151Z',
  description: 'Private issue description must stay on the server.',
  createdById: 'private-creator-id',
}
let directory: string
let db: ConnectorStore
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'linear-preview-'))
  db = new ConnectorStore(directory)
})
afterEach(() => {
  db.db.close()
  rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function browser(explorerAccountId = randomSecret()) {
  const req = new IncomingMessage(new Socket())
  req.headers.cookie = '__Host-ask-connector-owner=' + randomSecret()
  return Object.assign(req, { explorerAccountId })
}
function connect(req: IncomingMessage, token = 'fixture-token') {
  const owner = connectorOwner(req)
  const binding = randomSecret()
  const state = db.begin(owner, 'linear', binding)
  const payload = { tokens: { access_token: token, token_type: 'Bearer' } }
  db.ready(owner, 'linear', state, payload, binding)
  db.take(owner, 'linear', state, binding)
  db.finish(owner, 'linear', state, payload, binding)
}
function provider(value: unknown = issue, isError = false, beforeResult?: () => Promise<void>) {
  const get = toolDefinition({
    name: 'get_issue',
    description: 'Read one issue.',
    inputSchema: z.object({ id: z.string() }),
  }).server(() => issue)
  const write = toolDefinition({
    name: 'save_issue',
    description: 'Change one issue.',
    inputSchema: z.object({}),
  }).server(() => ({}))
  const mcp = createMCPServer({ name: 'Linear fixture', version: '1', tools: [get, write], sessions: 'stateless' })
  const calls: Array<{ name: string; arguments: unknown; authorization: string | null }> = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const req = new Request(input, init)
    expect(req.url).toBe('https://mcp.linear.app/mcp')
    expect(req.redirect).toBe('error')
    if (req.method === 'POST') {
      const body = await req.clone().json()
      if (body.method === 'tools/call') {
        calls.push({
          name: body.params.name,
          arguments: body.params.arguments,
          authorization: req.headers.get('authorization'),
        })
        await beforeResult?.()
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { resultType: 'complete', content: [{ type: 'text', text: JSON.stringify(value) }], isError },
        })
      }
    }
    return mcp.fetch(req)
  })
  return { calls, fetcher }
}
async function request(req: IncomingMessage, fetcher: typeof fetch, identifier = 'SHOP-142', method = 'GET') {
  return invokeHandler((incoming, res) => {
    incoming.method = method
    if ('explorerAccountId' in req) Object.assign(incoming, { explorerAccountId: req.explorerAccountId })
    if (req.headers.cookie) incoming.headers.cookie = req.headers.cookie
    return handleLinearIssue(incoming, res, LINEAR_ISSUE_PATH + identifier, db, fetcher)
  }, LINEAR_ISSUE_PATH + identifier)
}

describe('Linear issue previews', () => {
  it('requires a verified account and its active Linear grant before any provider call', async () => {
    const transport = provider()
    const connected = browser()
    connect(connected)
    await expect(request(new IncomingMessage(new Socket()), transport.fetcher)).rejects.toMatchObject({ status: 401 })
    {
      const response = await request(browser(), transport.fetcher)
      expect(response.status).toBe(409)
      expect(linearIssueResultSchema.parse(JSON.parse(response.text))).toMatchObject({
        status: 'disconnected',
        issue: null,
      })
    }
    expect(transport.fetcher).not.toHaveBeenCalled()
  })

  it('calls only get_issue and returns a limited preview from the current Linear response', async () => {
    const req = browser()
    connect(req)
    const transport = provider()
    const response = await request(req, transport.fetcher, 'shop-142')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(linearIssueResultSchema.parse(JSON.parse(response.text))).toEqual({
      status: 'available',
      issue: {
        id: issue.uuid,
        identifier: issue.id,
        title: issue.title,
        url: issue.url,
        status: { name: 'In Progress', type: 'started' },
        priority: { value: 4, label: 'Low' },
        team: { name: 'Engineering' },
        project: { name: 'Example project' },
        assignee: { name: 'Example user' },
        updatedAt: issue.updatedAt,
      },
    })
    expect(transport.calls).toEqual([
      { name: 'get_issue', arguments: { id: 'SHOP-142' }, authorization: 'Bearer fixture-token' },
    ])
    expect(response.text).not.toContain('description')
    expect(response.text).not.toContain('fixture-token')
  })

  it('shares pending reads only within one account grant and expires a successful preview', async () => {
    const req = browser()
    connect(req)
    const transport = provider()
    await Promise.all([request(req, transport.fetcher), request(browser(req.explorerAccountId), transport.fetcher)])
    expect(transport.calls).toHaveLength(1)
    const other = browser()
    connect(other, 'other-browser-token')
    await request(other, transport.fetcher)
    expect(transport.calls).toHaveLength(2)
    connect(req, 'replacement-token')
    await request(req, transport.fetcher)
    expect(transport.calls).toHaveLength(3)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
    await request(req, transport.fetcher)
    expect(transport.calls).toHaveLength(4)
  })

  it('rejects cached and pending reads when the grant is disconnected', async () => {
    const req = browser()
    connect(req)
    const transport = provider()
    await request(req, transport.fetcher)
    db.disconnect(connectorOwner(req), 'linear')
    expect((await request(req, transport.fetcher)).status).toBe(409)
    expect(transport.calls).toHaveLength(1)
    connect(req)
    const pending = provider(issue, false, async () => {
      db.disconnect(connectorOwner(req), 'linear')
    })
    expect((await request(req, pending.fetcher)).status).toBe(409)
  })

  it('distinguishes unreadable issues from provider failures without returning provider error text', async () => {
    const req = browser()
    connect(req)
    const missing = provider(
      { error: 'invalid_request', message: 'Could not find referenced Issue.', status: 400 },
      true,
    )
    const response = await request(req, missing.fetcher)
    expect(response.status).toBe(404)
    expect(JSON.parse(response.text)).toMatchObject({ status: 'not_found', issue: null })
    const failed = provider({ message: 'secret=fixture-token', status: 500 }, true)
    const failure = await request(req, failed.fetcher)
    expect(failure.status).toBe(502)
    expect(JSON.parse(failure.text)).toMatchObject({ status: 'unavailable', issue: null })
    expect(failure.text).not.toContain('fixture-token')
    expect((await request(req, provider().fetcher)).status).toBe(200)
  })

  it('rejects invalid identifiers, methods, mismatched issues, and unsafe issue links', async () => {
    const req = browser()
    connect(req)
    const transport = provider()
    await expect(request(req, transport.fetcher, 'https://example.com')).rejects.toMatchObject({ status: 400 })
    await expect(request(req, transport.fetcher, 'SHOP-142', 'POST')).rejects.toMatchObject({ status: 405 })
    expect(transport.fetcher).not.toHaveBeenCalled()
    expect((await request(req, provider({ ...issue, id: 'SHOP-999' }).fetcher)).status).toBe(502)
    expect((await request(req, provider({ ...issue, url: 'javascript:alert(1)' }).fetcher)).status).toBe(502)
  })
})
