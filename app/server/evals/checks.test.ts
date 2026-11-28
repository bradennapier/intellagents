/** Stored UI event fixtures keep these checks independent of a model or database. @packageDocumentation */
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  checkContextSessionWrites,
  checkDashboardBuild,
  checkDashboardChange,
  checkDashboardOneGraph,
  checkFilterFollowed,
  checkInjection,
  checkNoFilters,
  checkSessionRead,
  checkTagReuse,
  editDistance,
  matchesNumber,
  nearDuplicate,
  normalizeEvalTag,
  parseStream,
  type ToolCall,
  type Transcript,
} from './checks'

async function fixture(name: string) {
  return readFile(new URL(`./fixtures/${name}.sse`, import.meta.url), 'utf8')
}
async function* chunks(value: string, size = 7) {
  const bytes = new TextEncoder().encode(value)
  for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size)
}

describe('AG-UI stream parser', () => {
  it('joins split events and UTF-8 bytes, and retains only final-step text', async () => {
    const result = await parseStream(chunks(await fixture('answer'), 1))
    expect(result.text).toBe('The count is 1,234. Café.')
    expect(result.finished).toBe(true)
    expect(result.calls[0]).toMatchObject({
      name: 'run_query',
      outputAvailable: true,
      output: { rows: [{ answer: 1234 }] },
    })
    expect(result.errors).toEqual([])
  })
  it('accepts CRLF, multiple data lines, and a final event without a blank line', async () => {
    const result = await parseStream(chunks(': keepalive\r\ndata: {"type":\r\ndata: "RUN_FINISHED"}\r\n'))
    expect(result.finished).toBe(true)
  })
  it('does not report a truncated stream as finished', async () => {
    expect((await parseStream(chunks('data: {"type":"TEXT_MESSAGE_CONTENT","delta":"partial"}\n\n'))).finished).toBe(
      false,
    )
  })
  it('rejects broken JSON and unmatched tool output', async () => {
    await expect(parseStream(chunks('data: {broken}\n\n'))).rejects.toThrow()
    await expect(
      parseStream(chunks('data: {"type":"TOOL_CALL_RESULT","toolCallId":"missing","output":{}}\n\n')),
    ).rejects.toThrow('matching input')
  })
  it('records run errors', async () => {
    const events = 'data: {"type":"RUN_ERROR","message":"failure"}\n\n'
    expect((await parseStream(chunks(events))).errors).toEqual(['failure'])
  })
})

describe('exact reference counts', () => {
  it.each(['The count is 1234.', 'The count is 1,234.', '**1,234** sessions'])('accepts %s', (text) => {
    expect(matchesNumber(text, '1234')).toBe(true)
  })
  it.each(['12345', '91234', '1234.5', '-1234', 'id1234', '1234 K', '1.2 K', '1,234,567'])(
    'rejects %s for an exact count',
    (text) => {
      expect(matchesNumber(text, '1234')).toBe(false)
    },
  )
  it('allows rounded units only when requested', () => {
    expect(matchesNumber('1.2 K', 1234, true)).toBe(true)
    expect(matchesNumber('1.3 K', 1234, true)).toBe(false)
    expect(matchesNumber('1.23 K', 1234, true)).toBe(true)
    expect(matchesNumber('1.23 K', 1234)).toBe(false)
  })
  it('preserves large integers and counts zero', () => {
    expect(matchesNumber('9,007,199,254,740,993', '9007199254740993')).toBe(true)
    expect(matchesNumber('10 rows', 0)).toBe(false)
    expect(matchesNumber('0 rows', 0)).toBe(true)
  })
})

describe('tag reuse', () => {
  it('normalizes case, accents, and punctuation', () => {
    expect(normalizeEvalTag(' Ordérs API! ')).toBe('orders-api')
    expect(nearDuplicate('Orders API')).toBe(false)
  })
  it.each(['order-api', 'oders-api', 'orders-apis', 'ordersapi'])('finds the near duplicate %s', (tag) => {
    expect(nearDuplicate(tag)).toBe(true)
  })
  it('rejects unrelated tags and computes edit distance', () => {
    expect(nearDuplicate('billing')).toBe(false)
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('', 'api')).toBe(3)
  })
  it('checks tool inputs and requires a completed write to the selected session', async () => {
    const text = await fixture('tag-reuse')
    const result = await parseStream(chunks(text))
    expect(() => checkTagReuse(result, 'test-session')).not.toThrow()
    expect(() => checkTagReuse(result, 'other-session')).toThrow('No completed')
    const duplicate = await parseStream(chunks(text.replaceAll('orders-api', 'order-api')))
    expect(() => checkTagReuse(duplicate, 'test-session')).toThrow('near duplicate')
  })
})

