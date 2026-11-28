/** @packageDocumentation The shared dashboard model: IDs, variables, widget display, and the spec changes of the editor and Ask. */
import { describe, expect, it } from 'vitest'
import {
  AskChange,
  bucketSeconds,
  chartOf,
  type DashboardSpec,
  dashboardSpecSchema,
  missesNoProject,
  newDashboardId,
  PROJECT_FILTER_SQL,
  randomId,
  TIME_FILL_SQL,
  TimePreset,
  usedParams,
  WIDGET_SQL_HELP,
  WidgetKind,
  WidgetWidth,
  widgetParams,
  widgetsOf,
  widthOf,
} from '../shared/dashboard'
import {
  addGroup,
  applyAskChanges,
  describeChanges,
  duplicateWidget,
  emptySpec,
  moveWidget,
  removeGroup,
  specFromAsk,
} from '../shared/dashboard-edit'

const NOW = Date.parse('2026-11-19T12:00:00.000Z')

describe('dashboard IDs and variables', () => {
  it('makes random IDs of lower-case letters and digits', () => {
    expect(randomId(40)).toMatch(/^[0-9a-z]{40}$/)
    expect(newDashboardId()).toMatch(/^dash_[0-9a-z]{12}$/)
    expect(new Set(Array.from({ length: 200 }, newDashboardId)).size).toBe(200)
  })

  it('turns a preset or a custom range into query parameters with a bucket of 120 points or fewer', () => {
    expect(widgetParams({ time: TimePreset.Week, project: 'docs-site' }, NOW)).toEqual({
      from: '2026-11-12 12:00:00.000',
      to: '2026-11-19 12:00:00.000',
      bucket_seconds: '10800',
      project: 'docs-site',
      model: '',
      harness: '',
      host: '',
    })
    expect(widgetParams({ fromTs: NOW - 3_600_000, toTs: NOW }, NOW)).toMatchObject({
      from: '2026-11-19 11:00:00.000',
      bucket_seconds: '60',
    })
    expect(widgetParams({ time: TimePreset.All }, NOW).from).toBe('1970-01-01 00:00:00.000')
    expect(bucketSeconds(90 * 86_400_000)).toBe(86_400)
    expect(bucketSeconds(10 * 365 * 86_400_000)).toBe(604_800)
  })

  it('finds the query parameters that a widget SQL uses', () => {
    expect(
      [
        ...usedParams(
          "SELECT 1 WHERE ts >= { from:DateTime64(3)} AND ({project:String} = '' OR project = {project:String})",
        ),
      ].sort(),
    ).toEqual(['from', 'project'])
  })

  it('maps the "(none)" project choice in the taught SQL, and finds widgets that cannot match it', () => {
    expect(widgetParams({ project: '(none)' }, NOW).project).toBe('(none)')
    expect(PROJECT_FILTER_SQL).toBe(
      "({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))",
    )
    expect(WIDGET_SQL_HELP).toContain(PROJECT_FILTER_SQL)
    expect(WIDGET_SQL_HELP).toContain("({model:String} = '' OR model = {model:String})")
    expect(WIDGET_SQL_HELP).not.toContain('if({model:String}')
    expect(WIDGET_SQL_HELP).toContain(TIME_FILL_SQL)
    expect(missesNoProject(`SELECT 1 WHERE ${PROJECT_FILTER_SQL}`)).toBe(false)
    expect(missesNoProject("SELECT 1 WHERE ({project:String} = '' OR project = {project:String})")).toBe(true)
    expect(missesNoProject("SELECT 1 WHERE ({model:String} = '' OR model = {model:String})")).toBe(false)
  })

  it('draws each chart kind with the Ask chart spec, and gives a default width per kind', () => {
    expect(
      chartOf({
        id: 'w_00000001',
        kind: WidgetKind.TimeSeries,
        title: 'T',
        sql: 'S',
        x: 'time',
        y: 'v',
        style: 'area',
      }),
    ).toEqual({ kind: 'area', x: 'time', y: 'v' })
    expect(
      chartOf({
        id: 'w_00000002',
        kind: WidgetKind.Bar,
        title: 'B',
        sql: 'S',
        x: 'k',
        y: 'v',
        series: 's',
        layout: 'grouped',
      }),
    ).toEqual({ kind: 'bar', x: 'k', y: 'v', series: 's', barLayout: 'grouped' })
    expect(chartOf({ id: 'w_00000003', kind: WidgetKind.Table, title: 'R', sql: 'S' })).toBeNull()
    expect(widthOf({ id: 'w_00000004', kind: WidgetKind.Number, title: 'N', sql: 'S', column: 'v' })).toBe(
      WidgetWidth.Quarter,
    )
    expect(widthOf({ id: 'w_00000005', kind: WidgetKind.Table, title: 'R', sql: 'S', width: WidgetWidth.Half })).toBe(
      WidgetWidth.Half,
    )
  })

  it('refuses a spec with two widgets of one ID or too many widgets', () => {
    const spec = emptySpec('Twice')
    const widget = { id: 'w_00000001', kind: WidgetKind.Note, title: 'N', markdown: 'Text' } as const
    const group = spec.groups[0] as DashboardSpec['groups'][number]
    expect(dashboardSpecSchema.safeParse({ ...spec, groups: [{ ...group, widgets: [widget, widget] }] }).success).toBe(
      false,
    )
    expect(dashboardSpecSchema.safeParse({ ...spec, groups: [{ ...group, widgets: [widget] }] }).success).toBe(true)
  })
})

