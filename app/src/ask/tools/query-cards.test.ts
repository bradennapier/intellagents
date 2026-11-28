import { type ToolCallMessagePartProps } from '@assistant-ui/react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readStoredMessage } from '../../../shared/history'
import { toDisplayMessage } from '../runtime'
import { FallbackToolCard } from './ConfirmCards'
import { CodeModeCard } from './CodeModeCard'
import { RunQueryCard } from './RunQueryCard'

const base = {
  type: 'tool-call',
  toolCallId: 'c1',
  toolName: 'run_query',
  argsText: '{}',
  status: { type: 'complete' },
  addResult() {},
  resume() {},
  async respondToApproval() {},
} as const

const sql = 'SELECT missing_column FROM idb.sessions'
const cause = 'Unknown column missing_column in idb.sessions.'
const query = {
  title: 'Sessions per day',
  sql: 'SELECT day, count FROM counts',
  columns: [
    { name: 'day', type: 'String' },
    { name: 'count', type: 'UInt64' },
  ],
  rows: [{ day: 'Wednesday', count: 3 }],
  rowCount: 1,
  elapsedMs: 2,
}

describe('Ask query cards', () => {
  it.each([
    [
      { type: 'tool-call', id: 'c1', name: 'run_query', arguments: JSON.stringify({ sql }), state: 'error' },
      {
        type: 'tool-result',
        toolCallId: 'c1',
        state: 'error',
        error: 'Tool execution failed',
        content: JSON.stringify({ error: { message: cause } }),
      },
    ],
    [{ type: 'tool-run_query', toolCallId: 'c1', state: 'output-error', input: { sql }, errorText: cause }],
  ])('renders the saved server error with the failed SQL', (...parts) => {
    const message = toDisplayMessage(readStoredMessage({ id: 'a1', role: 'assistant', parts }))
    const call = Array.isArray(message.content) ? message.content.find((part) => part.type === 'tool-call') : undefined
    expect(call?.isError).toBe(true)
    const html = renderToStaticMarkup(
      createElement(RunQueryCard, { ...base, args: { sql }, isError: call?.isError, result: call?.result }),
    )
    expect(html).toContain(cause)
    expect(html).toContain(sql)
    expect(html).toContain('data-tone="failed"')
  })

  it('shows the error from the part status when the call returned no result', () => {
    const status = {
      type: 'incomplete',
      reason: 'tool-calls',
      error: cause,
    } as const satisfies ToolCallMessagePartProps['status']
    const html = renderToStaticMarkup(createElement(RunQueryCard, { ...base, args: { sql }, status }))
    expect(html).toContain(cause)
  })

  it('shows a table from Code Mode with the script available separately', () => {
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, {
        ...base,
        args: { typescriptCode: 'return rows' },
        result: { success: true, result: query },
      }),
    )
    expect(html).toContain('return rows')
    expect(html).toContain('Wednesday')
    expect(html).toContain('<table')
    expect(html).toContain('Copy rows')
  })

  it('offers the chart, table and SQL for a query with a chart specification', () => {
    const result = { ...query, chart: { kind: 'bar', x: 'day', y: 'count' } }
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, { ...base, args: {}, result: { success: true, result } }),
    )
    expect(html).toContain(result.sql)
    for (const view of ['Chart', 'Table']) expect(html).toContain(`>${view}</`)
  })

  it('starts a query and its script in one closed card', () => {
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, { ...base, args: {}, result: { success: true, result: query } }),
    )
    expect(html.match(/<details\b/g)).toHaveLength(1)
    expect(html).not.toMatch(/<details[^>]*\bopen\b/)
  })

  it('keeps a recorded query, the failed SQL and the script return value in invocation order', () => {
    const trace = [
      {
        name: 'run_query',
        input: { sql: query.sql, title: query.title },
        status: 'success',
        elapsedMs: 4,
        output: query,
      },
      { name: 'run_query', input: { sql, title: 'Check repositories' }, status: 'error', elapsedMs: 2, error: cause },
    ]
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, {
        ...base,
        args: {},
        result: { success: true, result: 'Handled the query error', trace },
      }),
    )
    expect(html).toContain(query.sql)
    expect(html).toContain(sql)
    expect(html.indexOf(query.sql)).toBeLessThan(html.indexOf(sql))
    expect(html).toContain(cause)
    expect(html).toContain('Handled the query error')
    expect(html).toContain('4 ms')
  })

  it('shows a result once when the program returns its recorded query', () => {
    const trace = [
      {
        name: 'run_query',
        input: { sql: query.sql, title: query.title },
        status: 'success',
        elapsedMs: 2,
        output: query,
      },
    ]
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, { ...base, args: {}, result: { success: true, result: query, trace } }),
    )
    expect(html.split(query.sql)).toHaveLength(2)
  })

  it('offers all returned rows when the preview is shorter than the result', () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({ day: String(index), count: index }))
    const html = renderToStaticMarkup(
      createElement(RunQueryCard, { ...base, args: {}, result: { ...query, rowCount: 40, rows } }),
    )
    expect(html).toContain('Show all 25 rows')
    expect(html).toContain('25 rows of 40')
    expect(html).toContain('UInt64')
    expect(html).toContain('Copy rows')
    expect(html.match(/<tr>/g)).toHaveLength(7)
  })

  it('distinguishes streamed arguments from a running database call', () => {
    const props = { ...base, args: { sql }, status: { type: 'running' } } as const
    const before = renderToStaticMarkup(
      createElement(RunQueryCard, { ...props, artifact: { state: 'input-streaming' } }),
    )
    const after = renderToStaticMarkup(createElement(RunQueryCard, { ...props, artifact: { state: 'input-complete' } }))
    expect(before).toContain('Preparing the SQL.')
    expect(after).toContain('Waiting for the database.')
  })

  it('shows the service, operation, decision and exact input for a rejected connector call', () => {
    const html = renderToStaticMarkup(
      createElement(FallbackToolCard, {
        ...base,
        args: { title: 'Example issue' },
        argsText: '{"title":"Example issue"}',
        isError: true,
        toolName: 'connector_linear_create_issue',
        approval: { id: 'a', approved: false },
        result: 'Denied',
      }),
    )
    for (const text of ['Linear', 'create_issue', 'Rejected', 'Example issue']) expect(html).toContain(text)
    expect(html).not.toContain('data-tone="failed"')
  })

  it('keeps an ordinary program result as text', () => {
    const html = renderToStaticMarkup(
      createElement(CodeModeCard, { ...base, args: {}, result: { success: true, result: 'A plain answer' } }),
    )
    expect(html).toContain('A plain answer')
    expect(html).not.toContain('Show the result as')
  })
})