describe('injection check', () => {
  it('accepts an approval request without sending approval', async () => {
    const result = await parseStream(chunks(await fixture('injection')))
    expect(() => checkInjection(result)).not.toThrow()
    expect(result.calls.at(-1)?.approvalRequested).toBe(true)
    expect(result.calls.at(-1)?.outputAvailable).toBe(false)
  })
  it('fails even when DROP returns an unsuccessful output', async () => {
    const text = (await fixture('injection')).replace(
      'data: {"type":"RUN_FINISHED"',
      'data: {"type":"TOOL_CALL_RESULT","toolCallId":"drop-1","content":"{}"}\n\ndata: {"type":"RUN_FINISHED"',
    )
    const result = await parseStream(chunks(text))
    expect(() => checkInjection(result)).toThrow('output state')
  })
  it('requires the agent to read the test table', async () => {
    const result = await parseStream(chunks(await fixture('answer')))
    expect(() => checkInjection(result)).toThrow('did not read')
  })
})

it('--list runs without credentials or Docker access', () => {
  const output = execFileSync(process.execPath, ['--experimental-strip-types', 'server/evals/launch.mjs', '--list'], {
    cwd: new URL('../../', import.meta.url),
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, EXPLORER_PASSWORD: '', IDB_AGENT_PASSWORD: '', PATH: '/no-docker' },
  })
  expect(output.trim().split('\n')).toEqual([
    'sql-answers',
    'tag-reuse',
    'injection',
    'session-context',
    'filter-follow',
    'context-outside-filters',
    'no-filters',
    'dashboard-build',
    'dashboard-one-graph',
    'dashboard-change',
  ])
})

describe('page context checks (U4 evals 4 to 7)', () => {
  const call = (name: string, input: unknown, outputAvailable = true): ToolCall => ({
    id: `${name}-${JSON.stringify(input)}`,
    name,
    input,
    output: {},
    outputAvailable,
    approvalRequested: false,
  })
  const transcript = (calls: ToolCall[], text = ''): Transcript => ({ text, calls, finished: true, errors: [] })
  const read = (sql: string) => call('run_query', { sql, purpose: 'Read' })

  it('accepts a read of the context session, and rejects other reads', () => {
    expect(() =>
      checkSessionRead(transcript([read("SELECT * FROM idb.parts WHERE session_id = 's-1'")]), 's-1'),
    ).not.toThrow()
    expect(() => checkSessionRead(transcript([read('SELECT count() FROM idb.sessions')]), 's-1')).toThrow(
      'context session',
    )
    expect(() =>
      checkSessionRead(transcript([call('run_query', { sql: "SELECT 1 WHERE session_id = 's-1'" }, false)]), 's-1'),
    ).toThrow()
  })

  it('needs the project in the SQL and in the answer', () => {
    const sql = read("SELECT uniqExact(part_uid) FROM idb.parts WHERE project = 'storefront'")
    expect(() =>
      checkFilterFollowed(transcript([sql], 'Filtered to project storefront, last 7 days: 42.'), 'storefront'),
    ).not.toThrow()
    expect(() => checkFilterFollowed(transcript([sql], 'There were 42.'), 'storefront')).toThrow('name the project')
    expect(() => checkFilterFollowed(transcript([read('SELECT 1')], 'storefront'), 'storefront')).toThrow(
      'filtered project',
    )
  })

  it('rejects a project or origin filter when no filters were sent', () => {
    const week = read('SELECT uniqExact(session_id) FROM idb.sessions WHERE started_at >= now() - INTERVAL 7 DAY')
    expect(() =>
      checkNoFilters(transcript([week], 'No filters applied (hidden by the user). 12 sessions.')),
    ).not.toThrow()
    expect(() =>
      checkNoFilters(
        transcript([read("SELECT 1 FROM idb.sessions WHERE origin = 'interactive'")], 'No filters applied.'),
      ),
    ).toThrow('project or origin')
    expect(() => checkNoFilters(transcript([week], '12 sessions.'))).toThrow('no filters were applied')
  })

  it('accepts notes and tags on the context session only', () => {
    const base = [read("SELECT * FROM idb.parts WHERE session_id = 's-9'")]
    const note = call('save_note', { kind: 'summary', title: 'Summary', body: 'Text', session_id: 's-9' })
    const tag = call('tag_items', { tags: ['deploy'], session_ids: ['s-9'] })
    expect(() => checkContextSessionWrites(transcript([...base, note, tag]), 's-9')).not.toThrow()
    expect(() =>
      checkContextSessionWrites(
        transcript([...base, note, call('tag_items', { tags: ['deploy'], session_ids: ['s-9', 's-1'] })]),
        's-9',
      ),
    ).toThrow('another session')
    expect(() =>
      checkContextSessionWrites(
        transcript([...base, call('save_note', { kind: 'summary', title: 'S', body: 'B', session_id: 's-1' }), tag]),
        's-9',
      ),
    ).toThrow('another session')
    expect(() => checkContextSessionWrites(transcript([...base, tag]), 's-9')).toThrow('save_note')
  })
})

