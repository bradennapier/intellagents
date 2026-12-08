import { describe, expect, it } from 'vitest'
import type { ModelMessage } from '@tanstack/ai'
import { chatSettingsSchema } from '../shared/chat-settings'
import { compactQueryRows } from './tool-context'
import { QuerySettings } from './clickhouse'
import { ChartKind, HISTORY_ONLY_TOOLS, noteSchema, NoteKind, SqlKind, ToolName } from '../shared/contract'
import { AiTable, Limits } from './constants'
import { createTools } from './tools'
import { Models, FakeDatabase, result, TestId } from './test-support'

const execution = { toolCallId: 'call-1', context: {}, emitCustomEvent: () => {} }
function setup() {
  const db = new FakeDatabase()
  const { tools: registered } = createTools(db.store, {
    threadId: TestId.Thread,
    model: Models[0].id,
    owner: 'test-owner',
  })
  function tools(name: string) {
    const tool = registered.find((item) => item.name === name)
    if (!tool) throw new Error(`Missing tool ${name}`)
    return tool
  }
  return { db, tools, registered }
}

describe('the Ask tools', () => {
  it('registers exactly the shared names and describes the current data', async () => {
    const { db, tools, registered } = setup()
    expect(registered.map((tool) => tool.name).sort()).toEqual(
      Object.values(ToolName)
        .filter((name) => !HISTORY_ONLY_TOOLS.has(name))
        .sort(),
    )
    const output = await tools(ToolName.DescribeData).execute?.({}, execution)
    expect(output).toMatchObject({ notes: expect.stringContaining('idb.parts') })
    expect(db.query.mock.calls[0]?.[0]).toContain('FROM system.columns')
    await tools(ToolName.DescribeData).execute?.({ database: 'idb', table: 'sessions' }, execution)
    expect(db.query.mock.calls.at(-1)).toEqual([
      expect.stringContaining('database = {database:String} AND table = {table:String}'),
      expect.objectContaining({ params: { database: 'idb', table: 'sessions' } }),
    ])
  })
  it('limits query rows for the UI and the model and passes the reader cap', async () => {
    const { db, tools } = setup()
    db.queryResult = result(Array.from({ length: 800 }, (_, value) => ({ value })))
    const input = {
      sql: 'SELECT number AS value FROM numbers(800)',
      title: 'Numbers',
      chart: { kind: ChartKind.Line, x: 'value', y: 'value' },
    }
    const output = await tools(ToolName.RunQuery).execute?.(input, execution)
    expect(output).toMatchObject({ rowCount: 800, chart: input.chart })
    if (!output || !('rows' in output)) throw new Error('Expected a query result.')
    expect(output.rows).toHaveLength(Limits.UiRows)
    const messages: ModelMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: execution.toolCallId,
            type: 'function',
            function: { name: ToolName.RunQuery, arguments: JSON.stringify(input) },
          },
        ],
      },
      { role: 'tool', toolCallId: execution.toolCallId, content: JSON.stringify(output) },
    ]
    const compact = compactQueryRows(messages).at(-1)?.content
    expect(typeof compact).toBe('string')
    if (typeof compact !== 'string') throw new Error('Expected a text result for the model.')
    expect(JSON.parse(compact)).toMatchObject({
      rows: expect.any(Array),
      columns: [{ name: 'value', type: 'UInt64' }],
      rowCount: 800,
      elapsedMs: 12,
    })
    expect(JSON.parse(compact).rows).toHaveLength(Limits.ModelRows)
    expect(messages[1]?.content).toEqual(JSON.stringify(output))
    expect(db.query.mock.calls[1]?.[1]?.settings).toEqual({
      ...QuerySettings.Analytics,
      max_result_rows: '10000',
      result_overflow_mode: 'break',
    })
    expect(db.command).not.toHaveBeenCalled()
  })
  it('rejects non-read queries and unknown chart columns', async () => {
    const { db, tools } = setup()
    await expect(
      tools(ToolName.RunQuery).execute?.({ sql: 'DROP TABLE scratch.x', title: 'Drop' }, execution),
    ).rejects.toThrow('read queries only')
    await expect(
      tools(ToolName.RunQuery).execute?.(
        { sql: 'SELECT 1', title: 'Bad chart', chart: { kind: ChartKind.Bar, x: 'missing', y: 'value' } },
        execution,
      ),
    ).rejects.toThrow('not a result column')
    expect(db.command).not.toHaveBeenCalled()
  })
  it('requires approval for destructive SQL and executes the original INSERT text', async () => {
    const { db, tools } = setup()
    expect(tools(ToolName.ExecuteSql).needsApproval).toBe(true)
    const sql = 'INSERT INTO scratch.x VALUES (1), (2)'
    db.query.mockResolvedValueOnce(result([{ sql: 'INSERT INTO scratch.x' }]))
    expect(await tools(ToolName.ExecuteAdditiveSql).execute?.({ sql, purpose: 'Add rows' }, execution)).toMatchObject({
      ok: true,
      kind: SqlKind.Write,
    })
    expect(db.command).toHaveBeenCalledExactlyOnceWith(sql, {
      signal: undefined,
      settings: {
        input_format_values_interpret_expressions: '0',
        input_format_values_deduce_templates_of_expressions: '0',
      },
    })
  })
  it('never executes a refused statement or a read through execute_sql', async () => {
    const { db, tools } = setup()
    expect(
      await tools(ToolName.ExecuteSql).execute?.({ sql: 'SYSTEM FLUSH LOGS', purpose: 'Flush' }, execution),
    ).toMatchObject({ ok: false, kind: SqlKind.Refused, message: 'Administrative SQL statements are not allowed.' })
    expect(await tools(ToolName.ExecuteSql).execute?.({ sql: 'SELECT 1', purpose: 'Read' }, execution)).toMatchObject({
      ok: false,
      kind: SqlKind.Read,
    })
    expect(db.command).not.toHaveBeenCalled()
  })
  it('requires approval for changes to ai and reports the allowlist reason after a write', async () => {
    const { tools } = setup()
    expect(tools(ToolName.ExecuteSql).needsApproval).toBe(true)
    expect(tools(ToolName.ExecuteAdditiveSql).needsApproval).toBeUndefined()
    expect(
      await tools(ToolName.ExecuteAdditiveSql).execute?.(
        { sql: 'ALTER TABLE ai.messages ADD COLUMN zz UInt8', purpose: 'Add a column' },
        execution,
      ),
    ).toMatchObject({ ok: false })
    expect(
      await tools(ToolName.ExecuteAdditiveSql).execute?.(
        { sql: 'CREATE DATABASE scratch', purpose: 'Create a database' },
        execution,
      ),
    ).toMatchObject({
      ok: true,
      kind: SqlKind.Write,
      message: 'The SQL statement completed. Creating a database is allowed.',
    })
  })
  it.each(['ai.stream_runs', 'ai.stream_chunks', 'ai.threads', 'ai.messages', 'ai.calls'])(
    'refuses every statement on the thread table %s, which can hold private threads',
    async (table) => {
      const { db, tools } = setup()
      const result = await tools(ToolName.ExecuteAdditiveSql).execute?.(
        { sql: `INSERT INTO ${table} VALUES (1)`, purpose: 'Check access' },
        execution,
      )
      expect(result).toMatchObject({ ok: false, kind: SqlKind.Refused })
      expect(db.command).not.toHaveBeenCalled()
      expect(tools(ToolName.ExecuteSql).needsApproval).toBe(true)
    },
  )
  it('saves a new note on each call with thread and model details', async () => {
    const { db, tools } = setup()
    const input = { kind: NoteKind.Summary, title: 'Summary', body: 'Useful result', session_id: TestId.Session }
    const first = await tools(ToolName.SaveNote).execute?.(input, execution)
    const second = await tools(ToolName.SaveNote).execute?.(input, execution)
    expect(first).not.toEqual(second)
    expect(db.tables.get(AiTable.Notes)).toHaveLength(2)
    expect(db.tables.get(AiTable.Notes)?.[0]).toMatchObject({
      thread_id: TestId.Thread,
      model: Models[0].id,
      deleted: 0,
      part_uid: '',
    })
  })
  it.each(['s-title', 's-title/agent-1'])(
    'saves a title for session %s and accepts it in the contract',
    async (sessionId) => {
      const { db, tools } = setup()
      const title = 'Investigate cache reuse'
      await tools(ToolName.SaveNote).execute?.(
        { kind: NoteKind.Title, title, body: title, session_id: sessionId },
        execution,
      )
      expect(db.tables.get(AiTable.Notes)?.[0]).toMatchObject({
        kind: 'title',
        title,
        body: title,
        session_id: sessionId,
      })
      expect(
        noteSchema.parse({
          noteId: 'n-title',
          kind: 'title',
          title,
          body: title,
          sessionId,
          partUid: '',
          threadId: TestId.Thread,
          model: Models[0].id,
          createdAt: '2026-11-16',
        }).kind,
      ).toBe(NoteKind.Title)
    },
  )
  it.each([
    { title: 'x'.repeat(81), body: 'x'.repeat(81), session_id: TestId.Session },
    { title: 'A title', body: 'A title' },
    { title: 'A title', body: 'A title', session_id: '' },
    { title: 'A title', body: 'Different text', session_id: TestId.Session },
    { title: '', body: '', session_id: TestId.Session },
  ])('rejects an invalid title note before writing: %j', async (input) => {
    const { db, tools } = setup()
    await expect(tools(ToolName.SaveNote).execute?.({ kind: NoteKind.Title, ...input }, execution)).rejects.toThrow()
    expect(db.tables.get(AiTable.Notes) ?? []).toHaveLength(0)
  })
  it('accepts the 80-character title limit and keeps longer summaries valid', async () => {
    const { db, tools } = setup()
    const title = 'x'.repeat(80)
    await tools(ToolName.SaveNote).execute?.(
      { kind: NoteKind.Title, title, body: title, session_id: TestId.Session },
      execution,
    )
    await tools(ToolName.SaveNote).execute?.(
      { kind: NoteKind.Summary, title: 'x'.repeat(200), body: 'Summary' },
      execution,
    )
    expect(db.tables.get(AiTable.Notes)).toHaveLength(2)
  })
  it('normalizes and deduplicates tags, then lists their counts', async () => {
    const { db, tools } = setup()
    await tools(ToolName.TagItems).execute?.(
      { tags: ['Code Review', 'code-review'], session_ids: [TestId.Session, TestId.Session] },
      execution,
    )
    expect(db.tables.get(AiTable.TagLinks)).toHaveLength(1)
    expect(await tools(ToolName.ListTags).execute?.({}, execution)).toEqual([
      { tag: 'code-review', sessions: 1, parts: 0 },
    ])
    await tools(ToolName.TagItems).execute?.(
      { tags: ['Code Review'], session_ids: [TestId.Session], part_uids: ['part-1', 'part-2'] },
      execution,
    )
    expect(await tools(ToolName.ListTags).execute?.({}, execution)).toEqual([
      { tag: 'code-review', sessions: 1, parts: 2 },
    ])
    await expect(
      tools(ToolName.TagItems).execute?.({ tags: ['x'], session_ids: ['s1', 's2'], part_uids: ['p1'] }, execution),
    ).rejects.toThrow('one session id')
  })
})