describe('spec changes', () => {
  const ask = specFromAsk({
    title: 'Board',
    default_time: TimePreset.Month,
    widgets: [
      { kind: WidgetKind.Number, title: 'A', sql: 'SELECT 1 AS v', column: 'v', group: 'Summary' },
      { kind: WidgetKind.Table, title: 'B', sql: 'SELECT 1 AS v', group: 'Detail' },
      { kind: WidgetKind.Number, title: 'C', sql: 'SELECT 1 AS v', column: 'v', group: 'summary' },
    ],
  })

  it('groups Ask widgets by group title in the order of their first widget', () => {
    expect(ask.groups.map((group) => [group.title, group.widgets.map((widget) => widget.title)])).toEqual([
      ['Summary', ['A', 'C']],
      ['Detail', ['B']],
    ])
    expect(ask.defaults).toEqual({ time: TimePreset.Month })
    expect(widgetsOf(ask).every((widget) => /^w_[0-9a-z]{8}$/.test(widget.id))).toBe(true)
  })

  it('applies Ask changes in order and keeps the ID of a replaced widget', () => {
    const [a, c] = [ask.groups[0]?.widgets[0]?.id ?? '', ask.groups[0]?.widgets[1]?.id ?? '']
    const next = applyAskChanges(ask, {
      title: 'Board 2',
      changes: [
        {
          op: AskChange.ReplaceWidget,
          widget_id: a,
          widget: { kind: WidgetKind.Number, title: 'A2', sql: 'SELECT 2 AS v', column: 'v' },
        },
        { op: AskChange.MoveWidget, widget_id: c, group: 'Detail', position: 0 },
        {
          op: AskChange.AddWidget,
          widget: { kind: WidgetKind.Note, title: 'Read me', markdown: 'Text', group: 'Notes' },
        },
        { op: AskChange.RenameGroup, group: 'Detail', new_title: 'Details' },
      ],
    })
    expect(next.title).toBe('Board 2')
    expect(next.groups.map((group) => [group.title, group.widgets.map((widget) => widget.title)])).toEqual([
      ['Summary', ['A2']],
      ['Details', ['C', 'B']],
      ['Notes', ['Read me']],
    ])
    expect(next.groups[0]?.widgets[0]?.id).toBe(a)
    expect(ask.groups[0]?.widgets[0]?.title).toBe('A')
    expect(() => applyAskChanges(ask, { changes: [{ op: AskChange.RemoveWidget, widget_id: 'w_zzzzzzzz' }] })).toThrow(
      'no widget with the ID',
    )
  })

  it('moves, copies and regroups widgets for the editor, and never loses a widget with a group', () => {
    const [a] = [ask.groups[0]?.widgets[0]?.id ?? '']
    const detail = ask.groups[1]?.id ?? ''
    const moved = moveWidget(ask, a, detail, 1)
    expect(moved.groups.map((group) => group.widgets.map((widget) => widget.title))).toEqual([['C'], ['B', 'A']])
    const { spec: copied, widgetId } = duplicateWidget(ask, a)
    expect(copied.groups[0]?.widgets.map((widget) => [widget.id === widgetId, widget.title])).toEqual([
      [false, 'A'],
      [true, 'A (copy)'],
      [false, 'C'],
    ])
    const { spec: grouped, groupId } = addGroup(ask, 'Extra')
    expect(grouped.groups.at(-1)).toMatchObject({ id: groupId, title: 'Extra', widgets: [] })
    expect(removeGroup(ask, detail).groups.map((group) => group.widgets.map((widget) => widget.title))).toEqual([
      ['A', 'C', 'B'],
    ])
  })

  it('writes a change note from the difference of two specs', () => {
    const [a] = [ask.groups[0]?.widgets[0]?.id ?? '']
    const next = applyAskChanges(ask, {
      changes: [
        { op: AskChange.RemoveWidget, widget_id: a },
        { op: AskChange.AddWidget, widget: { kind: WidgetKind.Note, title: 'Hello', markdown: 'Hi' } },
      ],
    })
    expect(describeChanges(ask, next)).toBe('Added Hello. Removed A.')
    expect(describeChanges(ask, ask)).toBe('No change to the widgets.')
  })
})
