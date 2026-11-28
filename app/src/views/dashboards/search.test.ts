import { describe, expect, it } from 'vitest'
import {
  DashboardScope,
  type DashboardSpec,
  type DashboardSummary,
  TimePreset,
  WidgetKind,
} from '../../../shared/dashboard'
import { filterDashboards, inlineParams, widgetGapStep } from './model'
import {
  ALL_VALUES,
  DashboardSort,
  dashboardSearchSchema,
  dashboardsSearchSchema,
  OwnerFilter,
  prefsVariables,
  resolveVariables,
  shareSearch,
  variableSearch,
} from './search'

const spec: DashboardSpec = {
  title: 'Board',
  variables: ['project', 'model'],
  defaults: { time: TimePreset.Month, project: 'storefront' },
  groups: [{ id: 'g_aaaaaa', title: '', widgets: [] }],
}

describe('dashboard search params', () => {
  it('reads the list filters as strings and drops bad values', () => {
    expect(
      dashboardsSearchSchema.parse({
        q: 'cost',
        scope: 'shared',
        owner: 'mine',
        pinned: '1',
        sort: 'title',
        demo: 'true',
      }),
    ).toEqual({
      q: 'cost',
      scope: DashboardScope.Shared,
      owner: OwnerFilter.Mine,
      pinned: true,
      sort: DashboardSort.Title,
      demo: true,
    })
    expect(dashboardsSearchSchema.parse({ scope: 'everyone', owner: 'x', sort: 'size', pinned: '0' })).toEqual({})
    expect(dashboardsSearchSchema.parse({ name: '2026' })).toEqual({ name: '2026' })
  })

  it('reads the variables of one dashboard in the Datadog form', () => {
    expect(
      dashboardSearchSchema.parse({
        time: '24h',
        tpl_var_project: 'idb',
        refresh: '60',
        version: '3',
        widget: 'w_abcdefgh',
        edit: '1',
      }),
    ).toEqual({
      time: TimePreset.Day,
      tpl_var_project: 'idb',
      refresh: 60,
      version: 3,
      widget: 'w_abcdefgh',
      edit: true,
    })
    expect(dashboardSearchSchema.parse({ time: 'week', version: '0', widget: 'nope' })).toEqual({})
  })

  it('accepts only the auto-refresh intervals that the control offers', () => {
    expect(dashboardSearchSchema.parse({ refresh: '900' })).toEqual({ refresh: 900 })
    expect(dashboardSearchSchema.parse({ refresh: '1' })).toEqual({})
    expect(dashboardSearchSchema.parse({ refresh: '0' })).toEqual({})
  })

  it('takes each value from the URL, then the saved values, then the dashboard defaults', () => {
    expect(resolveVariables({}, undefined, spec)).toEqual({ time: TimePreset.Month, project: 'storefront' })
    expect(resolveVariables({}, { variables: { time: TimePreset.Week, model: 'opus' } }, spec)).toEqual({
      time: TimePreset.Week,
      project: 'storefront',
      model: 'opus',
    })
    expect(
      resolveVariables(
        { time: TimePreset.Hour, tpl_var_project: ALL_VALUES },
        { variables: { project: 'other' } },
        spec,
      ),
    ).toEqual({ time: TimePreset.Hour })
    expect(resolveVariables({ from_ts: 1000, to_ts: 2000, time: TimePreset.Hour }, undefined, spec)).toEqual({
      fromTs: 1000,
      toTs: 2000,
      project: 'storefront',
    })
    expect(variableSearch('project', '')).toEqual({ tpl_var_project: ALL_VALUES })
    expect(prefsVariables({ time: TimePreset.Day, project: 'idb' })).toEqual({ time: TimePreset.Day, project: 'idb' })
  })

  it('writes every resolved value into a shared link, so a recipient with other saved values sees the same view', () => {
    const sender = resolveVariables(
      { tpl_var_project: ALL_VALUES, refresh: 60, edit: true, widget: 'w_abcdefgh' },
      { variables: { time: TimePreset.Day } },
      spec,
    )
    const link = shareSearch(sender, { tpl_var_project: ALL_VALUES, refresh: 60, edit: true, widget: 'w_abcdefgh' })
    expect(link).toEqual({
      time: TimePreset.Day,
      tpl_var_project: ALL_VALUES,
      tpl_var_model: ALL_VALUES,
      tpl_var_harness: ALL_VALUES,
      tpl_var_host: ALL_VALUES,
      refresh: 60,
    })
    const recipient = { variables: { time: TimePreset.Week, project: 'other', model: 'opus' } }
    expect(resolveVariables(dashboardSearchSchema.parse(link), recipient, spec)).toEqual(sender)
    const custom = shareSearch({ fromTs: 1000, toTs: 2000, model: 'opus' }, { version: 3, demo: true })
    expect(custom).toMatchObject({
      from_ts: 1000,
      to_ts: 2000,
      tpl_var_model: 'opus',
      tpl_var_project: ALL_VALUES,
      version: 3,
      demo: true,
    })
    expect(custom).not.toHaveProperty('time')
    expect(resolveVariables(dashboardSearchSchema.parse(custom), recipient, spec)).toEqual({
      fromTs: 1000,
      toTs: 2000,
      model: 'opus',
    })
  })
})

