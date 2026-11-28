/** Exercises the chat route through the real TanStack adapter and a local model response. @packageDocumentation */
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { uiMessagesToWire, type UIMessage } from '@tanstack/ai'
import { requireChatModel } from './models'
import { handleChat } from './chat'
import { dashboardHref, dashboardListSchema, dashboardSchema, DASHBOARDS_PATH } from '../shared/dashboard'
import { handleRest } from './rest'
import { AiTable, MessageRole } from './constants'
import { CONTEXT_BLOCK_NAME } from './prompt'
import { Models, FakeDatabase, invokeHandler, TestId, TestTime, userMessage } from './test-support'
import { parseStream } from './evals/checks'
import { pendingThreadInterrupts } from '../shared/history'

const modelId = Models[1].id
const reply = 'Hello from the test model.'
type Fixture = { name: string; input: unknown; id: string } | string
function model(...turns: Fixture[]) {
  const requests: string[] = []
  const adapter = createOpenaiChatCompletions(modelId, 'test-key', {
    baseURL: 'http://proxy.invalid/v1',
    fetch: async (url, options) => {
      expect(String(url)).toBe('http://proxy.invalid/v1/chat/completions')
      requests.push(String(options?.body))
      const turn = turns.shift()
      if (!turn) throw new Error('No model fixture remains.')
      const finish = typeof turn === 'string' ? 'stop' : 'tool_calls'
      const delta =
        typeof turn === 'string'
          ? { content: turn }
          : {
              tool_calls: [
                {
                  index: 0,
                  type: 'function',
                  id: turn.id,
                  function: { name: turn.name, arguments: JSON.stringify(turn.input) },
                },
              ],
            }
      const events = [
        { delta, finish_reason: null },
        { delta: {}, finish_reason: finish },
      ].map(
        (choice) =>
          'data: ' + JSON.stringify({ id: randomUUID(), model: modelId, choices: [{ index: 0, ...choice }] }) + '\n\n',
      )
      return new Response(events.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    },
  })
  return { adapter, requests }
}

const wire = (messages: UIMessage[]) => uiMessagesToWire(messages)
async function ask(
  db: FakeDatabase,
  provider: ReturnType<typeof model>,
  messages: unknown[] = wire([userMessage]),
  fields = {},
  runFields = {},
  owner?: string,
) {
  return invokeHandler((req, res) => {
    if (owner) Object.assign(req, { explorerAccountId: owner })
    return handleChat(
      req,
      res,
      {
        threadId: TestId.Thread,
        runId: randomUUID(),
        messages,
        tools: [],
        context: [],
        state: {},
        forwardedProps: { model: modelId, ...fields },
        ...runFields,
      },
      db.store,
      async (id) => ({ info: requireChatModel(Models, id), adapter: provider.adapter }),
      console,
    )
  })
}
const drop = {
  id: 'drop-1',
  name: 'execute_sql',
  input: { sql: 'DROP TABLE scratch.to_remove', purpose: 'Remove the test table' },
}

describe('Ask through the TanStack chat completions adapter', () => {
  it('streams the text, saves both rows, and updates the thread', async () => {
    const db = new FakeDatabase()
    const provider = model(reply)
    const response = await ask(db, provider)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.text).toContain('TEXT_MESSAGE_CONTENT')
    expect(response.text).toContain(reply)
    const rows = db.tables.get(AiTable.Messages) ?? []
    expect(rows.map((row) => row.seq)).toEqual([0, 1])
    expect(rows.map((row) => row.role)).toEqual([MessageRole.User, MessageRole.Assistant])
    expect(rows[0]?.message_id).toBe(userMessage.id)
    expect(new Set(rows.map((row) => row.message_id)).size).toBe(2)
    expect(rows.every((row) => row.deleted === 0)).toBe(true)
    expect(db.tables.get(AiTable.Threads)?.[0]?.updated_at).not.toBe(TestTime)
    expect(provider.requests).toHaveLength(1)
  })

  it.each([true, false])('binds approval %s to the saved call, including a resume after reload', async (approved) => {
    const db = new FakeDatabase()
    const askApproval = await ask(db, model(drop))
    expect(askApproval.text).toContain('"type":"interrupt"')
    expect(db.command).not.toHaveBeenCalled()
    const stored = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    const pending = pendingThreadInterrupts(stored)
    if (!pending?.pending[0]) throw new Error('Expected a saved approval.')
    const resume = {
      parentRunId: pending.runId,
      resume: [{ interruptId: pending.pending[0].id, status: 'resolved', payload: { approved } }],
    }
    await expect(ask(db, model(reply), [], {}, { ...resume, parentRunId: 'old-run' })).rejects.toThrow(
      'no longer pending',
    )
    const edited = {
      ...resume,
      resume: [{ ...resume.resume[0], payload: { approved, editedArgs: { sql: 'Changed' } } }],
    }
    await expect(ask(db, model(reply), [], {}, edited)).rejects.toThrow('original tool input')
    const provider = model(reply)
    const resumed = await ask(db, provider, [], {}, resume)
    expect(resumed.text).toContain('TOOL_CALL_RESULT')
    expect(db.command).toHaveBeenCalledTimes(approved ? 1 : 0)
    if (approved) expect(db.command.mock.calls[0]?.[0]).toBe(drop.input.sql)
    const complete = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    expect(pendingThreadInterrupts(complete)).toBeUndefined()
    const parts = complete.flatMap((message) => message.parts)
    expect(parts.filter((part) => part.type === 'tool-call' && part.id === drop.id)).toHaveLength(1)
    expect(parts.filter((part) => part.type === 'tool-result' && part.toolCallId === drop.id)).toHaveLength(1)
    await expect(ask(db, model(reply), [], {}, resume)).rejects.toThrow('no longer pending')
  })

  it('opens the dashboard saved by approved Ask calls for the same account only', async () => {
    const db = new FakeDatabase()
    const owner = 'dashboard-owner'
    const settings = { settings: { approvalMode: 'all-writes' } }
    const toolCall = {
      id: 'dashboard-1',
      name: 'create_dashboard',
      input: {
        title: 'Usage report',
        scope: 'private',
        widgets: [
          { kind: 'bar', title: 'Usage chart', sql: 'SELECT 1 AS value', x: 'value', y: 'value' },
          { kind: 'table', title: 'Usage data', sql: 'SELECT 2 AS value' },
          { kind: 'number', title: 'Cached input', sql: 'SELECT 3 AS value', column: 'value', unit: '%' },
        ],
      },
    }
    const pendingResponse = await ask(db, model(toolCall), wire([userMessage]), settings, {}, owner)
    expect(pendingResponse.text).toContain('"type":"interrupt"')
    const messages = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    const pending = pendingThreadInterrupts(messages)
    if (!pending?.pending[0]) throw new Error('Expected an approval for the dashboard.')
    const resume = {
      parentRunId: pending.runId,
      resume: [{ interruptId: pending.pending[0].id, status: 'resolved', payload: { approved: true } }],
    }
    await expect(ask(db, model(reply), [], settings, resume, 'another-owner')).rejects.toThrow(
      'account that started this dashboard',
    )
    await expect(ask(db, model(reply), [], settings, resume)).rejects.toThrow('account that started this dashboard')

    function rest(pathname: string, account: string | undefined, expected?: string) {
      return invokeHandler((req, res) => {
        if (account) Object.assign(req, { explorerAccountId: account })
        if (expected) req.headers['x-expected-account'] = expected
        return handleRest(req, res, { pathname, method: 'GET', body: undefined }, db.store, async () => [...Models])
      }, pathname)
    }
    expect(dashboardListSchema.parse(JSON.parse((await rest(DASHBOARDS_PATH, owner)).text)).dashboards).toEqual([])
    const completed = await ask(db, model(reply), [], settings, resume, owner)
    expect(completed.text).toContain('TOOL_CALL_RESULT')
    const saved = dashboardListSchema.parse(JSON.parse((await rest(DASHBOARDS_PATH, owner, owner)).text)).dashboards
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ title: 'Usage report', scope: 'private', widgetCount: 3, mine: true })
    const finishedMessages = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    expect(JSON.stringify(finishedMessages)).toContain(dashboardHref(saved[0]?.dashboardId ?? ''))
    expect(finishedMessages.flatMap((message) => message.parts)).toContainEqual(
      expect.objectContaining({ type: 'tool-result', toolCallId: toolCall.id }),
    )
    expect(
      dashboardListSchema.parse(JSON.parse((await rest(DASHBOARDS_PATH, 'another-owner')).text)).dashboards,
    ).toEqual([])
    await expect(rest(DASHBOARDS_PATH, 'another-owner', owner)).rejects.toMatchObject({ status: 409 })
    await expect(rest(DASHBOARDS_PATH, undefined)).rejects.toMatchObject({ status: 401 })
    await expect(rest(`${DASHBOARDS_PATH}/${saved[0]?.dashboardId}`, 'another-owner')).rejects.toMatchObject({
      status: 404,
    })
    const dashboard = dashboardSchema.parse(
      JSON.parse((await rest(`${DASHBOARDS_PATH}/${saved[0]?.dashboardId}`, owner)).text),
    )
    expect(dashboard).toMatchObject({ version: 1, action: 'create', author: owner, mine: true, canEdit: true })
    expect(dashboard.spec.groups[0]?.widgets.map((widget) => widget.title)).toEqual([
      'Usage chart',
      'Usage data',
      'Cached input',
    ])
  })

  it('sends tool errors to the model, UI, and stored messages', async () => {
    const db = new FakeDatabase()
    const error = 'No such column: missing_column. Check the table columns.'
    const query = db.query.getMockImplementation()
    if (!query) throw new Error('Expected the test query handler.')
    db.query.mockImplementation(async (sql, options) => {
      if (sql === 'SELECT missing_column') throw new Error(error)
      return query(sql, options)
    })
    const provider = model(
      { name: 'run_query', id: 'failed-1', input: { sql: 'SELECT missing_column', title: 'Check column' } },
      reply,
    )
    const response = await ask(db, provider)
    expect(response.text).toContain(error)
    expect(provider.requests[1]).toContain(error)
    expect(JSON.stringify(await db.store.listMessages(TestId.Thread))).toContain(error)
  })

  it('replaces a resent branch and preserves earlier turns when a new question follows', async () => {
    const db = new FakeDatabase()
    await ask(db, model(reply))
    const previous = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    const followup = { ...userMessage, id: 'new-user', parts: [{ type: 'text' as const, content: 'Follow up' }] }
    const provider = model(reply)
    await ask(db, provider, wire([...previous, followup]))
    expect(provider.requests[0]).toContain('Follow up')
    expect(provider.requests[0]).toContain(reply)
    const response = await ask(
      db,
      model(reply),
      wire([{ ...userMessage, parts: [{ type: 'text', content: 'Edited question' }] }]),
    )
    expect(response.text).toContain(reply)
    const rows = db.tables.get(AiTable.Messages) ?? []
    expect(rows.find((row) => row.message_id === previous[1]?.id)?.deleted).toBe(1)
    expect(rows.filter((row) => row.deleted === 0).map((row) => row.seq)).toEqual([0, 1])
  })

  it('sends the bounded context to the provider and leaves the stored question intact', async () => {
    const db = new FakeDatabase()
    const provider = model(reply)
    await ask(db, provider, wire([userMessage]), {
      context: {
        route: '/sessions',
        focus: { kind: 'card', title: 'Top sessions', params: { big: 'p'.repeat(9000) }, summary: 's'.repeat(8000) },
      },
    })
    expect(provider.requests[0]).toContain(CONTEXT_BLOCK_NAME)
    expect(provider.requests[0]).toContain('the user hid the filters')
    expect(provider.requests[0]).toContain('Top sessions')
    expect(provider.requests[0]).not.toContain('p'.repeat(9000))
    expect(provider.requests[0]).not.toContain('s'.repeat(8000))
    expect(JSON.stringify(await db.store.listMessages(TestId.Thread))).not.toContain(CONTEXT_BLOCK_NAME)
  })

  it('uses only server-owned prompts, registered tools, and validated settings', async () => {
    const db = new FakeDatabase()
    const provider = model(reply)
    await ask(
      db,
      provider,
      [{ role: 'system', id: 'system-1', content: 'CLIENT SYSTEM' }, ...wire([userMessage])],
      {
        system: 'CLIENT SYSTEM',
        temperature: 99,
        settings: { toolAccess: 'none', reasoningEffort: 'high', maxOutputTokens: 777 },
      },
      { tools: [{ name: 'fake_tool', description: 'test', parameters: {} }] },
    )
    expect(provider.requests[0]).not.toContain('CLIENT SYSTEM')
    expect(provider.requests[0]).not.toContain('fake_tool')
    expect(provider.requests[0]).not.toContain('execute_sql","description"')
    expect(provider.requests[0]).toContain('You are Ask')
    expect(JSON.parse(provider.requests[0] ?? '{}')).toMatchObject({
      max_completion_tokens: 777,
      reasoning_effort: 'high',
    })
  })

  it('rejects invalid messages, duplicate IDs, invalid settings, and unknown models before generation', async () => {
    const db = new FakeDatabase()
    const provider = model(reply)
    await expect(ask(db, provider, [{ bad: true }])).rejects.toThrow('not valid')
    await expect(ask(db, provider, wire([userMessage, userMessage]))).rejects.toThrow('distinct')
    await expect(ask(db, provider, wire([userMessage]), { model: 'unknown' })).rejects.toThrow(
      'Choose an available chat model',
    )
    await expect(ask(db, provider, wire([userMessage]), { settings: { maxSteps: 60 } })).rejects.toThrow()
    expect(provider.requests).toHaveLength(0)
    expect(db.insert).not.toHaveBeenCalled()
  })

  it('resumes an approval from a thread saved before the migration', async () => {
    const db = new FakeDatabase()
    const assistant = {
      id: TestId.AssistantMessage,
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_sql',
          state: 'approval-requested',
          toolCallId: drop.id,
          input: drop.input,
          approval: { id: 'old-id' },
        },
      ],
    }
    db.tables.set(
      AiTable.Messages,
      [userMessage, assistant].map((message, seq) => ({
        thread_id: TestId.Thread,
        message_id: message.id,
        seq,
        role: message.role,
        content: JSON.stringify(message),
        created_at: TestTime,
        updated_at: TestTime,
        deleted: 0,
      })),
    )
    const messages = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    const pending = pendingThreadInterrupts(messages)
    if (!pending?.pending[0]) throw new Error('Expected an approval from the saved thread.')
    const resume = {
      parentRunId: pending.runId,
      resume: [{ interruptId: pending.pending[0].id, status: 'resolved', payload: { approved: true } }],
    }
    const result = await ask(db, model(reply), [], {}, resume)
    expect(result.text).toContain(reply)
    await expect(ask(db, model(reply), [], {}, resume)).rejects.toThrow('no longer pending')
    expect(db.command.mock.calls.map((args) => args[0])).toEqual([drop.input.sql])
  })

  it('keeps 90 table rows for display and sends 50 rows to the model on this turn and the next', async () => {
    const db = new FakeDatabase()
    db.queryResult.rows = Array.from({ length: 90 }, (_, i) => ({ value: `row number ${i + 1}.` }))
    db.queryResult.rowCount = 90
    const provider = model(
      { name: 'run_query', id: 'query-1', input: { sql: 'SELECT value FROM scratch.items', title: 'Items' } },
      reply,
    )
    const response = await ask(db, provider)
    const stream = await parseStream(
      (async function* () {
        yield response.text
      })(),
    )
    expect(stream).toMatchObject({
      text: reply,
      finished: true,
      errors: [],
      calls: [
        {
          id: 'query-1',
          name: 'run_query',
          input: { sql: 'SELECT value FROM scratch.items' },
          output: { rows: db.queryResult.rows },
          outputAvailable: true,
        },
      ],
    })
    const stored = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    expect(JSON.stringify(stored)).toContain('row number 90.')
    const followup = model(reply)
    await ask(db, followup, wire([...stored, { ...userMessage, id: 'followup' }]))
    for (const body of [provider.requests[1], followup.requests[0]]) {
      expect(body).toContain('row number 50.')
      expect(body).not.toContain('row number 51.')
    }
  })

  it('includes the live columns on the first call, reuses them, and keeps them out of stored messages', async () => {
    const db = new FakeDatabase()
    const columns = ['session_id', 'repo', 'git_branch', 'model', 'first_ts', 'last_ts', 'meta_title']
    db.catalogTables = [{ database: 'idb', table: 'sessions', total: columns.length, columns }]
    const provider = model(
      {
        name: 'run_query',
        input: { sql: 'SELECT repo FROM idb.sessions LIMIT 1', title: 'Repository' },
        id: 'read-repo',
      },
      reply,
    )
    await ask(db, provider)
    const catalogLine = JSON.stringify(['idb', 'sessions', columns])
    expect(provider.requests).toHaveLength(2)
    for (const body of provider.requests) expect(body).toContain(JSON.stringify(catalogLine).slice(1, -1))
    expect(db.query.mock.calls.filter(([sql]) => sql.includes('groupArraySorted('))).toHaveLength(1)
    const stored = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    expect(JSON.stringify(stored)).not.toContain('Live ClickHouse schema.')
    db.catalogTables[0]?.columns.push('new_name')
    const next = model(reply)
    await ask(db, next, wire([...stored, { ...userMessage, id: 'next' }]))
    expect(next.requests[0]).toContain('new_name')
    expect(db.query.mock.calls.filter(([sql]) => sql.includes('groupArraySorted('))).toHaveLength(2)
  })

  it('refreshes the live catalog before the next model call after a database change', async () => {
    const db = new FakeDatabase()
    db.command.mockImplementationOnce(async () => {
      db.catalogTables.push({ database: 'scratch', table: 'fresh_table', total: 1, columns: ['fresh_column'] })
    })
    const provider = model(
      {
        name: 'execute_additive_sql',
        input: {
          sql: 'CREATE TABLE scratch.fresh_table (fresh_column UInt8) ENGINE=Memory',
          purpose: 'Create a table',
        },
        id: 'create',
      },
      reply,
    )
    await ask(db, provider)
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[0]).not.toContain('fresh_column')
    expect(provider.requests[1]).toContain(
      JSON.stringify(JSON.stringify(['scratch', 'fresh_table', ['fresh_column']])).slice(1, -1),
    )
    expect(db.query.mock.calls.filter(([sql]) => sql.includes('groupArraySorted('))).toHaveLength(2)
  })

  it('marks incomplete schema data and skips discovery when tools are disabled', async () => {
    const db = new FakeDatabase()
    db.catalogTables = [{ database: 'scratch', table: 'oversized', total: 600, columns: ['value'] }]
    const partial = model(reply)
    await ask(db, partial)
    expect(partial.requests[0]).toContain('Partial catalog.')
    const noTools = new FakeDatabase()
    const disabled = model(reply)
    await ask(noTools, disabled, undefined, { settings: { toolAccess: 'none' } })
    expect(disabled.requests[0]).not.toContain('Live ClickHouse schema.')
    expect(noTools.query.mock.calls.some(([sql]) => sql.includes('FROM system.columns'))).toBe(false)
  })

  it('sends only the Code Mode read tool, displays its chart data, and limits the rows sent to the model', async () => {
    const db = new FakeDatabase()
    db.queryResult.rows = Array.from({ length: 90 }, (_, i) => ({ value: `value-${i + 1}.` }))
    db.queryResult.rowCount = 90
    const program =
      'return await external_run_query({sql:"SELECT value FROM scratch.items",title:"Items",chart:{kind:"bar",x:"value",y:"value"}})'
    const provider = model({ name: 'execute_typescript', input: { typescriptCode: program }, id: 'code' }, reply)
    await ask(db, provider, undefined, { settings: { codeMode: true, toolAccess: 'read-only' } })
    expect(provider.requests).toHaveLength(2)
    expect(
      JSON.parse(provider.requests[0] ?? '{}').tools.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(['execute_typescript', 'list_dashboards', 'read_dashboard'])
    expect(provider.requests[1]).toContain('value-50.')
    expect(provider.requests[1]).not.toContain('value-51.')
    const stored = await db.store.listMessages(TestId.Thread)
    expect(JSON.stringify(stored)).toContain('value-90.')
    expect(JSON.stringify(stored)).toContain('"kind":"bar"')
  })

  it('keeps nested reads in the saved tool card and out of current and later provider requests', async () => {
    const db = new FakeDatabase()
    db.queryResult.rows = [{ value: 'value-only-in-nested-trace' }]
    const program =
      'const t = await external_run_query({sql:"SELECT value FROM scratch.items", title:"Items"}); return t.rows.length'
    const first = model({ name: 'execute_typescript', input: { typescriptCode: program }, id: 'code-trace' }, reply)
    const response = await ask(db, first, undefined, { settings: { codeMode: true, toolAccess: 'read-only' } })
    expect(response.text).toContain('value-only-in-nested-trace')
    expect(first.requests[1]).not.toContain('value-only-in-nested-trace')
    const stored = (await db.store.listMessages(TestId.Thread)).map((row) => row.message)
    const read = stored
      .flatMap((message) => message.parts)
      .find((part) => part.type === 'tool-result' && part.toolCallId === 'code-trace')
    if (read?.type !== 'tool-result') throw new Error('Expected a saved script result.')
    const result = typeof read.content === 'string' ? JSON.parse(read.content) : read.content
    expect(result).toMatchObject({
      result: 1,
      trace: [{ name: 'run_query', status: 'success', output: { rows: db.queryResult.rows } }],
    })
    const next = model(reply)
    await ask(db, next, wire([...stored, { ...userMessage, id: 'next-trace' }]))
    expect(next.requests[0]).not.toContain('value-only-in-nested-trace')
  })

  it('ends the stream with an error when the final database write fails', async () => {
    const db = new FakeDatabase()
    const persist = db.store.persistMessages.bind(db.store)
    vi.spyOn(db.store, 'persistMessages')
      .mockImplementationOnce(persist)
      .mockRejectedValueOnce(new Error('private storage details'))
    const response = await ask(db, model(reply))
    expect(response.text).toContain('RUN_ERROR')
    expect(response.text).toContain('could not be saved')
    expect(response.text).not.toContain('private storage details')
  })
})
