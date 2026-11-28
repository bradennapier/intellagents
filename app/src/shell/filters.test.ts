import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  retainSearchParams,
} from '@tanstack/react-router'
import { parseSearch, stringifySearch } from '../search-params'
import {
  applyFilterPatch,
  describeFilters,
  effectiveFilters,
  FILTER_KEYS,
  FilterOrigin,
  FilterRange,
  globalFilterSchema,
  pickFilters,
  SavedQueryOrigin,
} from './filters'

/** 2026-11-16 12:34:56.789 UTC: seconds and milliseconds that the minute rounding must drop. */
const NOW = Date.UTC(2026, 10, 16, 12, 34, 56, 789)
const DAY = 86_400_000
const minute = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString()

describe('effectiveFilters', () => {
  it('applies the server defaults when the URL has no filters', () => {
    const result = effectiveFilters({}, NOW, 'America/New_York')
    expect(result).toEqual({
      range: FilterRange.Month,
      from: minute(NOW - 30 * DAY),
      to: minute(NOW + 60_000),
      tz: 'America/New_York',
      origin: SavedQueryOrigin.Interactive,
      project: '',
      host: '',
      harness: '',
      client: '',
      model: '',
      ticket: '',
      pr: '',
    })
  })

  it('rounds from and to down to the minute, so two calls in the same minute give equal keys', () => {
    const a = effectiveFilters({}, NOW, 'UTC')
    const b = effectiveFilters({}, NOW + 2_000, 'UTC')
    expect(a.from).toBe('2026-10-17T12:34:00.000Z')
    expect(a.to).toBe('2026-11-16T12:35:00.000Z')
    expect(b).toEqual(a)
  })

  it.each([
    [FilterRange.Day, 1],
    [FilterRange.Week, 7],
    [FilterRange.Month, 30],
    [FilterRange.Quarter, 90],
    [FilterRange.Year, 365],
  ])('turns range %s into from = now - %i days', (range, days) => {
    expect(effectiveFilters({ range }, NOW, 'UTC').from).toBe(minute(NOW - days * DAY))
  })

  it('turns range all into from = epoch 0', () => {
    expect(effectiveFilters({ range: FilterRange.All }, NOW, 'UTC').from).toBe('1970-01-01T00:00:00.000Z')
  })

  it('reads from and to for a custom range, and keeps the default for a bad bound', () => {
    const custom = effectiveFilters(
      { range: FilterRange.Custom, from: '2026-11-01T08:15:30Z', to: 'not a time' },
      NOW,
      'UTC',
    )
    expect(custom.from).toBe('2026-11-01T08:15:00.000Z')
    expect(custom.to).toBe(minute(NOW + 60_000))
  })

  it('ignores from and to unless the range is custom', () => {
    expect(effectiveFilters({ range: FilterRange.Week, from: '2020-01-01T00:00:00Z' }, NOW, 'UTC').from).toBe(
      minute(NOW - 7 * DAY),
    )
  })

  it.each([
    [undefined, SavedQueryOrigin.Interactive],
    [FilterOrigin.Interactive, SavedQueryOrigin.Interactive],
    [FilterOrigin.Automated, SavedQueryOrigin.Automated],
    [FilterOrigin.All, ''],
  ])('maps origin %s to %j', (origin, expected) => {
    expect(effectiveFilters(origin ? { origin } : {}, NOW, 'UTC').origin).toBe(expected)
  })

  it('passes the dimension filters through unchanged', () => {
    const result = effectiveFilters(
      { project: '(none)', model: 'claude-opus-5-5', ticket: 'SHOP-1', pr: '123' },
      NOW,
      'UTC',
    )
    expect(result).toMatchObject({ project: '(none)', model: 'claude-opus-5-5', ticket: 'SHOP-1', pr: '123' })
  })
})

describe('globalFilterSchema', () => {
  it('drops unknown range and origin values instead of failing', () => {
    expect(globalFilterSchema.parse({ range: '13d', origin: 'robots', project: 'idb' })).toEqual({ project: 'idb' })
  })

  it('drops empty strings', () => {
    expect(globalFilterSchema.parse({ project: '', host: '  ' })).toEqual({})
  })

  it('picks only the filter keys from a merged route search', () => {
    expect(pickFilters({ project: 'idb', part: 'p1', q: 'text', origin: 'all' })).toEqual({
      project: 'idb',
      origin: FilterOrigin.All,
    })
  })
})

describe('describeFilters', () => {
  it('names the range, the origin and each set dimension', () => {
    expect(describeFilters({ project: 'storefront' })).toBe(
      'Last 30 days, interactive sessions, project storefront',
    )
    expect(describeFilters({ range: FilterRange.Week, origin: FilterOrigin.All })).toBe('Last 7 days, all sessions')
  })
})

/**
 * Characterization: the new app sends the same filter set as the old explorer (spec unified-explorer, behavior row 7).
 * The old lists are read from the source files, so a change on either side fails here.
 */
describe('filter names match the old explorer', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const coreJs = readFileSync(`${root}explorer/public/core.js`, 'utf8')
  const queriesMjs = readFileSync(`${root}explorer/lib/queries.mjs`, 'utf8')

  it('uses the old FILTER_KEYS in the same order', () => {
    const match = /export const FILTER_KEYS = \[([^\]]*)\]/.exec(coreJs)
    expect(match).not.toBeNull()
    const oldKeys = [...(match?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect([...FILTER_KEYS]).toEqual(oldKeys)
  })

  it('gives a value for every server FILTER_DEFAULTS parameter, including tz', () => {
    const block = /export const FILTER_DEFAULTS = Object\.freeze\(\{([\s\S]*?)\}\);?/.exec(queriesMjs)?.[1] ?? ''
    const serverParams = [...block.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort()
    expect(serverParams).toContain('tz')
    const effective = effectiveFilters({}, NOW, 'UTC')
    const sent = Object.keys(effective)
      .filter((key) => key !== 'range')
      .sort()
    expect(sent).toEqual(serverParams)
  })
})

describe('applyFilterPatch with the root route middleware', () => {
  /**
   * The same root config as `router.tsx`: the filter schema and `retainSearchParams` over every filter key.
   * - `buildLocation` runs the search middlewares as a navigation does. `navigate` does not commit in the Node test environment.
   */
  async function routerAt(url: string) {
    const root = createRootRoute({
      validateSearch: globalFilterSchema,
      search: { middlewares: [retainSearchParams([...FILTER_KEYS])] },
    })
    const charts = createRoute({ getParentRoute: () => root, path: '/charts' })
    const router = createRouter({
      routeTree: root.addChildren([charts]),
      history: createMemoryHistory({ initialEntries: [url] }),
      parseSearch,
      stringifySearch,
    })
    await router.load()
    return router
  }

  it('clears retained filter keys instead of letting the middleware restore them', async () => {
    const router = await routerAt('/charts?origin=automated&project=p&host=h')
    const cleared = router.buildLocation({
      to: '/charts',
      search: (previous: Record<string, unknown>) =>
        applyFilterPatch(previous, { origin: undefined, project: '' }) as never,
    })
    expect(cleared.searchStr).toBe('?host=h')
  })

  it('still retains filters across a link that does not set them', async () => {
    const router = await routerAt('/charts?project=p')
    expect(router.buildLocation({ to: '/charts', search: {} as never }).searchStr).toBe('?project=p')
  })
})
