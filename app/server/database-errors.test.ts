import { describe, expect, it, vi } from 'vitest'
import {
  DatabaseFailure,
  codeOfText,
  failureMessage,
  failureOfCode,
  isTemporaryFailure,
  plainDatabaseText,
} from '../shared/database-errors'
import { ClickHouseError, createClickHouseClient, errorFromResponse, QuerySettings } from './clickhouse'
import { DatabaseUser, HttpStatus } from './constants'

/** The text that the user saw in Astra's preview on 2026-11-19. */
const MEMORY_TEXT =
  'Code: 241. DB::Exception: (total) memory limit exceeded: would use 342.52 MiB (attempt to allocate chunk of 0.00 B), current RSS: 1.18 GiB, maximum: 1.12 GiB. (MEMORY_LIMIT_EXCEEDED) (version 26.3.64.3 (official build))'

describe('database failure messages', () => {
  it('reads the code of a ClickHouse error text, also inside a JSON body', () => {
    expect(codeOfText(MEMORY_TEXT)).toBe(241)
    expect(codeOfText(JSON.stringify({ error: MEMORY_TEXT }))).toBe(241)
    expect(codeOfText('Unknown column')).toBeUndefined()
  })

  it('maps the four named codes and the network codes, and leaves SQL errors as query errors', () => {
    expect([241, 159, 160, 202, 209, 210, 60, undefined].map(failureOfCode)).toEqual([
      DatabaseFailure.Memory,
      DatabaseFailure.Timeout,
      DatabaseFailure.TooSlow,
      DatabaseFailure.Busy,
      DatabaseFailure.Unreachable,
      DatabaseFailure.Unreachable,
      DatabaseFailure.Query,
      DatabaseFailure.Query,
    ])
    expect(isTemporaryFailure(DatabaseFailure.Memory)).toBe(true)
    expect(isTemporaryFailure(DatabaseFailure.Busy)).toBe(true)
    expect(isTemporaryFailure(DatabaseFailure.Timeout)).toBe(false)
    expect(isTemporaryFailure(DatabaseFailure.Query)).toBe(false)
  })

  it('gives each failure a plain message with a next step and no raw database text', () => {
    const plain = plainDatabaseText(MEMORY_TEXT)
    expect(plain).toEqual({ failure: DatabaseFailure.Memory, message: failureMessage(DatabaseFailure.Memory, 241) })
    expect(plain?.message).toContain('Try again in a moment')
    expect(plain?.message).not.toMatch(/DB::Exception|RSS|MiB/)
    for (const failure of Object.values(DatabaseFailure)) expect(failureMessage(failure, 1).length).toBeGreaterThan(20)
    expect(plainDatabaseText('Code: 60. DB::Exception: Unknown table')).toBeUndefined()
  })
})

describe('ClickHouse errors', () => {
  it('turns a memory error into a temporary 503 with a plain message and keeps the raw text as detail', () => {
    const error = errorFromResponse(500, MEMORY_TEXT, null)
    expect(error).toMatchObject({
      failure: DatabaseFailure.Memory,
      status: HttpStatus.ServiceUnavailable,
      code: 241,
      temporary: true,
    })
    expect(error.message).toBe(failureMessage(DatabaseFailure.Memory, 241))
    expect(error.detail).toContain('MEMORY_LIMIT_EXCEEDED')
    expect(error.detail).not.toContain('version 26.3')
  })

  it('prefers the code header, and keeps the ClickHouse text of a SQL error', () => {
    expect(errorFromResponse(500, 'Too many simultaneous queries', '202')).toMatchObject({
      failure: DatabaseFailure.Busy,
      status: HttpStatus.ServiceUnavailable,
    })
    const sql = errorFromResponse(
      404,
      "Code: 60. DB::Exception: Unknown table expression identifier 'idb.nope'. (UNKNOWN_TABLE)",
      '60',
    )
    expect(sql).toMatchObject({ failure: DatabaseFailure.Query, status: HttpStatus.BadRequest, temporary: false })
    expect(sql.message).toContain('Unknown table')
    expect(errorFromResponse(500, 'Code: 159. DB::Exception: Timeout exceeded', null)).toMatchObject({
      failure: DatabaseFailure.Timeout,
      status: HttpStatus.BadRequest,
      temporary: false,
    })
  })

  it('reports a refused connection as unreachable (502) and sends the settings of the read', async () => {
    const refused = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))
    const client = createClickHouseClient(
      { url: 'http://db.invalid', user: DatabaseUser.Reader, password: 'test-secret' },
      refused,
    )
    const error = await client.query('SELECT 1').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ClickHouseError)
    expect(error).toMatchObject({
      failure: DatabaseFailure.Unreachable,
      status: HttpStatus.BadGateway,
      temporary: true,
    })

    const answered = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(MEMORY_TEXT, { status: 500, headers: { 'X-ClickHouse-Exception-Code': '241' } }))
    const reader = createClickHouseClient(
      { url: 'http://db.invalid', user: DatabaseUser.Reader, password: 'test-secret' },
      answered,
    )
    await expect(reader.query('SELECT 1', { settings: QuerySettings.State })).rejects.toMatchObject({
      failure: DatabaseFailure.Memory,
    })
    const url = new URL(String(answered.mock.calls[0]?.[0]))
    expect(url.searchParams.get('max_memory_usage')).toBe(QuerySettings.State.max_memory_usage)
    expect(url.searchParams.get('max_threads')).toBe('2')
  })
})
