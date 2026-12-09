import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CopyKind, SESSION_DELETE_PATH, sharedNodes, type DeletePlan } from '../shared/session-delete'
import { createClickHouseClient, type ClickHouseClient, type QueryOptions, type QueryResult } from './clickhouse'
import {
  arrayParam,
  deleteSession,
  deleteStatements,
  handleSessionDelete,
  planDelete,
  runSecondPasses,
} from './session-delete'

const empty = (): QueryResult => ({ columns: [], rows: [], rowCount: 0, elapsedMs: 0 })

/**
 * A curator client with no database: it records each statement and answers one transcript file for the opened session.
 * - `busy`: the tables that `system.mutations` lists with an unfinished delete of the route.
 */
function fakeCurator(busy: readonly string[] = []) {
  const statements: string[] = []
  const client: ClickHouseClient = {
    query: vi.fn(async (sql: string, _options?: QueryOptions) => {
      statements.push(sql)
      if (sql.includes('FROM system.mutations')) return { ...empty(), rows: busy.map((name) => ({ name })) }
      if (sql.includes('uniqExact(offset) AS lines'))
        return {
          ...empty(),
          rows: [
            {
              session_id: 's-1',
              host: 'laptop',
              file_key: '/home/u/.claude/projects/p/s-1.jsonl',
              file_harness: 'claude-code',
              lines: 3,
              first_ts: '2026-12-01 10:00:00.000',
            },
          ],
        }
      return empty()
    }),
    command: vi.fn(async (sql: string) => {
      statements.push(sql)
    }),
    insert: vi.fn(async () => {}),
  }
  return { client, statements }
}

