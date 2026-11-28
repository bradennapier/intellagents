import { describe, expect, it } from 'vitest'
import { ColumnKind } from '../data/format'
import { TOKEN_PARTS } from '../data/token-parts'
import { minMaxSample } from '../gallery/charts/sampling'
import { NEUTRAL, SERIES } from '../gallery/palette'
import { compareSearchSchema } from '../views/compare/search'
import { validateQuerySearch } from '../views/queries/search'
import { sessionSearchSchema } from '../views/session/search'
import { sessionsSearchSchema } from '../views/sessions/search'
import { trendsSearchSchema } from '../views/trends/search'
import { buildChartModel, ChartForm, OTHER } from './chart/chart-model'
import { filterSummary } from './filters'
import { SharedElement, transitionName } from './motion'
import { AskParam, rootSearchSchema, withAsk } from './root-search'
import { nextDirection, SortDirection, sortRows } from './table/table-model'

describe('sortRows', () => {
  const rows = [
    { v: 10, t: 'b2' },
    { v: null, t: '' },
    { v: 2, t: 'b10' },
    { v: 33, t: 'a' },
  ]
  it('sorts numbers as numbers and puts empty values last in both directions', () => {
    expect(sortRows(rows, 'v', ColumnKind.Number, SortDirection.Ascending).map((row) => row.v)).toEqual([
      2,
      10,
      33,
      null,
    ])
    expect(sortRows(rows, 'v', ColumnKind.Number, SortDirection.Descending).map((row) => row.v)).toEqual([
      33,
      10,
      2,
      null,
    ])
  })
  it('sorts text with numeric collation', () => {
    expect(sortRows(rows, 't', ColumnKind.Text, SortDirection.Ascending).map((row) => row.t)).toEqual([
      'a',
      'b2',
      'b10',
      '',
    ])
  })
  it('sorts times by instant', () => {
    const times = [{ at: '2026-11-16T10:00:00Z' }, { at: '2026-01-02T10:00:00Z' }]
    expect(sortRows(times, 'at', ColumnKind.Time, SortDirection.Ascending)[0]?.at).toBe('2026-01-02T10:00:00Z')
  })
  it('starts ascending and toggles', () => {
    expect(nextDirection(null)).toBe(SortDirection.Ascending)
    expect(nextDirection(SortDirection.Ascending)).toBe(SortDirection.Descending)
    expect(nextDirection(SortDirection.Descending)).toBe(SortDirection.Ascending)
  })
})

describe('buildChartModel', () => {
  const columns = [
    { name: 'key', type: 'String' },
    { name: 'key2', type: 'String' },
    { name: 'sessions', type: 'UInt64' },
  ]
  it('folds series past 8 into Other, in the neutral color', () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({ key: 'p', key2: `s${index}`, sessions: 100 - index }))
    const model = buildChartModel(
      { columns, rows },
      { kind: ChartForm.Bar, x: ['key'], y: ['sessions'], series: 'key2' },
    )
    expect(model?.series.map((entry) => entry.name)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6', OTHER])
    expect(model?.series.at(-1)?.color).toBe(NEUTRAL)
    expect(model?.series[0]?.color).toBe(SERIES[0])
  })
  it('keeps two long values with the same first 60 characters as two categories with full keys', () => {
    const prefix = `/home/user/projects/storefront/.worktrees/${'x'.repeat(40)}`
    const rows = [
      { key: `${prefix}-alpha`, key2: 'a', sessions: 3 },
      { key: `${prefix}-beta`, key2: 'b', sessions: 7 },
    ]
    const model = buildChartModel(
      { columns, rows },
      { kind: ChartForm.Bar, x: ['key'], y: ['sessions'], series: 'key2' },
    )
    expect(model?.labels).toEqual([`${prefix}-alpha`, `${prefix}-beta`])
    expect([...(model?.rowsOf.keys() ?? [])]).toEqual([`${prefix}-alpha`, `${prefix}-beta`])
    expect(
      model?.data
        .filter((datum) => datum.value > 0)
        .map((datum) => datum.value)
        .sort(),
    ).toEqual([3, 7])
  })
  it('keeps the 20 largest ranked bars', () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ key: `k${index}`, key2: '', sessions: index }))
    const model = buildChartModel({ columns, rows }, { kind: ChartForm.HBar, x: ['key'], y: ['sessions'] })
    expect(model?.labels).toHaveLength(20)
    expect(model?.labels[0]).toBe('k29')
  })
  it('stacks the token parts in their fixed colors, and names an empty key "None"', () => {
    const parts = [{ name: 'key', type: 'String' }, ...TOKEN_PARTS.map((part) => ({ name: part.key, type: 'UInt64' }))]
    const model = buildChartModel(
      {
        columns: parts,
        rows: [{ key: '', input_tokens: 1, cache_write_tokens: 2, cache_read_tokens: 3, output_tokens: 4 }],
      },
      { kind: ChartForm.Bar, x: ['key'], y: [] },
      { parts: TOKEN_PARTS },
    )
    expect(model?.series.map((entry) => entry.color)).toEqual([
      'var(--tok-input)',
      'var(--tok-cwrite)',
      'var(--tok-cread)',
      'var(--tok-output)',
    ])
    expect(model?.labels).toEqual(['None'])
    expect(model?.rowsOf.get('None')).toHaveLength(1)
  })
  it('gives null for a result that cannot draw', () => {
    expect(buildChartModel({ columns, rows: [] }, { kind: ChartForm.Bar, x: ['key'], y: ['sessions'] })).toBeNull()
    expect(
      buildChartModel({ columns, rows: [{ key: 'a' }] }, { kind: ChartForm.Bar, x: ['missing'], y: ['sessions'] }),
    ).toBeNull()
  })
})

