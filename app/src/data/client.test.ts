import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { effectiveFilters, FilterRange, previousRange } from '../shell/filters'
import {
  fetchJson,
  gatewayMessage,
  HttpError,
  QueryPeriod,
  queryKeyParams,
  RetryLimit,
  runSavedQuery,
  shouldRetry,
} from './client'

const MINUTE = 60_000
const NOW = Date.UTC(2026, 10, 16, 12, 34, 0)

describe(queryKeyParams.name, () => {
  it('gives a rolling range the same key one minute later', () => {
    const at = (now: number) => {
      const filters = effectiveFilters({}, now, 'UTC')
      return queryKeyParams(
        { from: filters.from, to: filters.to, origin: filters.origin },
        filters.range,
        QueryPeriod.Current,
      )
    }
    expect(at(NOW + MINUTE)).toEqual(at(NOW))
    expect(at(NOW)).toEqual({ from: 'current:30d', to: 'current:30d', origin: 'interactive' })
  })

  it('keys the previous period apart from the current one', () => {
    const projected = { from: 'a', to: 'b' }
    expect(queryKeyParams(projected, FilterRange.Week, QueryPeriod.Previous)).not.toEqual(
      queryKeyParams(projected, FilterRange.Week, QueryPeriod.Current),
    )
  })

  it('keeps the bounds of a custom range and the bounds the caller sets', () => {
    const projected = { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z' }
    expect(queryKeyParams(projected, FilterRange.Custom, QueryPeriod.Current)).toEqual(projected)
    expect(queryKeyParams(projected, FilterRange.Month, QueryPeriod.Current, projected)).toEqual(projected)
  })
})

describe(previousRange.name, () => {
  it('returns the period of the same length just before the range', () => {
    expect(previousRange('2026-11-08T00:00:00.000Z', '2026-11-15T00:00:00.000Z')).toEqual({
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-08T00:00:00.000Z',
    })
  })

  it('has no previous period for all time or for 400 days and more', () => {
    expect(previousRange('1970-01-01T00:00:00.000Z', '2026-11-15T00:00:00.000Z')).toBeNull()
    expect(previousRange('2025-01-01T00:00:00.000Z', '2026-02-05T00:00:00.000Z')).toBeNull()
  })
})

describe(shouldRetry.name, () => {
  it('never runs a client error again', () => {
    expect(shouldRetry(0, new HttpError(401, 'Sign in to Explorer.'))).toBe(false)
    expect(shouldRetry(0, new HttpError(400, 'Unknown query.'))).toBe(false)
  })

  it('runs a gateway status again for longer than another server error', () => {
    for (const status of [502, 503, 504]) {
      expect(shouldRetry(RetryLimit.Gateway - 1, new HttpError(status, ''))).toBe(true)
      expect(shouldRetry(RetryLimit.Gateway, new HttpError(status, ''))).toBe(false)
    }
    expect(shouldRetry(RetryLimit.Other - 1, new HttpError(500, ''))).toBe(true)
    expect(shouldRetry(RetryLimit.Other, new HttpError(500, ''))).toBe(false)
  })

  it('runs a request with no answer again 2 times', () => {
    expect(shouldRetry(1, new TypeError('Failed to fetch'))).toBe(true)
    expect(shouldRetry(2, new TypeError('Failed to fetch'))).toBe(false)
  })
})

describe(fetchJson.name, () => {
  afterEach(() => vi.unstubAllGlobals())

  it('names the server, not the proxy text, for a gateway status', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Bad Gateway</html>', { status: 502 }))
    await expect(fetchJson('/api/query', z.unknown(), { method: 'POST' })).rejects.toMatchObject({
      status: 502,
      message: gatewayMessage(502),
    })
  })

  it('keeps the error text that the server sent', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Unknown query.' }), { status: 400 }))
    await expect(fetchJson('/api/query', z.unknown(), { method: 'POST' })).rejects.toMatchObject({
      status: 400,
      message: 'Unknown query.',
    })
  })
})

describe(runSavedQuery.name, () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps missingTables, so a view can tell a table that a migration adds from an empty result', async () => {
    const answer = {
      columns: [],
      rows: [],
      truncated: false,
      rowCap: 10000,
      elapsedMs: 0,
      missingTables: ['idb.media'],
    }
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(answer)))
    await expect(runSavedQuery('session_media_index', { nodes: 's1' })).resolves.toMatchObject({
      rows: [],
      missingTables: ['idb.media'],
    })
  })
})
