import { describe, expect, it, vi } from 'vitest'
import { createClickHouseClient, createClients } from './clickhouse'
import { AiTable, DatabaseUser, Limits } from './constants'

describe('ClickHouse transport', () => {
  it('sends SQL and insert rows in the body, with a 130 second timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(''))
    const client = createClickHouseClient(
      { url: 'http://db.invalid:8123', user: DatabaseUser.Agent, password: 'test-secret' },
      fetcher,
    )
    await client.insert(AiTable.Notes, [{ note_id: 'note-1', body: 'private text' }])
    const [url, init] = fetcher.mock.calls[0] ?? []
    expect(String(url)).not.toContain('private')
    expect(String(url)).not.toContain('INSERT')
    expect(String(url)).not.toContain('test-secret')
    expect(init?.body).toBe('INSERT INTO ai.notes FORMAT JSONEachRow\n{"note_id":"note-1","body":"private text"}\n')
    expect(timeout).toHaveBeenCalledWith(Limits.TimeoutMs)
    timeout.mockRestore()
  })
  it('escapes HTTP string parameters before ClickHouse decodes them', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ meta: [], data: [] })))
    const client = createClickHouseClient(
      { url: 'http://db.invalid', user: DatabaseUser.Reader, password: 'test-secret' },
      fetcher,
    )
    await client.query('SELECT {sql:String}', { params: { sql: "'a\\'b'\n\t" } })
    const url = new URL(String(fetcher.mock.calls[0]?.[0]))
    expect(url.searchParams.get('param_sql')).toBe("'a\\\\'b'\\n\\t")
  })
  it('cancels a reader request when its tool stops', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
        }),
    )
    const client = createClickHouseClient(
      { url: 'http://db.invalid', user: DatabaseUser.Reader, password: 'test-secret' },
      fetcher,
    )
    const abort = new AbortController()
    const result = client.query('SELECT 1', { signal: abort.signal })
    abort.abort(new Error('The tool stopped.'))
    await expect(result).rejects.toThrow('The tool stopped.')
    expect(
      new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get('cancel_http_readonly_queries_on_client_close'),
    ).toBe('1')
  })
  it('uses one authenticated client for each user', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ meta: [], data: [] })))
    vi.stubGlobal('fetch', fetcher)
    try {
      const clients = createClients({
        clickhouseUrl: 'http://db.invalid',
        readerPassword: 'reader-test',
        agentPassword: 'agent-test',
        proxyBaseUrl: '',
        proxyKeyFile: '',
      })
      await clients.reader.query('SELECT 1')
      await clients.agent.command('CREATE DATABASE scratch')
      expect(fetcher.mock.calls.map((call) => new Headers(call[1]?.headers).get('Authorization'))).toEqual([
        `Basic ${Buffer.from('reader:reader-test').toString('base64')}`,
        `Basic ${Buffer.from('agent:agent-test').toString('base64')}`,
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('reports invalid JSON as a query error', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('not JSON'))
    const client = createClickHouseClient(
      { url: 'http://db.invalid', user: DatabaseUser.Reader, password: 'test-secret' },
      fetcher,
    )
    await expect(client.query('SELECT 1 FORMAT CSV')).rejects.toThrow('did not return JSON')
  })
})