describe('transitionName', () => {
  it('gives a valid, one-to-one CSS identifier', () => {
    expect(transitionName(SharedElement.SessionTitle, '3b64d766-290b')).toBe('session-title-3b64d766-290b')
    expect(transitionName(SharedElement.Tag, 'a b')).toBe('tag-a_0020b')
    expect(transitionName(SharedElement.Tag, 'a_b')).toBe('tag-a_005fb')
    expect(transitionName(SharedElement.Tag, 'a_0020b')).not.toBe(transitionName(SharedElement.Tag, 'a b'))
    expect(transitionName(SharedElement.ChartCard, 'tools')).toMatch(/^[A-Za-z][\w-]*$/)
  })
})

describe('search params', () => {
  it('validates the global ask key on the root route, and drops a bad value', () => {
    expect(rootSearchSchema.parse({ ask: AskParam.New, project: 'storefront' })).toMatchObject({
      ask: 'new',
      project: 'storefront',
    })
    expect(rootSearchSchema.parse({ ask: 'thread 1' }).ask).toBe('thread 1')
    expect(rootSearchSchema.parse({ ask: '   ' }).ask).toBeUndefined()
    expect(rootSearchSchema.parse({ ask: 'x'.repeat(201) }).ask).toBeUndefined()
  })

  it('sets ask on the current search and keeps every other key, as the rail and the palette do', () => {
    const current = { project: 'storefront', origin: 'all', part: 'p1', q: 'find me' }
    expect(withAsk(current, 't-42')).toEqual({ ...current, ask: 't-42' })
    expect(withAsk({ ask: 'old' }, AskParam.New)).toEqual({ ask: 'new' })
  })

  it('reads the session, sessions, compare and trends keys, and drops bad values', () => {
    expect(sessionSearchSchema.parse({ part: 'p', q: 'x', node: 'n', view: 'anatomy', page: '3' })).toEqual({
      part: 'p',
      q: 'x',
      node: 'n',
      view: 'anatomy',
      page: 3,
    })
    expect(sessionSearchSchema.parse({ view: 'other', page: '-1' })).toEqual({})
    expect(
      sessionsSearchSchema.parse({ search: 'shop-12', min_fresh_tokens: '1000', max_duration_s: '60', tag: 'perf' }),
    ).toMatchObject({ search: 'shop-12', min_fresh_tokens: 1000, max_duration_s: 60, tag: 'perf' })
    expect(compareSearchSchema.parse({ metric: 'tool_calls', dim: 'tool', split: 'none', top: '50' })).toEqual({
      metric: 'tool_calls',
      dim: 'tool',
      split: 'none',
      top: '50',
    })
    expect(compareSearchSchema.parse({ metric: 'nope', dim: 'nope', top: '7' })).toEqual({})
    expect(trendsSearchSchema.parse({ bucket: 'week', split: 'model', movers: 'tool' })).toEqual({
      bucket: 'week',
      split: 'model',
      movers: 'tool',
    })
    expect(trendsSearchSchema.parse({ split: 'tool', movers: 'git_branch' })).toEqual({
      split: 'tool',
      movers: 'git_branch',
    })
    expect(trendsSearchSchema.parse({ bucket: 'month', split: 'day', movers: 'week' })).toEqual({})
  })

  it('keeps the p.<name> keys of a saved query', () => {
    expect(
      validateQuerySearch({ m: 'calls', 'p.program': 'git', 'p.': 'x', project: 'storefront', group: 'tool' }),
    ).toEqual({
      m: 'calls',
      group: 'tool',
      'p.program': 'git',
    })
  })
})

describe('filterSummary', () => {
  it('writes the old explorer sentence under a page title', () => {
    expect(filterSummary({})).toBe('Last 30 days, all projects, interactive sessions only.')
    expect(filterSummary({ range: '7d', project: 'storefront', origin: 'all', pr: 'a/b#1' })).toBe(
      'Last 7 days, Project storefront, PR a/b#1, all sessions.',
    )
    expect(filterSummary({ range: 'custom', from: '2026-11-01T00:00' })).toBe(
      '2026-11-01T00:00 to now, all projects, interactive sessions only.',
    )
  })
})

describe('minMaxSample', () => {
  it('keeps the smallest and largest point of each range, so the envelope stays', () => {
    const points = Array.from({ length: 1000 }, (_, n) => ({ n, context: n % 2 === 0 ? 1000 + n : 10 }))
    const kept = minMaxSample(
      points,
      (point) => point.n,
      (point) => point.context,
      50,
    )
    expect(kept.length).toBeLessThanOrEqual(100)
    expect(Math.max(...kept.map((point) => point.context))).toBe(1998)
    expect(Math.min(...kept.map((point) => point.context))).toBe(10)
    expect(kept.map((point) => point.n)).toEqual([...kept.map((point) => point.n)].sort((a, b) => a - b))
  })
  it('returns a small input unchanged', () => {
    const points = [
      { n: 2, context: 1 },
      { n: 1, context: 2 },
    ]
    expect(
      minMaxSample(
        points,
        (point) => point.n,
        (point) => point.context,
        50,
      ),
    ).toEqual([points[1], points[0]])
  })
})
