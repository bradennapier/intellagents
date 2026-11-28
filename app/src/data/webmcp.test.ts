import { afterEach, expect, test, vi } from 'vitest'
import { registerBrowserQueries } from './webmcp'

interface BrowserTool {
  name: string
  execute(input: object, options?: { signal: AbortSignal }): Promise<unknown>
}

function tabRegistry() {
  const tools = new Map<string, BrowserTool>()
  vi.stubGlobal('document', {
    modelContext: {
      async registerTool(tool: BrowserTool, { signal }: { signal: AbortSignal }) {
        if (signal.aborted) return
        tools.set(tool.name, tool)
        signal.addEventListener('abort', () => tools.delete(tool.name), { once: true })
      },
    },
  })
  vi.stubGlobal('isSecureContext', true)
  return tools
}

afterEach(() => vi.unstubAllGlobals())

test('browser tools read saved queries with the current session and stop when the tab signs out', async () => {
  const tools = tabRegistry()
  const registration = new AbortController()
  await registerBrowserQueries('account-a', registration.signal)
  expect([...tools.keys()].sort()).toEqual(['list_queries', 'run_saved_query'])
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const list = tools.get('list_queries')!
  const run = tools.get('run_saved_query')!
  fetch.mockResolvedValueOnce(Response.json({ queries: [] }))
  await expect(list.execute({})).resolves.toEqual({ queries: [] })
  const result = {
    columns: [{ name: 'sessions', type: 'Int32' }],
    rows: [{ sessions: 4 }],
    rowCap: 100,
    truncated: false,
    elapsedMs: 2,
  }
  fetch.mockResolvedValueOnce(Response.json(result))
  const input = { name: 'overview_totals', params: { group: 'host' } }
  await expect(run.execute(input)).resolves.toEqual(result)
  const request = {
    credentials: 'same-origin',
    headers: expect.objectContaining({ 'X-Expected-Account': 'account-a' }),
  }
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/queries', expect.objectContaining(request))
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    '/api/query',
    expect.objectContaining({ ...request, method: 'POST', body: JSON.stringify(input) }),
  )
  await expect(run.execute({ sql: 'select 1' })).rejects.toThrow()
  registration.abort()
  expect(tools.size).toBe(0)
  await expect(run.execute(input)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(2)
})
