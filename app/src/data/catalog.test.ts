import { describe, expect, it } from 'vitest'
import { effectiveFilters, FilterOrigin, FilterRange } from '../shell/filters'
import { ignoredFilters, projectParams, type QueryInfo } from './catalog'

const NOW = Date.UTC(2026, 10, 16, 12, 0, 0)

function query(name: string, params: Array<[string, boolean]>, extra: Partial<QueryInfo> = {}): QueryInfo {
  return {
    name,
    title: name,
    description: '',
    params: params.map(([param, filter]) => ({ name: param, type: 'String', label: null, default: null, filter })),
    group: null,
    split: null,
    sort: null,
    metric: null,
    paged: 0,
    hidden: false,
    error: null,
    ...extra,
  }
}

/** The declared params of `queries/search.sql`, with the filter flag the server sets. */
const SEARCH = query('search', [
  ['q', false],
  ['from', true],
  ['to', true],
  ['kind', false],
  ['project', true],
  ['host', true],
  ['harness', true],
  ['client', true],
  ['model', true],
  ['ticket', true],
  ['pr', true],
  ['origin', true],
])
/** `queries/filter_values.sql` declares only the time window. */
const FILTER_VALUES = query('filter_values', [
  ['from', true],
  ['to', true],
])
/** `queries/session_transcript.sql` is session-scoped. */
const TRANSCRIPT = query('session_transcript', [['node', false]])

describe('projectParams', () => {
  const filters = effectiveFilters({ project: 'storefront', origin: FilterOrigin.All }, NOW, 'UTC')

  it('keeps the filter for an empty extra value, and sends all values for an empty filters override', () => {
    const interactive = effectiveFilters({}, NOW, 'UTC')
    expect(projectParams(SEARCH, interactive, { origin: '', project: '' })).toMatchObject({
      origin: 'interactive',
      project: '',
    })
    expect(projectParams(SEARCH, { ...interactive, origin: '' })).toMatchObject({ origin: '' })
  })

  it('sends every declared filter and no undeclared one', () => {
    const params = projectParams(SEARCH, filters, { q: 'retry' })
    expect(Object.keys(params).sort()).toEqual([
      'client',
      'from',
      'harness',
      'host',
      'model',
      'origin',
      'pr',
      'project',
      'q',
      'ticket',
      'to',
    ])
    expect(params).toMatchObject({
      q: 'retry',
      project: 'storefront',
      origin: '',
      from: filters.from,
      to: filters.to,
    })
    expect(params).not.toHaveProperty('tz')
    expect(params).not.toHaveProperty('kind')
  })

  it('drops filters the query does not declare', () => {
    expect(projectParams(FILTER_VALUES, filters)).toEqual({ from: filters.from, to: filters.to })
    expect(projectParams(TRANSCRIPT, filters, { node: 's1' })).toEqual({ node: 's1' })
  })

  it('lets a value in extra win over the filter value', () => {
    expect(projectParams(SEARCH, filters, { project: 'other' }).project).toBe('other')
  })

  it('drops extra keys that the query does not declare', () => {
    expect(projectParams(FILTER_VALUES, filters, { q: 'x', page: 3 })).toEqual({ from: filters.from, to: filters.to })
  })

  it('passes an identifier only when the query has it', () => {
    const sorted = query('sessions_list', [['from', true]], {
      sort: { options: ['last_ts', 'requests'], default: 'last_ts' },
    })
    expect(projectParams(sorted, filters, { sort: 'requests', group: 'project' })).toEqual({
      from: filters.from,
      sort: 'requests',
    })
  })

  it('sends tz when the query declares it', () => {
    const daily = query('overview_daily', [
      ['from', true],
      ['to', true],
      ['tz', true],
    ])
    expect(projectParams(daily, effectiveFilters({}, NOW, 'Europe/Berlin')).tz).toBe('Europe/Berlin')
  })
})

describe('ignoredFilters', () => {
  it('lists active filters that the query does not declare', () => {
    const filters = effectiveFilters({ project: 'idb', model: 'm1' }, NOW, 'UTC')
    expect(ignoredFilters(FILTER_VALUES, filters)).toEqual(['origin', 'project', 'model'])
  })

  it('never lists a filter that does not restrict anything', () => {
    const filters = effectiveFilters({ range: FilterRange.All, origin: FilterOrigin.All }, NOW, 'UTC')
    expect(ignoredFilters(TRANSCRIPT, filters)).toEqual([])
  })

  it('lists the time range when the query lacks from or to', () => {
    expect(ignoredFilters(TRANSCRIPT, effectiveFilters({}, NOW, 'UTC'))).toEqual(['time range', 'origin'])
  })

  it('lists nothing for a query that applies every filter', () => {
    expect(ignoredFilters(SEARCH, effectiveFilters({ project: 'idb', pr: '7' }, NOW, 'UTC'))).toEqual([])
  })
})