describe('session delete route', () => {
  const account = (owner?: boolean) =>
    Object.assign(
      { headers: {} },
      { explorerAccountId: 'acct-1' },
      owner === undefined ? {} : { explorerInstallOwner: owner },
    ) as unknown as IncomingMessage
  const res = () => {
    const response = {
      body: '',
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      end: vi.fn((body: string) => (response.body = body)),
    }
    return response as unknown as ServerResponse & { body: string }
  }
  const ctx = (method: string, path = `${SESSION_DELETE_PATH}/s-1`, body?: unknown) => ({
    pathname: path,
    method,
    body,
    log: console,
  })

  it('answers the access flag to any signed-in account, and 401 with no account', async () => {
    const { client } = fakeCurator()
    for (const owner of [true, false]) {
      const response = res()
      expect(await handleSessionDelete(account(owner), response, ctx('GET', SESSION_DELETE_PATH), () => client)).toBe(
        true,
      )
      expect(JSON.parse(response.body)).toEqual({ canDelete: owner })
    }
    await expect(
      handleSessionDelete({ headers: {} } as IncomingMessage, res(), ctx('GET', SESSION_DELETE_PATH), () => client),
    ).rejects.toMatchObject({ status: 401 })
    expect(await handleSessionDelete(account(true), res(), ctx('GET', '/api/ai/threads'), () => client)).toBe(false)
  })

  it('gives an owner the deletes that are not done, and gives them to no other account', async () => {
    const client = fakeCurator().client
    const query = client.query
    client.query = async (sql, options) =>
      sql.includes('notEmpty(not_done)')
        ? { columns: [], rows: [{ sessions: 2, tables: ['idb.usage'] }], rowCount: 1, elapsedMs: 0 }
        : query(sql, options)
    const owner = res()
    await handleSessionDelete(account(true), owner, ctx('GET', SESSION_DELETE_PATH), () => client)
    expect(JSON.parse(owner.body)).toEqual({ canDelete: true, unfinished: { sessions: 2, tables: ['idb.usage'] } })
    const other = res()
    await handleSessionDelete(account(false), other, ctx('GET', SESSION_DELETE_PATH), () => client)
    expect(JSON.parse(other.body)).toEqual({ canDelete: false })
  })

  it('refuses the plan and the delete to an account that is not an owner', async () => {
    const { client, statements } = fakeCurator()
    for (const req of [account(false), account()]) {
      await expect(handleSessionDelete(req, res(), ctx('GET'), () => client)).rejects.toMatchObject({ status: 403 })
      await expect(
        handleSessionDelete(
          req,
          res(),
          ctx('POST', undefined, { confirm: 'delete', copies: [], threads: [] }),
          () => client,
        ),
      ).rejects.toMatchObject({ status: 403 })
    }
    expect(statements).toEqual([])
  })

  it('needs the typed word before it reads or deletes anything', async () => {
    const { client, statements } = fakeCurator()
    for (const confirm of ['', 'Delete', 'yes', 'delete it'])
      await expect(
        handleSessionDelete(
          account(true),
          res(),
          ctx('POST', undefined, { confirm, copies: [], threads: [] }),
          () => client,
        ),
      ).rejects.toMatchObject({ status: 400 })
    expect(statements).toEqual([])
    const response = res()
    await handleSessionDelete(
      account(true),
      response,
      ctx('POST', undefined, { confirm: 'delete', copies: [], threads: [] }),
      () => client,
    )
    expect(JSON.parse(response.body)).toMatchObject({ sessions: 1, threads: 0, running: [], skipped: [], failed: [] })
  })

  it('writes the tombstones first, then deletes raw_lines, the derived tables, ai and otel in that order', async () => {
    const { client, statements } = fakeCurator()
    await deleteSession(client, 's-1', { confirm: 'delete', copies: [], threads: [] }, 'acct-1', console)
    const writes = statements.filter((sql) => /^(INSERT|ALTER)/.test(sql))
    const tables = writes.map((sql) => /^(?:INSERT INTO|ALTER TABLE) (\S+)/.exec(sql)?.[1])
    expect(tables[0]).toBe('idb.deleted_sessions')
    expect(tables[1]).toBe('idb.raw_lines')
    expect(tables.at(-1)).toBe('otel.otel_logs')
    const firstAi = tables.findIndex((table) => table?.startsWith('ai.'))
    expect(tables.slice(1, firstAi).every((table) => table?.startsWith('idb.'))).toBe(true)
    expect(writes.slice(1).every((sql) => sql.endsWith('SETTINGS mutations_sync = 2'))).toBe(true)
    expect(writes.slice(1).join('\n')).not.toContain('s-1')
  })

  it('starts no delete on a table where a delete of the route is not done, and shows the table as skipped', async () => {
    const { client, statements } = fakeCurator(['idb.parts'])
    const result = await deleteSession(client, 's-1', { confirm: 'delete', copies: [], threads: [] }, 'acct-1', console)
    expect(result).toMatchObject({ running: [], skipped: ['idb.parts'], failed: [] })
    expect(statements.some((sql) => sql.startsWith('ALTER TABLE idb.parts '))).toBe(false)
    expect(statements.some((sql) => sql.startsWith('ALTER TABLE idb.raw_lines '))).toBe(true)
  })

  it('removes the notes and tags of a chosen Ask thread only when they belong to no session', () => {
    const statements = deleteStatements({ ids: ['x'], threads: ['t'], blobs: [], runs: [] })
    for (const table of ['ai.notes', 'ai.tag_links'])
      expect(statements.find((statement) => statement.table === table)?.where).toBe(
        "session_id IN {ids:Array(String)} OR (thread_id IN {threads:Array(String)} AND session_id = '')",
      )
  })

  it('removes the AI calls of the sessions and of the chosen Ask threads', () => {
    const statements = deleteStatements({ ids: ['x'], threads: ['t'], blobs: [], runs: [] })
    expect(statements.find((statement) => statement.table === 'ai.calls')).toMatchObject({
      where:
        "(subject_kind = 'session' AND subject_id IN {ids:Array(String)}) OR (subject_kind = 'thread' AND subject_id IN {threads:Array(String)})",
      params: { ids: "['x']", threads: "['t']" },
    })
  })

  it('refuses a copy that the plan does not list', async () => {
    const { client, statements } = fakeCurator()
    await expect(
      deleteSession(client, 's-1', { confirm: 'delete', copies: ['other'], threads: [] }, 'acct-1', console),
    ).rejects.toMatchObject({ status: 409 })
    expect(statements.some((sql) => sql.startsWith('INSERT') || sql.startsWith('ALTER'))).toBe(false)
  })

  it('keeps quotes and backslashes of an ID inside the array parameter', () => {
    expect(arrayParam(["a'b", 'c\\d'])).toBe("['a\\'b','c\\\\d']")
    expect(
      deleteStatements({ ids: ['x'], threads: [], blobs: [], runs: [] }).map((statement) => statement.table),
    ).not.toContain('ai.threads')
  })

  it('names the nodes that also belong to a session that stays', () => {
    const plan = {
      ids: ['s-1', 'wf_1'],
      copies: [{ sessionId: 'copy', kind: CopyKind.Resumed, title: '', started: '', lines: 1, ids: ['copy'] }],
      parents: { wf_1: ['copy'] },
    } as unknown as DeletePlan
    expect(sharedNodes(plan, new Set())).toEqual([{ nodeId: 'wf_1', stays: ['copy'] }])
    expect(sharedNodes(plan, new Set(['copy']))).toEqual([])
  })
})