describe('dashboard list and SQL page helpers', () => {
  const item = (title: string, patch: Partial<DashboardSummary> = {}): DashboardSummary => ({
    dashboardId: `dash_${title.toLowerCase().padEnd(12, '0').slice(0, 12)}`,
    version: 1,
    scope: DashboardScope.Private,
    owner: 'me',
    ownerName: 'Me',
    authorName: 'Me',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    title,
    description: '',
    widgetCount: 1,
    kinds: {},
    mine: true,
    pinned: false,
    ...patch,
  })
  const rows = [
    item('Cost', { updatedAt: '2026-11-03T00:00:00.000Z' }),
    item('Alpha', { scope: DashboardScope.Shared, mine: false, ownerName: 'Sam' }),
    item('Tools', { updatedAt: '2026-11-02T00:00:00.000Z', pinned: true }),
  ]

  it('filters by text, scope, owner and pins, and sorts by change or title', () => {
    expect(filterDashboards(rows, {}, new Set()).map((row) => row.title)).toEqual(['Cost', 'Tools', 'Alpha'])
    expect(filterDashboards(rows, { sort: DashboardSort.Title }, new Set()).map((row) => row.title)).toEqual([
      'Alpha',
      'Cost',
      'Tools',
    ])
    expect(filterDashboards(rows, { q: 'sam' }, new Set()).map((row) => row.title)).toEqual(['Alpha'])
    expect(filterDashboards(rows, { owner: OwnerFilter.Others }, new Set()).map((row) => row.title)).toEqual(['Alpha'])
    expect(
      filterDashboards(rows, { scope: DashboardScope.Private, pinned: true }, new Set()).map((row) => row.title),
    ).toEqual(['Tools'])
  })

  it('gives a time series widget the step of its buckets, so its line breaks at a bucket with no row', () => {
    const widget = {
      id: 'w_00000001',
      kind: WidgetKind.TimeSeries,
      title: 'Parts',
      sql: 'SELECT toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32})) AS time',
      x: 'time',
      y: 'parts',
    } as const
    const rows = [{ time: '2026-11-13T21:00:00Z' }, { time: '2026-11-15T21:00:00Z' }, { time: '2026-11-16T00:00:00Z' }]
    expect(widgetGapStep(widget, { rows }, { time: TimePreset.Week })).toBe(10_800_000)
    expect(
      widgetGapStep(
        { ...widget, sql: 'SELECT toStartOfHour(ts) AS time' },
        {
          rows: [{ time: '2026-11-13T21:00:00Z' }, { time: '2026-11-13T22:00:00Z' }, { time: '2026-11-14T03:00:00Z' }],
        },
        { time: TimePreset.Week },
      ),
    ).toBe(3_600_000)
    expect(
      widgetGapStep(
        { ...widget, sql: 'SELECT ts AS time' },
        {
          rows: [{ time: '2026-11-13T21:00:00Z' }, { time: '2026-11-13T21:07:00Z' }, { time: '2026-11-13T21:10:00Z' }],
        },
        undefined,
      ),
    ).toBeUndefined()
    expect(
      widgetGapStep(
        { id: 'w_00000002', kind: WidgetKind.Bar, title: 'B', sql: 'S', x: 'time', y: 'v' },
        { rows },
        { time: TimePreset.Week },
      ),
    ).toBeUndefined()
  })

  it('writes the variable values into the SQL for the SQL page', () => {
    const sql =
      "SELECT 1 FROM idb.parts WHERE ts >= {from:DateTime64(3)} AND ({project:String} = '' OR project = {project:String}) GROUP BY toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32})) LIMIT {other:UInt8}"
    const params = {
      from: '2026-11-19 10:00:00.000',
      to: '2026-11-19 11:00:00.000',
      bucket_seconds: '60',
      project: "it's",
      model: '',
      harness: '',
      host: '',
    }
    expect(inlineParams(sql, params)).toBe(
      "SELECT 1 FROM idb.parts WHERE ts >= toDateTime64('2026-11-19 10:00:00.000', 3, 'UTC') AND ('it\\'s' = '' OR project = 'it\\'s') GROUP BY toStartOfInterval(ts, toIntervalSecond(60)) LIMIT {other:UInt8}",
    )
  })
})
