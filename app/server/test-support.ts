import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterAll, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AiTable, MessageRole } from './constants'
import type { ClickHouseClient, ClickHouseClients, QueryOptions, QueryResult, QueryRow } from './clickhouse'
import { AiStore } from './store'
import type { ModelInfo } from '../shared/contract'

const testLockDirectory = mkdtempSync(join(tmpdir(), 'ask-test-locks-'))
beforeEach(() => vi.stubEnv('ASK_STREAM_LOCK_DIR', testLockDirectory))
afterAll(() => rmSync(testLockDirectory, { recursive: true, force: true }))

export const Models = [
  { id: 'claude-opus-5-5', label: 'Opus', provider: 'anthropic', providerId: 'installer', providerName: 'Installer' },
  { id: 'gpt-6.1-sol', label: 'Sol', provider: 'openai', providerId: 'installer', providerName: 'Installer' },
] as const satisfies readonly ModelInfo[]

export const TestId = {
  Thread: 'thread-1',
  UserMessage: 'user-1',
  AssistantMessage: 'assistant-1',
  Session: 'session-1',
} as const
export const TestTime = '2026-11-16T00:00:00.000Z'
export const userMessage = {
  id: TestId.UserMessage,
  role: MessageRole.User,
  parts: [{ type: 'text' as const, content: 'Hello' }],
}
export function threadRow() {
  return {
    thread_id: TestId.Thread,
    title: 'Test thread',
    model: Models[0].id,
    archived: 0,
    deleted: 0,
    created_at: TestTime,
    updated_at: TestTime,
  }
}
export function result(rows: QueryRow[] = [], columns = [{ name: 'value', type: 'UInt64' }]): QueryResult {
  return { columns, rows, rowCount: rows.length, elapsedMs: 12 }
}

export class FakeDatabase {
  readonly tables = new Map<AiTable, QueryRow[]>([[AiTable.Threads, [threadRow()]]])
  catalogTables = [{ database: 'scratch', table: 'items', total: 1, columns: ['value'] }]
  queryResult = result([{ value: 1 }])
  /** Results for SQL that contains the key, checked before the `ai.*` tables and {@link FakeDatabase.queryResult}. */
  readonly results = new Map<string, QueryResult>()
  readonly query = vi.fn(async (sql: string, options?: QueryOptions): Promise<QueryResult> => {
    if (sql.includes('groupArraySorted(') && sql.includes('FROM system.columns')) {
      return result(this.catalogTables)
    }
    const formatted = /^SELECT formatQuerySingleLine\('((?:\\.|[^'\\])*)'\) AS sql$/s.exec(sql)
    if (formatted) return result([{ sql: formatted[1]?.replace(/\\([\\'])/g, '$1') ?? '' }])
    for (const [key, value] of this.results) if (sql.includes(key)) return value
    const table = Object.values(AiTable).find((name) => sql.includes(`FROM ${name} `))
    if (!table) return this.queryResult
    let rows = this.tables.get(table) ?? []
    if (sql.includes('deleted = 0')) rows = rows.filter((row) => row.deleted === 0)
    if (options?.params?.project !== undefined) rows = rows.filter((row) => row.project === options.params?.project)
    if (options?.params?.threadId) rows = rows.filter((row) => row.thread_id === options.params?.threadId)
    if (options?.params?.panelId) rows = rows.filter((row) => row.panel_id === options.params?.panelId)
    if (options?.params?.runId) rows = rows.filter((row) => row.run_id === options.params?.runId)
    if (table === AiTable.StreamChunks && sql.includes('seq = 0')) return result(rows.filter((row) => row.seq === 0))
    if (table === AiTable.StreamChunks)
      rows = rows
        .filter((row) => Number(row.seq) > Number(options?.params?.after ?? 0))
        .sort((a, b) => Number(a.seq) - Number(b.seq))
    if (table === AiTable.StreamRuns && sql.includes('closed = 0')) rows = rows.filter((row) => row.closed === 0)
    if (options?.params?.sessionId) rows = rows.filter((row) => row.session_id === options.params?.sessionId)
    if (table === AiTable.TagLinks) {
      const counts = new Map<unknown, { tag: unknown; sessions: Set<unknown>; parts: number }>()
      for (const row of rows) {
        const current = counts.get(row.tag) ?? { tag: row.tag, sessions: new Set(), parts: 0 }
        current.sessions.add(row.session_id)
        if (row.part_uid !== '') current.parts += 1
        counts.set(row.tag, current)
      }
      return result(
        [...counts.values()].map((row) => ({ tag: row.tag, sessions: row.sessions.size, parts: row.parts })),
      )
    }
    if (table === AiTable.Messages) rows = [...rows].sort((a, b) => Number(a.seq) - Number(b.seq))
    return result(rows)
  })
  readonly command = vi.fn(async (_sql: string, _options?: { settings?: Record<string, string> }): Promise<void> => {})
  readonly insert = vi.fn(async (table: AiTable, rows: QueryRow[]): Promise<void> => {
    const keys = {
      [AiTable.Threads]: ['thread_id'],
      [AiTable.StreamRuns]: ['run_id'],
      [AiTable.StreamChunks]: ['run_id', 'seq'],
      [AiTable.Messages]: ['thread_id', 'message_id'],
      [AiTable.Notes]: ['note_id'],
      [AiTable.TagLinks]: ['session_id', 'part_uid', 'tag'],
      [AiTable.Panels]: ['panel_id'],
      [AiTable.DashboardVersions]: ['dashboard_id', 'version'],
      [AiTable.DashboardPins]: ['account', 'dashboard_id'],
      [AiTable.DashboardPrefs]: ['account', 'dashboard_id'],
      [AiTable.Projects]: ['project'],
      [AiTable.HookAnalyses]: ['version_id'],
      [AiTable.HookSettings]: ['setting'],
      [AiTable.ProjectSummaries]: ['project', 'created_at'],
      [AiTable.Calls]: ['call_id'],
    } as const
    const current = [...(this.tables.get(table) ?? [])]
    for (const row of rows) {
      const index = current.findIndex((previous) => keys[table].every((key) => previous[key] === row[key]))
      if (index === -1) current.push({ ...row })
      else current[index] = { ...row }
    }
    this.tables.set(table, current)
  })
  readonly reader: ClickHouseClient = {
    query: this.query,
    command: vi.fn(async () => {
      throw new Error('Reader cannot write.')
    }),
    insert: vi.fn(async () => {
      throw new Error('Reader cannot write.')
    }),
  }
  readonly agent: ClickHouseClient = {
    query: vi.fn(async () => {
      throw new Error('Agent must not read.')
    }),
    command: this.command,
    insert: this.insert,
  }
  readonly clients: ClickHouseClients = { reader: this.reader, agent: this.agent }
  readonly store = new AiStore(this.clients)
}

export async function invokeHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  url = '/api/chat',
) {
  const server = createServer()
  const completion = new Promise<{ error?: unknown }>((resolve) => {
    server.on('request', (req, res) => {
      handler(req, res).then(
        () => resolve({}),
        (error) => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
          resolve({ error })
        },
      )
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a local test port.')
    const response = await fetch(`http://127.0.0.1:${address.port}${url}`, {
      method: 'POST',
      headers: { Connection: 'close' },
    })
    const text = await response.text()
    const outcome = await completion
    if ('error' in outcome) throw outcome.error
    return { status: response.status, headers: response.headers, text }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}
