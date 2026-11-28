import { afterEach, describe, expect, it, vi } from 'vitest'
import * as clickhouse from './clickhouse'
import { handleAi } from './entry'
import { ApiPath, HttpMethod, HttpStatus } from './constants'
import { FakeDatabase, invokeHandler } from './test-support'

const config = { clickhouseUrl: '', readerPassword: '', agentPassword: '', proxyBaseUrl: '', proxyKeyFile: '' }

describe('the exported module handler', () => {
  afterEach(() => vi.restoreAllMocks())
  it('writes the REST response itself', async () => {
    const db = new FakeDatabase()
    vi.spyOn(clickhouse, 'createClients').mockReturnValue(db.clients)
    const response = await invokeHandler((req, res) =>
      handleAi(req, res, { pathname: ApiPath.Threads, method: HttpMethod.Get, body: undefined, config, log: console }),
    )
    expect(response.status).toBe(HttpStatus.Ok)
    expect(JSON.parse(response.text)).toHaveLength(1)
  })
  it('returns 400 for an invalid body and 405 for a chat GET', async () => {
    const db = new FakeDatabase()
    vi.spyOn(clickhouse, 'createClients').mockReturnValue(db.clients)
    const invalid = await invokeHandler((req, res) =>
      handleAi(req, res, {
        pathname: ApiPath.Chat,
        method: HttpMethod.Post,
        body: { messages: [] },
        config,
        log: console,
      }),
    )
    expect(invalid.status).toBe(HttpStatus.BadRequest)
    const wrongMethod = await invokeHandler((req, res) =>
      handleAi(req, res, { pathname: ApiPath.Chat, method: HttpMethod.Get, body: undefined, config, log: console }),
    )
    expect(wrongMethod.status).toBe(HttpStatus.MethodNotAllowed)
    expect(db.command).not.toHaveBeenCalled()
    expect(db.insert).not.toHaveBeenCalled()
  })
  it('passes unexpected errors to the explorer error boundary', async () => {
    const db = new FakeDatabase()
    db.query.mockRejectedValueOnce(new Error('Test storage failure.'))
    vi.spyOn(clickhouse, 'createClients').mockReturnValue(db.clients)
    await expect(
      invokeHandler((req, res) =>
        handleAi(req, res, {
          pathname: ApiPath.Threads,
          method: HttpMethod.Get,
          body: undefined,
          config,
          log: console,
        }),
      ),
    ).rejects.toThrow('Test storage failure')
  })
})
