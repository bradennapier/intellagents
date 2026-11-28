/** @packageDocumentation The dashboard store, routes and Ask tools against the fake ClickHouse of `test-support.ts`. */
import { describe, expect, it } from 'vitest'
import { ChartKind, ToolName } from '../shared/contract'
import {
  type Dashboard,
  DashboardAction,
  dashboardListSchema,
  dashboardSchema,
  DashboardScope,
  type DashboardSpec,
  DASHBOARDS_PATH,
  dashboardVersionSchema,
  pinnedDashboardSchema,
  PROJECT_FILTER_SQL,
  WidgetKind,
  widgetsOf,
} from '../shared/dashboard'
import { emptySpec } from '../shared/dashboard-edit'
import { AiTable } from './constants'
import { legacyDashboardId } from './dashboards'
import { handleRest } from './rest'
import { FakeDatabase, invokeHandler, Models, TestId } from './test-support'
import { createTools } from './tools'

const Alice = { id: 'account-alice', name: 'Alice' }
const Bob = { id: 'account-bob', name: 'Bob' }

/** A spec with one key number and one bar chart over the fake result (`value`, UInt64). */
function sampleSpec(title = 'Usage'): DashboardSpec {
  const spec = emptySpec(title)
  return {
    ...spec,
    variables: ['project'],
    groups: [
      {
        ...(spec.groups[0] as DashboardSpec['groups'][number]),
        widgets: [
          {
            id: 'w_number01',
            kind: WidgetKind.Number,
            title: 'Total',
            sql: `SELECT 1 AS value WHERE ${PROJECT_FILTER_SQL} OR 1`,
            column: 'value',
          },
          {
            id: 'w_barchart',
            kind: WidgetKind.Bar,
            title: 'By value',
            sql: 'SELECT 1 AS value',
            x: 'value',
            y: 'value',
          },
        ],
      },
    ],
  }
}

/** Calls one dashboard route as `account`. A thrown request error rejects with its status. */
function call(
  db: FakeDatabase,
  account: { id: string; name: string } | undefined,
  method: string,
  pathname: string,
  body?: unknown,
  query = '',
) {
  return invokeHandler(async (req, res) => {
    if (account) Object.assign(req, { explorerAccountId: account.id, explorerAccountName: account.name })
    await handleRest(req, res, { pathname, method, body }, db.store, async () => [...Models])
  }, pathname + query)
}

async function json<T>(promise: ReturnType<typeof call>, schema: { parse: (value: unknown) => T }): Promise<T> {
  const response = await promise
  return schema.parse(JSON.parse(response.text))
}

async function create(
  db: FakeDatabase,
  account = Alice,
  scope: DashboardScope = DashboardScope.Private,
  spec = sampleSpec(),
): Promise<Dashboard> {
  return json(call(db, account, 'POST', DASHBOARDS_PATH, { spec, scope, note: 'First save.' }), dashboardSchema)
}

const execution = { toolCallId: 'dashboard-call', context: {}, emitCustomEvent: () => {} }