describe('tool access settings', () => {
  const store = new FakeDatabase().store
  function configured(settings: unknown) {
    return createTools(store, {
      threadId: TestId.Thread,
      model: Models[0].id,
      owner: 'test-owner',
      settings: chatSettingsSchema.parse(settings),
    })
  }
  it('asks before a change of a shared dashboard of another account in every approval mode', () => {
    const asked = configured({})
      .tools.filter((tool) => tool.needsApproval)
      .map((tool) => tool.name)
    expect(asked).toContain(ToolName.ChangeSharedDashboard)
    expect(asked).not.toContain(ToolName.UpdateDashboard)
  })
  it('registers only the selected tools and gates every write in all-writes mode', () => {
    expect(configured({ toolAccess: 'none', codeMode: true }).tools).toEqual([])
    expect(configured({ toolAccess: 'read-only' }).tools.map((tool) => tool.name)).toEqual([
      ToolName.DescribeData,
      ToolName.RunQuery,
      ToolName.ListTags,
      ToolName.LinkTo,
      ToolName.ListDashboards,
      ToolName.ReadDashboard,
    ])
    expect(configured({ approvalMode: 'all-writes' }).tools.map((tool) => tool.name)).not.toContain(
      ToolName.ExecuteAdditiveSql,
    )
    expect(
      configured({ approvalMode: 'all-writes' })
        .tools.filter((tool) => tool.needsApproval)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(
      [
        ToolName.ExecuteSql,
        ToolName.TagItems,
        ToolName.SaveNote,
        ToolName.CreateDashboard,
        ToolName.UpdateDashboard,
        ToolName.DeleteDashboard,
        ToolName.RestoreDashboard,
        ToolName.ChangeSharedDashboard,
      ].sort(),
    )
  })
  it('runs an isolated program with a read tool and preserves write approvals', async () => {
    const { tools, systemPrompts } = configured({ codeMode: true })
    for (const name of [ToolName.RunQuery, ToolName.DescribeData, ToolName.ListTags, ToolName.LinkTo]) {
      expect(tools.map((tool) => tool.name)).not.toContain(name)
    }
    const code = tools.find((tool) => tool.name === 'execute_typescript')
    const program =
      'const table = await external_run_query({ sql: "SELECT 1", title: "One" }); return { value: table.rows[0].value, write: typeof external_execute_sql, tags: typeof external_tag_items, network: typeof fetch, host: typeof process }'
    expect(await code?.execute?.({ typescriptCode: program })).toMatchObject({
      success: true,
      result: { value: 1, write: 'undefined', tags: 'undefined', network: 'undefined', host: 'undefined' },
    })
    expect(systemPrompts.join(' ')).toContain('external_run_query')
    expect(tools.find((tool) => tool.name === ToolName.TagItems)?.needsApproval).toBe(false)
  })
})

describe('analytics sandbox limits', () => {
  it('limits the number of queries and the result size', async () => {
    const db = new FakeDatabase()
    const { tools } = createTools(db.store, {
      threadId: TestId.Thread,
      model: Models[0].id,
      settings: chatSettingsSchema.parse({ toolAccess: 'read-only', codeMode: true }),
    })
    const execute = tools.find((tool) => tool.name === 'execute_typescript')?.execute
    if (!execute) throw new Error('Expected a Code Mode tool.')
    const result = await execute({
      typescriptCode: 'for (let i = 0; i < 9; i++) await external_list_tags({}); return "done";',
    })
    expect(result).toMatchObject({ success: false, error: { message: expect.stringContaining('eight tool calls') } })
    expect(db.query).toHaveBeenCalledTimes(8)
    expect(await execute({ typescriptCode: 'return "a".repeat(40000)' })).toMatchObject({ success: false })
    const logs = Array(8).fill('note')
    expect(
      await execute({ typescriptCode: 'for (let i = 0; i < 20; i++) console.log("note"); return 2' }),
    ).toMatchObject({ success: true, result: 2, logs })
  })
})