/**
 * The delete on a real ClickHouse (spec settings-onboarding M6, "Tests").
 * - Set IDB_TEST_CLICKHOUSE_URL to a throwaway server, for example `http://127.0.0.1:<port>/?user=<user>&password=<password>`. Never use an install.
 * - The server needs every file of `stack/sql` in the order of `scripts/stack.py migrate`, and an `otel.otel_logs` table.
 * - The user of the URL creates a test user with the grants of `stack/clickhouse/users.d/curator.xml`, so it needs access management.
 */
const TEST_URL = process.env.IDB_TEST_CLICKHOUSE_URL
describe.skipIf(!TEST_URL)('session delete on ClickHouse', () => {
  const run = randomUUID().slice(0, 8)
  const secret = `FAKE-SECRET-${run}`
  const host = `m6-test-${run}`
  const curatorUser = `m6_test_curator_${run}`
  const id = (name: string) => `${name}-${run}`
  const A = id('aaaaaaaa-session'),
    SUB = id('subagent'),
    WF = `wf_${run}`,
    B = id('bbbbbbbb-resumed')
  const C = id('cccccccc-codex'),
    F = id('ffffffff-fork'),
    P = id('pppppppp-parent'),
    K = id('kkkkkkkk-keep'),
    T = id('thread')
  let admin: ClickHouseClient
  let curator: ClickHouseClient
  const sql = async (text: string, params?: Record<string, string>) =>
    (await admin.query(text, params ? { params } : undefined)).rows

  beforeAll(async () => {
    const url = new URL(TEST_URL ?? '')
    const origin = `${url.protocol}//${url.host}/`
    admin = createClickHouseClient({
      url: origin,
      user: url.searchParams.get('user') || 'default',
      password: url.searchParams.get('password') ?? '',
    })
    const password = randomUUID()
    await admin.command(`CREATE USER ${curatorUser} IDENTIFIED WITH sha256_password BY {password:String}`, {
      params: { password },
    })
    const xml = readFileSync(join(import.meta.dirname, '../../stack/clickhouse/users.d/curator.xml'), 'utf8')
    for (const [, grant] of xml.matchAll(/<query>(GRANT [^<]+)<\/query>/g))
      await admin.command(`${grant} TO ${curatorUser}`)
    curator = createClickHouseClient({ url: origin, user: curatorUser, password })

    const time = (minute: number) => `2026-12-01 10:${String(minute).padStart(2, '0')}:00.000`
    const raw = (row: Record<string, unknown>) => ({
      host,
      profile: '.claude',
      truncated: 0,
      copied: 0,
      usage_line: 0,
      cwd: '/home/test/p',
      ...row,
    })
    const claude = (sessionId: string, file: string, offset: number, line: object, extra: object = {}) =>
      raw({
        harness: 'claude-code',
        session_id: sessionId,
        file_key: file,
        offset,
        ts: time(offset),
        line: JSON.stringify(line),
        ...extra,
      })
    const codex = (sessionId: string, file: string, offset: number, line: object) =>
      raw({
        harness: 'codex',
        profile: '.codex',
        session_id: sessionId,
        file_key: file,
        offset,
        ts: time(10 + offset),
        line: JSON.stringify(line),
      })
    const user = (uuid: string, sessionId: string, content: unknown) => ({
      type: 'user',
      uuid,
      sessionId,
      message: { role: 'user', content },
    })
    const project = '/home/test/.claude/projects/p'
    const codexDir = '/home/test/.codex/sessions/2026/12/01'
    const rows = [
      claude(A, `${project}/${A}.jsonl`, 0, user(id('u1'), A, `Use the key ${secret}`)),
      claude(A, `${project}/${A}.jsonl`, 1, {
        type: 'user',
        uuid: id('u2'),
        sessionId: A,
        toolUseResult: { runId: WF, status: 'completed' },
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id('call'), content: 'Workflow started' }],
        },
      }),
      claude(SUB, `${project}/${A}/subagents/agent-${SUB}.jsonl`, 0, user(id('u3'), A, `Agent saw ${secret}`), {
        parent_session_id: A,
      }),
      claude(
        WF,
        `${project}/${A}/subagents/workflows/${WF}/journal.jsonl`,
        0,
        { type: 'result', agentId: 'x', result: secret },
        { parent_session_id: A },
      ),
      claude(B, `${project}/${B}.jsonl`, 0, user(id('u1'), B, `Use the key ${secret}`)),
      claude(B, `${project}/${B}.jsonl`, 1, user(id('u4'), B, 'Continue after the resume')),
      claude(P, `${project}/${P}.jsonl`, 0, user(id('u5'), P, 'Parent prompt')),
      claude(K, `${project}/${K}.jsonl`, 0, user(id('u6'), K, 'An unrelated prompt')),
      raw({
        harness: 'link',
        profile: 't3-code',
        session_id: C,
        parent_session_id: A,
        file_key: '/home/test/.t3/userdata/statev2.sqlite#link',
        offset: 1,
        ts: time(5),
        line: JSON.stringify({
          child_id: C,
          parent_id: A,
          kind: 'delegated',
          source: 't3-code',
          spawn_ref: '',
          detail: {},
        }),
      }),
      raw({
        harness: 'link',
        profile: 't3-code',
        session_id: A,
        parent_session_id: P,
        file_key: '/home/test/.t3/userdata/statev2.sqlite#link',
        offset: 2,
        ts: time(5),
        line: JSON.stringify({
          child_id: A,
          parent_id: P,
          kind: 'delegated',
          source: 't3-code',
          spawn_ref: '',
          detail: {},
        }),
      }),
      ...[A, K].map((sessionId, index) =>
        raw({
          harness: 'meta',
          profile: 't3-code',
          session_id: sessionId,
          file_key: '/home/test/.t3/userdata/statev2.sqlite#meta',
          offset: 10 + index,
          ts: time(6),
          line: JSON.stringify({
            session_id: sessionId,
            source: 't3-code',
            title: sessionId === A ? `About ${secret}` : 'Keep',
            updated_at: '2026-12-01T10:06:00Z',
          }),
        }),
      ),
      codex(C, `${codexDir}/rollout-2026-12-01T10-10-00-${C}.jsonl`, 0, {
        type: 'session_meta',
        payload: { id: C, cwd: '/home/test/p' },
      }),
      codex(C, `${codexDir}/rollout-2026-12-01T10-10-00-${C}.jsonl`, 1, {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: secret }] },
      }),
      codex(F, `${codexDir}/rollout-2026-12-01T10-20-00-${F}.jsonl`, 20, {
        type: 'session_meta',
        payload: { id: F, forked_from_id: C },
      }),
      codex(F, `${codexDir}/rollout-2026-12-01T10-20-00-${F}.jsonl`, 21, {
        type: 'session_meta',
        payload: { id: C, cwd: '/home/test/p' },
      }),
      codex(F, `${codexDir}/rollout-2026-12-01T10-20-00-${F}.jsonl`, 22, {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: secret }] },
      }),
    ]
    await admin.command(
      `INSERT INTO idb.raw_lines FORMAT JSONEachRow\n${rows.map((row) => JSON.stringify(row)).join('\n')}\n`,
    )
    const insert = (table: string, values: object[]) =>
      admin.command(
        `INSERT INTO ${table} (${Object.keys(values[0] ?? {}).join(', ')}) FORMAT JSONEachRow\n${values.map((row) => JSON.stringify(row)).join('\n')}\n`,
      )
    await insert('idb.usage', [
      { ts: time(1), host, session_id: A, root_session_id: A, request_uid: id('req'), input_tokens: 5 },
    ])
    await insert('idb.agents', [
      { host, session_id: SUB, parent_session_id: A, root_session_id: A, agent_description: secret },
    ])
    await insert('idb.hook_runs', [
      {
        ts: time(1),
        host,
        session_id: A,
        root_session_id: A,
        file_key: `${project}/${A}.jsonl`,
        offset: 1,
        command: `echo ${secret}`,
      },
    ])
    await insert('idb.media', [{ ts: time(1), host, session_id: A, root_session_id: A, name: `${secret}.png` }])
    await insert('idb.attachments', [
      { host, session_id: A, source: 't3', source_key: id('att-a'), name: `${secret}.txt`, sha256: id('sha-a') },
      { host, session_id: K, source: 't3', source_key: id('att-k'), name: 'keep.txt', sha256: id('sha-k') },
    ])
    await insert('idb.blobs', [
      { sha256: id('sha-a'), mime: 'text/plain', size: 1, data_b64: Buffer.from(secret).toString('base64'), host },
      { sha256: id('sha-k'), mime: 'text/plain', size: 1, data_b64: Buffer.from('keep').toString('base64'), host },
    ])
    await insert('ai.threads', [{ thread_id: T, title: 'Ask about the key', model: 'm' }])
    await insert('ai.messages', [
      {
        thread_id: T,
        message_id: id('m1'),
        seq: 0,
        role: 'assistant',
        content: JSON.stringify({ text: `Session ${A} holds ${secret}` }),
      },
    ])
    await insert('ai.stream_runs', [
      { run_id: id('run'), thread_id: T, model: 'm', base: '', closed: 1, created_at: '2026-12-01 10:00:00' },
    ])
    await insert('ai.stream_chunks', [{ run_id: id('run'), seq: 1, chunk: secret, created_at: '2026-12-01 10:00:00' }])
    await insert('ai.notes', [
      { note_id: id('note-a'), kind: 'note', session_id: A, thread_id: '', body: secret },
      { note_id: id('note-t'), kind: 'note', session_id: '', thread_id: T, body: secret },
      { note_id: id('note-k'), kind: 'note', session_id: K, thread_id: T, body: 'Thread T wrote this note on K' },
    ])
    await insert('ai.tag_links', [
      { tag: 'leak', session_id: A, part_uid: '', source: 'agent', thread_id: '' },
      { tag: 'billing', session_id: K, part_uid: '', source: 'agent', thread_id: T },
    ])
    await insert('ai.calls', [
      {
        call_id: id('call-a'),
        feature: 'sessionNotes',
        trigger: 'job',
        status: 'done',
        subject_kind: 'session',
        subject_id: A,
      },
      { call_id: id('call-t'), feature: 'ask', trigger: 'ask', status: 'done', subject_kind: 'thread', subject_id: T },
      {
        call_id: id('call-k'),
        feature: 'sessionNotes',
        trigger: 'job',
        status: 'done',
        subject_kind: 'session',
        subject_id: K,
      },
    ])
    await insert('otel.otel_logs', [
      { Timestamp: time(1), ServiceName: 'claude-code', Body: secret, LogAttributes: { 'session.id': A } },
      { Timestamp: time(1), ServiceName: 'codex', Body: secret, LogAttributes: { 'conversation.id': C } },
      { Timestamp: time(1), ServiceName: 'claude-code', Body: secret, LogAttributes: { agent_id: SUB } },
      { Timestamp: time(1), ServiceName: 'claude-code', Body: 'keep', LogAttributes: { 'session.id': K } },
    ])
  }, 120_000)

  afterAll(async () => {
    await admin?.command(`DROP USER IF EXISTS ${curatorUser}`)
  })

  it('plans the tree, the resumed copy, the Codex fork and the Ask thread, and keeps the parent out', async () => {
    const plan = await planDelete(curator, A, 'acct-1')
    expect([...plan.ids].sort()).toEqual([A, C, SUB, WF].sort())
    expect(plan.copies.map((copy) => [copy.sessionId, copy.kind]).sort()).toEqual(
      [
        [B, CopyKind.Resumed],
        [F, CopyKind.CodexFork],
      ].sort(),
    )
    expect(plan.threads).toEqual([{ threadId: T, title: 'Ask about the key' }])
    expect(plan).toMatchObject({ notes: 1, tags: 1, media: 2 })
    expect(plan.files.map((file) => file.path)).toContain(`/home/test/.claude/projects/p/${A}.jsonl`)
  })

  it('removes every row of the set from each table, keeps the other sessions, and runs the second pass', async () => {
    const result = await deleteSession(
      curator,
      A,
      { confirm: 'delete', copies: [B, F], threads: [T] },
      'acct-1',
      console,
      Date.now() - 180_000,
    )
    expect(result).toMatchObject({ sessions: 6, threads: 1, running: [], skipped: [], failed: [] })
    const tables = await sql(
      `SELECT database, name FROM system.tables WHERE database IN ('idb', 'ai', 'otel') AND engine LIKE '%MergeTree' ORDER BY database, name`,
    )
    for (const table of tables) {
      const [row] = await sql(
        `SELECT count() AS n FROM ${table.database}.${table.name} WHERE position(formatRow('JSONEachRow', *), {secret:String}) > 0`,
        { secret },
      )
      expect([`${table.database}.${table.name}`, row?.n]).toEqual([`${table.database}.${table.name}`, 0])
    }
    const deleted = arrayParam([A, SUB, WF, B, C, F])
    const keyed = [
      ['idb.raw_lines', 'session_id'],
      ['idb.parts', 'session_id'],
      ['idb.usage', 'session_id'],
      ['idb.agents', 'session_id'],
      ['idb.session_meta', 'session_id'],
      ['idb.hook_runs', 'session_id'],
      ['idb.media', 'session_id'],
      ['idb.attachments', 'session_id'],
      ['idb.links', 'child_id'],
      ['idb.links', 'parent_id'],
      ['idb.links', 'root_id'],
      ['idb.workflow_events', 'workflow_id'],
      ['ai.notes', 'session_id'],
      ['ai.tag_links', 'session_id'],
      ['ai.calls', 'subject_id'],
    ]
    for (const [table, key] of keyed)
      expect([
        table,
        key,
        (await sql(`SELECT count() AS n FROM ${table} WHERE ${key} IN {ids:Array(String)}`, { ids: deleted }))[0]?.n,
      ]).toEqual([table, key, 0])
    expect((await sql(`SELECT count() AS n FROM ai.threads WHERE thread_id = {t:String}`, { t: T }))[0]?.n).toBe(0)
    expect(
      await sql(`SELECT subject_id FROM ai.calls WHERE call_id IN {calls:Array(String)}`, {
        calls: arrayParam([id('call-a'), id('call-t'), id('call-k')]),
      }),
    ).toEqual([{ subject_id: K }])
    for (const table of ['ai.notes', 'ai.tag_links'])
      expect([
        table,
        (
          await sql(`SELECT count() AS n FROM ${table} WHERE session_id = {k:String} AND thread_id = {t:String}`, {
            k: K,
            t: T,
          })
        )[0]?.n,
      ]).toEqual([table, 1])
    expect(
      (await sql(`SELECT count() AS n FROM ai.stream_chunks WHERE run_id = {r:String}`, { r: id('run') }))[0]?.n,
    ).toBe(0)
    expect(
      await sql(`SELECT DISTINCT session_id FROM idb.raw_lines WHERE host = {host:String} ORDER BY session_id`, {
        host,
      }),
    ).toEqual([P, K].sort().map((session_id) => ({ session_id })))
    expect((await sql(`SELECT count() AS n FROM idb.blobs WHERE sha256 = {s:String}`, { s: id('sha-k') }))[0]?.n).toBe(
      1,
    )
    expect(
      (await sql(`SELECT count() AS n FROM otel.otel_logs WHERE LogAttributes['session.id'] = {k:String}`, { k: K }))[0]
        ?.n,
    ).toBe(1)

    const keys = await sql(
      `SELECT session_id, file_key FROM idb.deleted_keys(host = {host:String}) WHERE session_id IN {ids:Array(String)} ORDER BY session_id, file_key`,
      { host, ids: deleted },
    )
    expect(new Set(keys.map((row) => row.session_id))).toEqual(new Set([A, SUB, WF, B, C, F]))
    expect(keys.map((row) => row.file_key)).toContain(`/home/test/.claude/projects/p/${A}.jsonl`)
    expect(keys.some((row) => String(row.file_key).includes('#'))).toBe(false)

    await admin.command(
      `INSERT INTO idb.raw_lines FORMAT JSONEachRow\n${JSON.stringify({
        host,
        harness: 'claude-code',
        profile: '.claude',
        session_id: A,
        file_key: `/home/test/.claude/projects/p/${A}.jsonl`,
        offset: 9,
        ts: '2026-12-01 10:09:00.000',
        line: JSON.stringify({
          type: 'user',
          uuid: id('late'),
          sessionId: A,
          message: { role: 'user', content: secret },
        }),
      })}\n`,
    )
    await admin.command(
      `INSERT INTO ai.messages (thread_id, message_id, seq, role, content) FORMAT JSONEachRow\n${JSON.stringify({
        thread_id: T,
        message_id: id('late-message'),
        seq: 1,
        role: 'assistant',
        content: secret,
      })}\n`,
    )
    expect(await runSecondPasses(curator, console)).toBeGreaterThanOrEqual(6)
    expect((await sql(`SELECT count() AS n FROM ai.messages WHERE thread_id = {t:String}`, { t: T }))[0]?.n).toBe(0)
    expect(
      (await sql(`SELECT count() AS n FROM idb.parts WHERE position(text, {secret:String}) > 0`, { secret }))[0]?.n,
    ).toBe(0)
    expect((await sql(`SELECT count() AS n FROM idb.raw_lines WHERE session_id = {a:String}`, { a: A }))[0]?.n).toBe(0)
    expect(
      (
        await sql(
          `SELECT min(second_pass_done) AS done FROM idb.deleted_sessions FINAL WHERE session_id IN {ids:Array(String)}`,
          { ids: deleted },
        )
      )[0]?.done,
    ).toBe(1)
  }, 600_000)

  it('lists the source of a Codex fork, and names the session that a Pi fork continues', async () => {
    const text = `FORK-TEXT-${run}`
    const C2 = id('c2c2c2c2-source'),
      F2 = id('f2f2f2f2-fork'),
      PI = id('pi-fork'),
      PIP = id('pi-parent')
    const dir = '/home/test/.codex/sessions/2026/12/02'
    const codex = (sessionId: string, offset: number, line: object) => ({
      host,
      harness: 'codex',
      profile: '.codex',
      session_id: sessionId,
      file_key: `${dir}/rollout-${sessionId}.jsonl`,
      offset,
      ts: `2026-12-02 10:00:${String(offset).padStart(2, '0')}.000`,
      cwd: '/home/test/p',
      line: JSON.stringify(line),
    })
    const item = {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
    }
    const rows = [
      codex(C2, 0, { type: 'session_meta', payload: { id: C2 } }),
      codex(C2, 1, item),
      codex(F2, 10, { type: 'session_meta', payload: { id: F2, forked_from_id: C2 } }),
      codex(F2, 11, { type: 'session_meta', payload: { id: C2 } }),
      codex(F2, 12, item),
    ]
    await admin.command(
      `INSERT INTO idb.raw_lines FORMAT JSONEachRow\n${rows.map((row) => JSON.stringify(row)).join('\n')}\n`,
    )
    await admin.command(
      `INSERT INTO idb.links FORMAT JSONEachRow\n${JSON.stringify({
        host,
        child_id: PI,
        parent_id: PIP,
        root_id: PI,
        kind: 'continuation',
        source: 'pi',
        spawn_ref: '',
        ts: '2026-12-02 10:00:00.000',
        detail: '{}',
        ingested_at: '2026-12-02 10:00:00.000',
      })}\n`,
    )
    const plan = await planDelete(curator, F2, 'acct-1')
    expect(plan.copies.map((copy) => [copy.sessionId, copy.kind])).toEqual([[C2, CopyKind.CodexSource]])
    expect((await planDelete(curator, C2, 'acct-1')).copies.map((copy) => [copy.sessionId, copy.kind])).toEqual([
      [F2, CopyKind.CodexFork],
    ])
    await deleteSession(curator, F2, { confirm: 'delete', copies: [C2], threads: [] }, 'acct-1', console)
    expect(
      (await sql(`SELECT count() AS n FROM idb.raw_lines WHERE position(line, {t:String}) > 0`, { t: text }))[0]?.n,
    ).toBe(0)
    expect((await planDelete(curator, PI, 'acct-1')).continuedFrom).toEqual([PIP])
  }, 300_000)

  it('skips a table with an unfinished delete of the route, and keeps the delete open until it is done', async () => {
    const G = id('gggggggg-stuck')
    await admin.command(
      `INSERT INTO idb.raw_lines FORMAT JSONEachRow\n${JSON.stringify({
        host,
        harness: 'claude-code',
        profile: '.claude',
        session_id: G,
        file_key: `/home/test/.claude/projects/p/${G}.jsonl`,
        offset: 0,
        ts: '2026-12-02 11:00:00.000',
        line: JSON.stringify({ type: 'user', uuid: id('g1'), sessionId: G, message: { role: 'user', content: 'x' } }),
      })}\n`,
    )
    await admin.command(
      `INSERT INTO idb.usage (session_id, request_uid, host) FORMAT JSONEachRow\n${JSON.stringify({ session_id: G, request_uid: id('g-req'), host })}\n`,
    )
    /** A delete with the route mark that fails on each try, as a stuck mutation does. */
    await admin.command(
      "ALTER TABLE idb.usage DELETE WHERE 'idb-session-delete' != '' AND throwIf(session_id = {g:String}, 'invented stuck mutation')",
      { params: { g: G } },
    )
    const unfinished = async () =>
      (
        await sql(
          `SELECT count() AS n FROM system.mutations WHERE database = 'idb' AND table = 'usage' AND is_done = 0`,
        )
      )[0]?.n
    try {
      expect(await unfinished()).toBe(1)
      const result = await deleteSession(
        curator,
        G,
        { confirm: 'delete', copies: [], threads: [] },
        'acct-1',
        console,
        Date.now() - 180_000,
      )
      expect(result).toMatchObject({ running: [], skipped: ['idb.usage'], failed: [] })
      expect((await sql(`SELECT count() AS n FROM idb.raw_lines WHERE session_id = {g:String}`, { g: G }))[0]?.n).toBe(
        0,
      )
      const tombstone = async () =>
        (
          await sql(
            `SELECT second_pass_done, second_pass_tries, not_done, second_pass_at > now64(3) + INTERVAL 50 MINUTE AS later
             FROM idb.deleted_sessions FINAL WHERE session_id = {g:String}`,
            { g: G },
          )
        )[0]
      await runSecondPasses(curator, console, 2)
      expect(await tombstone()).toEqual({
        second_pass_done: 0,
        second_pass_tries: 1,
        not_done: ['idb.usage'],
        later: 0,
      })
      await runSecondPasses(curator, console, 2)
      expect(await unfinished()).toBe(1)
      expect(await tombstone()).toEqual({
        second_pass_done: 0,
        second_pass_tries: 2,
        not_done: ['idb.usage'],
        later: 1,
      })
      expect(await runSecondPasses(curator, console, 2)).toBe(0)
      await admin.command(`KILL MUTATION WHERE database = 'idb' AND table = 'usage' AND is_done = 0 SYNC`)
      /** The hour passes: the same rows, due now. */
      await admin.command(
        `INSERT INTO idb.deleted_sessions (session_id, host, file_key, thread_ids, deleted_at, second_pass_at, second_pass_tries, not_done, updated_at)
         SELECT session_id, host, file_key, thread_ids, deleted_at, now64(3) - INTERVAL 1 MINUTE, second_pass_tries, not_done, now64(3)
         FROM idb.deleted_sessions FINAL WHERE session_id = {g:String}`,
        { params: { g: G } },
      )
      expect(await runSecondPasses(curator, console, 2)).toBeGreaterThanOrEqual(1)
      expect(await tombstone()).toEqual({ second_pass_done: 1, second_pass_tries: 3, not_done: [], later: 0 })
      expect((await sql(`SELECT count() AS n FROM idb.usage WHERE session_id = {g:String}`, { g: G }))[0]?.n).toBe(0)
    } finally {
      if (await unfinished())
        await admin.command(`KILL MUTATION WHERE database = 'idb' AND table = 'usage' AND is_done = 0 SYNC`)
    }
  }, 300_000)
})
