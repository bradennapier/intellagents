import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { indexOrder, QUERY_INDEX_ORDER, QueryName } from './details'

const queriesDir = join(import.meta.dirname, '../../../../queries')

const entry = (name: string, hidden = false) => ({ name, hidden })

/** A server-order list (by file name) with a hidden query, a listed query out of place and unlisted queries. */
const sample = [
  entry('compare_cost'),
  entry('explain_slice'),
  entry('filter_values', true),
  entry('overview_totals'),
  entry('search'),
  entry('top_sessions'),
  entry('home_usage', true),
  entry('distributions'),
]

describe('indexOrder', () => {
  it('puts the listed queries first, in the listed order', () => {
    expect(
      indexOrder(sample)
        .map((query) => query.name)
        .slice(0, 3),
    ).toEqual([QueryName.OverviewTotals, QueryName.CompareCost, QueryName.TopSessions])
  })

  it('puts the other queries after them, by name', () => {
    expect(
      indexOrder(sample)
        .map((query) => query.name)
        .slice(3),
    ).toEqual(['distributions', 'explain_slice', 'search'])
  })

  it('loses no visible query and shows none twice', () => {
    const names = indexOrder(sample).map((query) => query.name)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual(
      sample
        .filter((query) => !query.hidden)
        .map((query) => query.name)
        .sort(),
    )
  })

  it('never shows a hidden query, even a listed one', () => {
    const names = indexOrder([entry('overview_totals', true), entry('search')]).map((query) => query.name)
    expect(names).toEqual(['search'])
  })

  it('skips a listed name that has no query', () => {
    expect(indexOrder([entry('search')]).map((query) => query.name)).toEqual(['search'])
  })
})

describe('QUERY_INDEX_ORDER', () => {
  it('has each name once', () => {
    expect(new Set(QUERY_INDEX_ORDER).size).toBe(QUERY_INDEX_ORDER.length)
    expect(QUERY_INDEX_ORDER).toHaveLength(Object.keys(QueryName).length)
  })

  it('has a file in queries/ for each name', () => {
    expect(readdirSync(queriesDir).length).toBeGreaterThan(0)
    for (const name of QUERY_INDEX_ORDER) expect(existsSync(join(queriesDir, `${name}.sql`)), name).toBe(true)
  })
})