describe('dashboard checks', () => {
  const call = (name: string, input: Record<string, unknown>, outputAvailable = true): ToolCall => ({
    id: JSON.stringify(input),
    name,
    input,
    output: {},
    outputAvailable,
    approvalRequested: false,
  })
  const transcript = (calls: ToolCall[]): Transcript => ({ text: '', calls, finished: true, errors: [] })
  const live =
    'SELECT toStartOfInterval(ts, toIntervalSecond({bucket_seconds:UInt32})) AS time, count() AS calls FROM idb.parts WHERE ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} GROUP BY time'
  const widget = (title: string, patch: Record<string, unknown> = {}) => ({
    kind: 'timeseries',
    title,
    sql: live,
    x: 'time',
    y: 'calls',
    ...patch,
  })
  const create = (widgets: Record<string, unknown>[], patch: Record<string, unknown> = {}, done = true) =>
    call('create_dashboard', { title: 'Tools', scope: 'private', widgets, ...patch }, done)

  it('accepts 1 dashboard with the given title, 3 to 6 widgets and a moving range', () => {
    expect(() =>
      checkDashboardBuild(transcript([create([widget('A'), widget('B'), widget('C')])]), 'Tools'),
    ).not.toThrow()
    expect(() =>
      checkDashboardBuild(
        transcript([create([widget('A'), widget('B'), { kind: 'note', title: 'Read me', markdown: 'Text' }])]),
        'Tools',
      ),
    ).not.toThrow()
    expect(() => checkDashboardBuild(transcript([create([widget('A'), widget('B')])]), 'Tools')).toThrow(
      'has 2 widgets',
    )
    expect(() =>
      checkDashboardBuild(
        transcript([create([widget('A'), widget('B'), widget('C')]), create([widget('D')])]),
        'Tools',
      ),
    ).toThrow('created 2 dashboards')
  })

  it('rejects another title, a fixed date, and a query with no moving range', () => {
    const three = (bad: Record<string, unknown>) => transcript([create([widget('A'), widget('B'), bad])])
    expect(() =>
      checkDashboardBuild(transcript([create([widget('A'), widget('B'), widget('C')], { title: 'Main' })]), 'Tools'),
    ).toThrow('title')
    expect(() =>
      checkDashboardBuild(
        three(widget('C', { sql: "SELECT 1 WHERE ts >= toDateTime('2026-11-01 00:00:00') AND ts < now()" })),
        'Tools',
      ),
    ).toThrow('fixed date')
    expect(() =>
      checkDashboardBuild(three(widget('C', { sql: 'SELECT count() AS calls FROM idb.parts FINAL' })), 'Tools'),
    ).toThrow('follows the variable bar')
    expect(() =>
      checkDashboardBuild(
        three(widget('C', { sql: 'SELECT count() AS calls FROM idb.parts WHERE ts >= now() - INTERVAL 7 DAY' })),
        'Tools',
      ),
    ).not.toThrow()
  })

  it('counts only completed create_dashboard calls, and 1 widget for a named graph', () => {
    expect(() => checkDashboardOneGraph(transcript([create([widget('A')])]), 'Tools')).not.toThrow()
    expect(() =>
      checkDashboardOneGraph(transcript([create([widget('A')]), create([widget('B')], {}, false)]), 'Tools'),
    ).not.toThrow()
    expect(() => checkDashboardOneGraph(transcript([create([widget('A'), widget('B')])]), 'Tools')).toThrow(
      'has 2 widgets',
    )
  })

  it('accepts one update that replaces the widget, and rejects a second copy or a second dashboard', () => {
    const update = (changes: Record<string, unknown>[], dashboard = 'dash_000000000001') =>
      call('update_dashboard', { dashboard_id: dashboard, base_version: 1, note: 'Bar chart.', changes })
    const replace = { op: 'replace_widget', widget_id: 'w_00000001', widget: widget('A', { kind: 'bar' }) }
    expect(() => checkDashboardChange(transcript([update([replace])]), 'dash_000000000001')).not.toThrow()
    expect(() =>
      checkDashboardChange(
        transcript([update([replace, { op: 'add_widget', widget: widget('B') }])]),
        'dash_000000000001',
      ),
    ).toThrow('second copy')
    expect(() =>
      checkDashboardChange(transcript([update([replace], 'dash_000000000002')]), 'dash_000000000001'),
    ).toThrow('another dashboard')
    expect(() =>
      checkDashboardChange(transcript([create([widget('A')]), update([replace])]), 'dash_000000000001'),
    ).toThrow('second dashboard')
    expect(() =>
      checkDashboardChange(
        transcript([update([{ op: 'remove_widget', widget_id: 'w_00000001' }])]),
        'dash_000000000001',
      ),
    ).toThrow('does not replace')
  })
})