describe('dashboard records', () => {
  it('creates a private dashboard with a global dash_ ID that only its owner sees', async () => {
    const db = new FakeDatabase()
    const made = await create(db)
    expect(made.dashboardId).toMatch(/^dash_[0-9a-z]{12}$/)
    expect(made).toMatchObject({
      version: 1,
      action: DashboardAction.Create,
      owner: Alice.id,
      ownerName: 'Alice',
      authorName: 'Alice',
      mine: true,
      canEdit: true,
      deleted: false,
    })
    expect(db.tables.get(AiTable.DashboardVersions)).toHaveLength(1)
    const own = await json(call(db, Alice, 'GET', DASHBOARDS_PATH), dashboardListSchema)
    expect(own.dashboards.map((item) => item.title)).toEqual(['Usage'])
    expect(own.dashboards[0]).toMatchObject({ widgetCount: 2, kinds: { number: 1, bar: 1 }, mine: true, pinned: false })
    expect((await json(call(db, Bob, 'GET', DASHBOARDS_PATH), dashboardListSchema)).dashboards).toEqual([])
    await expect(call(db, Bob, 'GET', `${DASHBOARDS_PATH}/${made.dashboardId}`)).rejects.toMatchObject({ status: 404 })
    await expect(call(db, undefined, 'GET', DASHBOARDS_PATH)).rejects.toMatchObject({ status: 401 })
  })

  it('saves nothing when one widget query fails, and names every failed widget', async () => {
    const db = new FakeDatabase()
    const original = db.query.getMockImplementation()
    db.query.mockImplementation(async (sql, options) => {
      if (sql.includes('broken_table')) throw new Error('Unknown table expression identifier broken_table.')
      return original?.(sql, options) as never
    })
    const spec = sampleSpec()
    const group = spec.groups[0] as DashboardSpec['groups'][number]
    group.widgets.push({
      id: 'w_broken01',
      kind: WidgetKind.Table,
      title: 'Broken table',
      sql: 'SELECT * FROM broken_table',
    })
    group.widgets.push({
      id: 'w_badchart',
      kind: WidgetKind.TimeSeries,
      title: 'Bad chart',
      sql: 'SELECT 1 AS value',
      x: 'missing',
      y: 'value',
    })
    await expect(call(db, Alice, 'POST', DASHBOARDS_PATH, { spec, scope: DashboardScope.Private })).rejects.toThrow(
      /Nothing was saved\..*Broken table.*Bad chart|Nothing was saved\..*Bad chart.*Broken table/,
    )
    expect(db.tables.get(AiTable.DashboardVersions) ?? []).toHaveLength(0)
  })

  it('keeps every version, refuses a stale base version, and restores an old version as a new one', async () => {
    const db = new FakeDatabase()
    const made = await create(db)
    const path = `${DASHBOARDS_PATH}/${made.dashboardId}`
    const renamed = { ...made.spec, title: 'Usage by day' }
    const second = await json(
      call(db, Alice, 'PUT', path, { spec: renamed, scope: DashboardScope.Private, baseVersion: 1, note: 'Renamed.' }),
      dashboardSchema,
    )
    expect(second).toMatchObject({
      version: 2,
      action: DashboardAction.Update,
      note: 'Renamed.',
      createdAt: made.createdAt,
    })
    await expect(
      call(db, Alice, 'PUT', path, { spec: made.spec, scope: DashboardScope.Private, baseVersion: 1 }),
    ).rejects.toMatchObject({ status: 409 })
    const history = await json(call(db, Alice, 'GET', `${path}/versions`), dashboardVersionSchema.array())
    expect(history.map((row) => [row.version, row.title])).toEqual([
      [2, 'Usage by day'],
      [1, 'Usage'],
    ])
    const old = await json(call(db, Alice, 'GET', path, undefined, '?version=1'), dashboardSchema)
    expect(old).toMatchObject({ version: 1, canEdit: false })
    const restored = await json(
      call(db, Alice, 'POST', `${path}/restore`, { version: 1, baseVersion: 2 }),
      dashboardSchema,
    )
    expect(restored).toMatchObject({ version: 3, action: DashboardAction.Restore, note: 'Restored version 1.' })
    expect(restored.spec.title).toBe('Usage')
  })

  it('lets every account change a shared dashboard, and only the owner change its scope or delete it', async () => {
    const db = new FakeDatabase()
    const made = await create(db, Alice, DashboardScope.Shared)
    const path = `${DASHBOARDS_PATH}/${made.dashboardId}`
    const seen = await json(call(db, Bob, 'GET', path), dashboardSchema)
    expect(seen).toMatchObject({ mine: false, canEdit: true, ownerName: 'Alice' })
    const edited = await json(
      call(db, Bob, 'PUT', path, {
        spec: { ...made.spec, description: 'Bob added this.' },
        scope: DashboardScope.Shared,
        baseVersion: 1,
      }),
      dashboardSchema,
    )
    expect(edited).toMatchObject({ version: 2, owner: Alice.id, author: Bob.id, authorName: 'Bob' })
    await expect(
      call(db, Bob, 'PUT', path, { spec: made.spec, scope: DashboardScope.Private, baseVersion: 2 }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(call(db, Bob, 'DELETE', path)).rejects.toMatchObject({ status: 403 })
    await json(call(db, Alice, 'DELETE', path, undefined, '?baseVersion=2'), dashboardSchema)
    expect((await json(call(db, Bob, 'GET', DASHBOARDS_PATH), dashboardListSchema)).dashboards).toEqual([])
    await expect(call(db, Alice, 'GET', path)).rejects.toMatchObject({ status: 404 })
    await expect(call(db, Bob, 'POST', `${path}/restore`, { version: 2 })).rejects.toMatchObject({ status: 403 })
    const back = await json(call(db, Alice, 'POST', `${path}/restore`, { version: 2 }), dashboardSchema)
    expect(back).toMatchObject({ version: 4, deleted: false })
    expect((await json(call(db, Bob, 'GET', DASHBOARDS_PATH), dashboardListSchema)).dashboards).toHaveLength(1)
  })

  it('lists the deleted dashboards for their owner only, with the version that brings each back', async () => {
    const db = new FakeDatabase()
    const made = await create(db, Alice, DashboardScope.Shared)
    const path = `${DASHBOARDS_PATH}/${made.dashboardId}`
    const gone = await json(call(db, Alice, 'DELETE', path, undefined, '?baseVersion=1'), dashboardSchema)
    expect(gone).toMatchObject({ version: 2, deleted: true })
    const own = await json(call(db, Alice, 'GET', DASHBOARDS_PATH), dashboardListSchema)
    expect(own.dashboards).toEqual([])
    expect(own.deleted).toHaveLength(1)
    expect(own.deleted[0]).toMatchObject({
      dashboardId: made.dashboardId,
      title: 'Usage',
      version: 2,
      restoreVersion: 1,
      mine: true,
    })
    expect((await json(call(db, Bob, 'GET', DASHBOARDS_PATH), dashboardListSchema)).deleted).toEqual([])
    await expect(call(db, Alice, 'GET', path)).rejects.toThrow('Recently deleted')
    await expect(call(db, Bob, 'GET', path)).rejects.toThrow('Only its owner can restore it')
    const back = await json(call(db, Alice, 'POST', `${path}/restore`, { version: 1, baseVersion: 2 }), dashboardSchema)
    expect(back).toMatchObject({ version: 3, deleted: false })
    const after = await json(call(db, Alice, 'GET', DASHBOARDS_PATH), dashboardListSchema)
    expect(after.deleted).toEqual([])
    expect(after.dashboards.map((item) => item.dashboardId)).toEqual([made.dashboardId])
  })

  it('refuses a widget whose project filter cannot match the "(none)" choice of the bar', async () => {
    const db = new FakeDatabase()
    const spec = sampleSpec()
    const group = spec.groups[0] as DashboardSpec['groups'][number]
    group.widgets.push({
      id: 'w_oldform1',
      kind: WidgetKind.Table,
      title: 'Old form',
      sql: "SELECT 1 AS value WHERE ({project:String} = '' OR project = {project:String})",
    })
    await expect(call(db, Alice, 'POST', DASHBOARDS_PATH, { spec, scope: DashboardScope.Private })).rejects.toThrow(
      /Widget "Old form".*\(none\)/,
    )
    expect(db.tables.get(AiTable.DashboardVersions) ?? []).toHaveLength(0)
  })

  it('keeps pins and saved variable values per account', async () => {
    const db = new FakeDatabase()
    const made = await create(db, Alice, DashboardScope.Shared)
    const path = `${DASHBOARDS_PATH}/${made.dashboardId}`
    const pins = await json(call(db, Alice, 'PUT', `${path}/pin`, { pinned: true }), pinnedDashboardSchema.array())
    expect(pins).toEqual([{ dashboardId: made.dashboardId, title: 'Usage' }])
    expect(await json(call(db, Bob, 'GET', `${DASHBOARDS_PATH}/pins`), pinnedDashboardSchema.array())).toEqual([])
    expect((await json(call(db, Alice, 'GET', DASHBOARDS_PATH), dashboardListSchema)).dashboards[0]?.pinned).toBe(true)
    expect(await json(call(db, Alice, 'PUT', `${path}/pin`, { pinned: false }), pinnedDashboardSchema.array())).toEqual(
      [],
    )
    await call(db, Bob, 'PUT', `${path}/prefs`, {
      variables: { time: '30d', project: 'docs-site' },
      collapsed: { g_aaaaaa: true },
    })
    expect(JSON.parse((await call(db, Bob, 'GET', `${path}/prefs`)).text)).toEqual({
      variables: { time: '30d', project: 'docs-site' },
      collapsed: { g_aaaaaa: true },
    })
    expect(JSON.parse((await call(db, Alice, 'GET', `${path}/prefs`)).text)).toEqual({})
  })

  it('refuses every route on a private dashboard of another account, and writes nothing', async () => {
    const db = new FakeDatabase()
    const made = await create(db)
    const path = `${DASHBOARDS_PATH}/${made.dashboardId}`
    const refused = [
      () => call(db, Bob, 'PUT', `${path}/pin`, { pinned: true }),
      () => call(db, Bob, 'PUT', `${path}/prefs`, { variables: { time: '30d' } }),
      () => call(db, Bob, 'GET', `${path}/versions`),
      () => call(db, Bob, 'GET', path, undefined, '?version=1'),
      () => call(db, Bob, 'POST', `${path}/restore`, { version: 1, baseVersion: 1 }),
      () => call(db, Bob, 'POST', `${path}/clone`, {}),
      () =>
        call(db, Bob, 'PUT', path, {
          spec: sampleSpec('Taken'),
          scope: DashboardScope.Shared,
          note: 'Take it.',
          baseVersion: 1,
        }),
      () => call(db, Bob, 'DELETE', path, undefined, '?baseVersion=1'),
    ]
    for (const attempt of refused) await expect(attempt()).rejects.toMatchObject({ status: 404 })
    expect(db.tables.get(AiTable.DashboardVersions)).toHaveLength(1)
    expect(db.tables.get(AiTable.DashboardPins) ?? []).toHaveLength(0)
    expect(db.tables.get(AiTable.DashboardPrefs) ?? []).toHaveLength(0)
  })

  it('runs the stored SQL of one widget with the variable values as query parameters', async () => {
    const db = new FakeDatabase()
    const made = await create(db)
    const widget = widgetsOf(made.spec)[0]
    const response = await call(
      db,
      Alice,
      'POST',
      `${DASHBOARDS_PATH}/${made.dashboardId}/widgets/${widget?.id}/result`,
      { variables: { time: '24h', project: 'docs-site' } },
    )
    expect(JSON.parse(response.text)).toMatchObject({ rows: [{ value: 1 }], truncated: false })
    const last = db.query.mock.calls.at(-1)
    expect(last?.[0]).toBe(widget && 'sql' in widget ? widget.sql : '')
    expect(last?.[1]?.params).toMatchObject({ project: 'docs-site', model: '', bucket_seconds: '900' })
    await expect(
      call(db, Alice, 'POST', `${DASHBOARDS_PATH}/${made.dashboardId}/widgets/w_zzzzzzzz/result`, {}),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      call(db, Bob, 'POST', `${DASHBOARDS_PATH}/${made.dashboardId}/widgets/${widget?.id}/result`, {}),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('moves older name-based panel groups into shared dashboards once, with a fixed ID per name', async () => {
    const db = new FakeDatabase()
    const panel = (id: string, title: string, created: string) => ({
      panel_id: id,
      dashboard: 'Cost watch',
      title,
      sql: 'SELECT 1 AS value',
      chart: JSON.stringify({ kind: ChartKind.Line, x: 'value', y: 'value' }),
      thread_id: TestId.Thread,
      deleted: 0,
      created_at: created,
      updated_at: created,
    })
    db.tables.set(AiTable.Panels, [
      panel('p2', 'Second', '2026-11-18T10:00:00.000Z'),
      panel('p1', 'First', '2026-11-17T10:00:00.000Z'),
    ])
    const before = await json(call(db, Bob, 'GET', DASHBOARDS_PATH), dashboardListSchema)
    expect(before.legacyGroups).toEqual([{ name: 'Cost watch', panelCount: 2, changedAt: '2026-11-18T10:00:00.000Z' }])
    const migrated = JSON.parse((await call(db, Bob, 'POST', `${DASHBOARDS_PATH}/legacy`)).text)
    expect(migrated.created).toEqual([{ dashboardId: legacyDashboardId('Cost watch'), title: 'Cost watch' }])
    expect(JSON.parse((await call(db, Bob, 'POST', `${DASHBOARDS_PATH}/legacy`)).text).created).toEqual([])
    const after = await json(call(db, Alice, 'GET', DASHBOARDS_PATH), dashboardListSchema)
    expect(after.legacyGroups).toEqual([])
    expect(after.dashboards[0]).toMatchObject({
      title: 'Cost watch',
      scope: DashboardScope.Shared,
      legacyName: 'Cost watch',
      ownerName: 'Bob',
    })
    const opened = await json(
      call(db, Alice, 'GET', `${DASHBOARDS_PATH}/${legacyDashboardId('Cost watch')}`),
      dashboardSchema,
    )
    expect(widgetsOf(opened.spec).map((widget) => [widget.title, widget.kind])).toEqual([
      ['First', WidgetKind.TimeSeries],
      ['Second', WidgetKind.TimeSeries],
    ])
    expect(
      JSON.parse((await call(db, Alice, 'GET', `${DASHBOARDS_PATH}/legacy`, undefined, '?name=Cost%20watch')).text),
    ).toEqual({ dashboardId: legacyDashboardId('Cost watch') })
  })

  it('clones a readable dashboard as a private copy of the reader', async () => {
    const db = new FakeDatabase()
    const made = await create(db, Alice, DashboardScope.Shared)
    const copy = await json(call(db, Bob, 'POST', `${DASHBOARDS_PATH}/${made.dashboardId}/clone`, {}), dashboardSchema)
    expect(copy).toMatchObject({
      owner: Bob.id,
      scope: DashboardScope.Private,
      action: DashboardAction.Clone,
      version: 1,
    })
    expect(copy.spec.title).toBe('Usage (copy)')
    expect(copy.dashboardId).not.toBe(made.dashboardId)
  })
})

describe('the Ask dashboard tools', () => {
  function toolsFor(db: FakeDatabase, account: { id: string; name: string }) {
    const { tools } = createTools(db.store, {
      threadId: TestId.Thread,
      model: Models[0].id,
      owner: account.id,
      ownerName: account.name,
    })
    return (name: string) => {
      const tool = tools.find((item) => item.name === name)
      if (!tool?.execute) throw new Error(`Missing tool ${name}`)
      return tool.execute.bind(tool) as (input: unknown, context?: unknown) => Promise<Record<string, unknown>>
    }
  }
  const widgets = [
    { kind: WidgetKind.Number, title: 'Total', sql: 'SELECT 1 AS value', column: 'value', group: 'Summary' },
    {
      kind: WidgetKind.TimeSeries,
      title: 'Per day',
      sql: 'SELECT 1 AS value',
      x: 'value',
      y: 'value',
      group: 'Trends',
    },
  ]

  it('creates, reads, updates and restores an own dashboard, and states its scope', async () => {
    const db = new FakeDatabase()
    const tool = toolsFor(db, Alice)
    const created = await tool(ToolName.CreateDashboard)(
      { title: 'Ask board', scope: DashboardScope.Private, widgets },
      execution,
    )
    expect(created).toMatchObject({
      title: 'Ask board',
      version: 1,
      scope: DashboardScope.Private,
      widgetCount: 2,
      href: `/dashboards/${created.dashboardId}`,
    })
    expect(created.message).toContain('only its owner sees it')
    const read = await tool(ToolName.ReadDashboard)({ dashboard_id: created.dashboardId }, execution)
    expect(read).toMatchObject({ owned_by_you: true, change_tool: 'update_dashboard' })
    const groups = read.groups as { title: string; widgets: { id: string; title: string }[] }[]
    expect(groups.map((group) => group.title)).toEqual(['Summary', 'Trends'])
    const target = groups[1]?.widgets[0]?.id
    const updated = await tool(ToolName.UpdateDashboard)(
      {
        dashboard_id: created.dashboardId,
        base_version: 1,
        note: 'Bars instead of a line.',
        changes: [
          {
            op: 'replace_widget',
            widget_id: target,
            widget: { kind: WidgetKind.Bar, title: 'Per day', sql: 'SELECT 1 AS value', x: 'value', y: 'value' },
          },
        ],
      },
      execution,
    )
    expect(updated).toMatchObject({ version: 2, widgetCount: 2 })
    const after = await tool(ToolName.ReadDashboard)({ dashboard_id: created.dashboardId }, execution)
    const kept = (after.groups as { widgets: { id: string; kind: string }[] }[])[1]?.widgets[0]
    expect(kept).toMatchObject({ id: target, kind: WidgetKind.Bar })
    await expect(
      tool(ToolName.UpdateDashboard)(
        { dashboard_id: created.dashboardId, base_version: 1, note: 'Late.', changes: [] },
        execution,
      ),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      tool(ToolName.UpdateDashboard)(
        {
          dashboard_id: created.dashboardId,
          base_version: 2,
          note: 'Bad.',
          changes: [{ op: 'remove_widget', widget_id: 'w_zzzzzzzz' }],
        },
        execution,
      ),
    ).rejects.toThrow('no widget with the ID w_zzzzzzzz')
    const restored = await tool(ToolName.RestoreDashboard)(
      { dashboard_id: created.dashboardId, version: 1, base_version: 2 },
      execution,
    )
    expect(restored).toMatchObject({ version: 3 })
    await expect(
      tool(ToolName.DeleteDashboard)({ dashboard_id: created.dashboardId, title: 'Other' }, execution),
    ).rejects.toThrow('The title does not match')
    const deleted = await tool(ToolName.DeleteDashboard)(
      { dashboard_id: created.dashboardId, title: 'Ask board' },
      execution,
    )
    expect(deleted).toMatchObject({ version: 4 })
    expect(deleted.message).toContain('restore_dashboard with version 3 and base_version 4')
    expect((await tool(ToolName.ListDashboards)({}, execution)).dashboards).toEqual([])
    const found = await tool(ToolName.ListDashboards)({ query: 'ask', include_deleted: true }, execution)
    expect(found.dashboards).toEqual([
      expect.objectContaining({ dashboard_id: created.dashboardId, deleted: true, version: 4, restore_version: 3 }),
    ])
    expect(await tool(ToolName.ReadDashboard)({ dashboard_id: created.dashboardId }, execution)).toMatchObject({
      deleted: true,
      version: 4,
      restore_version: 3,
    })
    await expect(
      toolsFor(db, Bob)(ToolName.ListDashboards)({ include_deleted: true }, execution),
    ).resolves.toMatchObject({ dashboards: [] })
    expect(
      await tool(ToolName.RestoreDashboard)(
        { dashboard_id: created.dashboardId, version: 3, base_version: 4 },
        execution,
      ),
    ).toMatchObject({ version: 5 })
    expect((await tool(ToolName.ListDashboards)({}, execution)).dashboards).toHaveLength(1)
  })

  it('refuses the normal tools for a shared dashboard of another account, and changes it only with change_shared_dashboard', async () => {
    const db = new FakeDatabase()
    const created = await toolsFor(db, Alice)(ToolName.CreateDashboard)(
      { title: 'Team board', scope: DashboardScope.Shared, widgets },
      execution,
    )
    const bob = toolsFor(db, Bob)
    const read = await bob(ToolName.ReadDashboard)({ dashboard_id: created.dashboardId }, execution)
    expect(read).toMatchObject({ owned_by_you: false, owner_name: 'Alice', change_tool: 'change_shared_dashboard' })
    const change = {
      dashboard_id: created.dashboardId,
      base_version: 1,
      note: 'Add a table.',
      changes: [{ op: 'add_widget', widget: { kind: WidgetKind.Table, title: 'Rows', sql: 'SELECT 1 AS value' } }],
    }
    await expect(bob(ToolName.UpdateDashboard)(change, execution)).rejects.toThrow('Use change_shared_dashboard')
    await expect(
      bob(ToolName.RestoreDashboard)({ dashboard_id: created.dashboardId, version: 1, base_version: 1 }, execution),
    ).rejects.toThrow('change_shared_dashboard')
    await expect(
      bob(ToolName.DeleteDashboard)({ dashboard_id: created.dashboardId, title: 'Team board' }, execution),
    ).rejects.toThrow('change_shared_dashboard')
    const changed = await bob(ToolName.ChangeSharedDashboard)(change, execution)
    expect(changed).toMatchObject({ version: 2, widgetCount: 3, ownerName: 'Alice' })
    expect(changed.message).toContain('Every account sees the change')
    await expect(
      toolsFor(db, Alice)(ToolName.ChangeSharedDashboard)({ ...change, base_version: 2 }, execution),
    ).rejects.toThrow('Use update_dashboard')
  })

  it('refuses every Ask tool on a private dashboard of another account', async () => {
    const db = new FakeDatabase()
    const created = await toolsFor(db, Alice)(ToolName.CreateDashboard)(
      { title: 'Alice only', scope: DashboardScope.Private, widgets },
      execution,
    )
    const bob = toolsFor(db, Bob)
    const id = created.dashboardId
    expect((await bob(ToolName.ListDashboards)({ include_deleted: true }, execution)).dashboards).toEqual([])
    await expect(bob(ToolName.ReadDashboard)({ dashboard_id: id }, execution)).rejects.toMatchObject({ status: 404 })
    await expect(bob(ToolName.ReadDashboard)({ dashboard_id: id, version: 1 }, execution)).rejects.toMatchObject({
      status: 404,
    })
    const change = {
      dashboard_id: id,
      base_version: 1,
      note: 'Take it.',
      changes: [{ op: 'remove_widget', widget_id: 'w_zzzzzzzz' }],
    }
    await expect(bob(ToolName.UpdateDashboard)(change, execution)).rejects.toMatchObject({ status: 404 })
    await expect(bob(ToolName.ChangeSharedDashboard)(change, execution)).rejects.toMatchObject({ status: 404 })
    await expect(
      bob(ToolName.RestoreDashboard)({ dashboard_id: id, version: 1, base_version: 1 }, execution),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      bob(ToolName.DeleteDashboard)({ dashboard_id: id, title: 'Alice only' }, execution),
    ).rejects.toMatchObject({ status: 404 })
    expect(db.tables.get(AiTable.DashboardVersions)).toHaveLength(1)
  })

  it('saves nothing when a new widget query fails', async () => {
    const db = new FakeDatabase()
    const tool = toolsFor(db, Alice)
    await expect(
      tool(ToolName.CreateDashboard)(
        {
          title: 'Bad board',
          scope: DashboardScope.Private,
          widgets: [{ kind: WidgetKind.Bar, title: 'Bars', sql: 'SELECT 1 AS value', x: 'day', y: 'value' }],
        },
        execution,
      ),
    ).rejects.toThrow('Widget "Bars"')
    expect(db.tables.get(AiTable.DashboardVersions) ?? []).toHaveLength(0)
  })
})
