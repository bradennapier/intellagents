/**
 * @packageDocumentation
 * Delete a session and all its stored data (spec settings-onboarding M6). Only an owner account can do it, and it cannot be undone.
 * <agent>
 * - Every read and delete runs as the `curator` user (`stack/clickhouse/users.d/curator.xml`). No other module uses it.
 * - Each ID list goes as a typed `{ids:Array(String)}` parameter ({@link arrayParam}). IDs come from transcript lines, so they never go into SQL text.
 * - Order: tombstone rows in `idb.deleted_sessions` first, so the collector stops (`bin/idb` `DeletedList`). Then `idb.raw_lines`, the derived tables, `ai` and `otel` ({@link deleteStatements}).
 * - `ALTER TABLE … DELETE` rewrites the data parts, so the text leaves the disk. The lightweight `DELETE FROM` only marks rows and refuses `idb.links` (projections).
 * </agent>
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  CopyKind,
  DELETE_WORD,
  SECOND_PASS_TRIES,
  SESSION_DELETE_PATH,
  deleteRequestSchema,
  type DeletePlan,
  type DeleteRequest,
  type DeleteResult,
  type StoredFile,
} from '../shared/session-delete'
import { DatabaseFailure } from '../shared/database-errors'
import { ThreadScope } from '../shared/threads'
import { accountId, isInstallOwner } from './account'
import { ClickHouseError, createClickHouseClient, type ClickHouseClient, type QueryRow } from './clickhouse'
import { DatabaseUser, HttpMethod, HttpStatus, type ServerConfig } from './constants'
import { jsonResponse, RequestError } from './errors'

/** The time limit of one mutation: below the 300 s headers limit of the `fetch` of Node.js, and above the 130 s of other reads. */
export const MUTATION_TIMEOUT_MS = 240_000
/** The delay of the second pass, which removes lines that a sweep or a `rebuild` wrote during the first pass. */
export const SECOND_PASS_DELAY_MS = 120_000
/** The wait between 2 runs of a second pass that is still not done after {@link SECOND_PASS_TRIES} runs. */
export const SLOW_RETRY_MS = 3_600_000
/**
 * The first condition of each delete of this module. `system.mutations` keeps it in `command`, so {@link busyTables} finds the deletes of this route.
 * - Before a delete, a table with an unfinished delete of this route is skipped. So a stuck or failing mutation never gets a new one beside it each minute.
 * - ClickHouse refuses inserts into a table at 1000 unfinished mutations (`number_of_mutations_to_throw`), so ingest would stop.
 */
const ROUTE_MARK = "'idb-session-delete' != ''"
/** The text of {@link ROUTE_MARK} that {@link busyTables} looks for in `system.mutations`. */
const ROUTE_TAG = 'idb-session-delete'
/** The most steps of the descendant walk. A link cycle stops there. */
const WALK_STEPS = 32
/** The shortest ID that the Ask thread search looks for. A shorter text matches too many messages. */
const MIN_THREAD_ID_MATCH = 8
/** ClickHouse codes of a table or database that does not exist: nothing to delete there (for example no `otel.otel_logs` without telemetry). */
const MISSING_CODES: ReadonlySet<number> = new Set([60, 81])

/** The result of one delete statement. */
export const StatementOutcome = {
  Done: 'done',
  /** The time limit passed, and ClickHouse goes on with the mutation that this delete started. */
  Running: 'running',
  /** An earlier delete of this route is not done on the table, so this delete did not start there ({@link busyTables}). */
  Skipped: 'skipped',
  /** The table does not exist. */
  Missing: 'missing',
  Failed: 'failed',
} as const
export type StatementOutcome = (typeof StatementOutcome)[keyof typeof StatementOutcome]

/** One `ALTER TABLE <table> DELETE WHERE <where>`. `where` holds only parameter names, never a value. */
export interface DeleteStatement {
  table: string
  where: string
  params: Record<string, string>
}

/** What one delete pass removes. The second pass reads both lists from the tombstone rows. */
export interface DeleteScope {
  ids: readonly string[]
  threads: readonly string[]
}

/**
 * A ClickHouse array literal for a typed `Array(String)` parameter.
 * - The client escapes the HTTP value again ({@link createClickHouseClient}), so a quote or a backslash in an ID stays text.
 */
export function arrayParam(values: readonly string[]): string {
  return `[${values.map((value) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',')}]`
}

const text = (row: QueryRow, key: string): string => String(row[key] ?? '')
const unique = (values: Iterable<string>): string[] => [...new Set(values)].filter(Boolean)

/**
 * The given nodes and every node below them in `idb.links`, at any depth: subagents, Workflow runs and their agents, delegated and continued sessions.
 * - Parents are never added: the walk only follows `parent_id` and `root_id` down to `child_id`.
 */
export async function descendants(db: ClickHouseClient, start: readonly string[]): Promise<string[]> {
  const ids = new Set(unique(start))
  for (let step = 0; step < WALK_STEPS && ids.size; step++) {
    const { rows } = await db.query(
      `SELECT DISTINCT child_id FROM idb.links
       WHERE (parent_id IN {ids:Array(String)} OR root_id IN {ids:Array(String)}) AND child_id NOT IN {ids:Array(String)}`,
      { params: { ids: arrayParam([...ids]) } },
    )
    if (rows.length === 0) break
    for (const row of rows) ids.add(text(row, 'child_id'))
  }
  return [...ids]
}

/** One transcript file of a session, with its stored line count. Metadata and link records (`#meta`, `#link`) are not files. */
interface SessionFile {
  sessionId: string
  host: string
  fileKey: string
  harness: string
  lines: number
  firstTs: string
}

async function sessionFiles(db: ClickHouseClient, ids: readonly string[]): Promise<SessionFile[]> {
  if (ids.length === 0) return []
  const { rows } = await db.query(
    `SELECT session_id, host, file_key, any(harness) AS file_harness, uniqExact(offset) AS lines, toString(min(ts)) AS first_ts
     FROM idb.raw_lines WHERE session_id IN {ids:Array(String)} AND harness NOT IN ('meta', 'link')
     GROUP BY session_id, host, file_key`,
    { params: { ids: arrayParam(ids) } },
  )
  return rows.map((row) => ({
    sessionId: text(row, 'session_id'),
    host: text(row, 'host'),
    fileKey: text(row, 'file_key'),
    harness: text(row, 'file_harness'),
    lines: Number(row.lines ?? 0),
    firstTs: text(row, 'first_ts'),
  }))
}

/** The sessions outside `ids` that hold a copy of their lines, by kind. */
async function findCopies(db: ClickHouseClient, ids: readonly string[], files: readonly SessionFile[]) {
  const params = { ids: arrayParam(ids), keys: arrayParam(unique(files.map((file) => file.fileKey))) }
  const resumed = await db.query(
    `SELECT DISTINCT session_id FROM idb.parts
     WHERE harness = 'claude-code' AND session_id NOT IN {ids:Array(String)}
       AND part_uid IN (SELECT part_uid FROM idb.parts WHERE harness = 'claude-code' AND session_id IN {ids:Array(String)})
     UNION DISTINCT
     SELECT DISTINCT session_id FROM idb.raw_lines
     WHERE file_key IN {keys:Array(String)} AND session_id NOT IN {ids:Array(String)} AND session_id != '' AND harness NOT IN ('meta', 'link')`,
    { params },
  )
  const codex = files.filter((file) => file.harness === 'codex')
  /**
   * A legacy Codex fork copies the rollout items of its source into a new file, with a new `session_meta` first.
   * The copied `session_meta` line of the source, and `forked_from_id` (Codex 2026-01 and later), name the source ID.
   */
  const forks = codex.length
    ? await db.query(
        `SELECT DISTINCT session_id FROM idb.raw_lines
         WHERE harness = 'codex' AND host IN {hosts:Array(String)} AND ts >= parseDateTime64BestEffort({since:String}, 3)
           AND session_id NOT IN {ids:Array(String)} AND position(line, '"session_meta"') > 0
           AND JSONExtractString(line, 'type') = 'session_meta'
           AND (JSONExtractString(line, 'payload', 'id') IN {ids:Array(String)}
                OR JSONExtractString(line, 'payload', 'forked_from_id') IN {ids:Array(String)})`,
        {
          params: {
            ids: params.ids,
            hosts: arrayParam(unique(codex.map((file) => file.host))),
            since: codex.map((file) => file.firstTs).sort()[0] ?? '1970-01-01',
          },
        },
      )
    : { rows: [] }
  /**
   * The other direction: the sources that the Codex files of the set copied. A `session_meta` line names its session in `payload.id`, and a fork names its source in `forked_from_id`.
   * - A subagent file also holds the `session_meta` line of its parent. Parents stay (spec M6), so the parents of the set are not copies.
   */
  const sources = codex.length
    ? await db.query(
        `SELECT groupUniqArrayArrayIf([JSONExtractString(line, 'payload', 'id'), JSONExtractString(line, 'payload', 'forked_from_id')],
                  position(line, '"session_meta"') > 0 AND JSONExtractString(line, 'type') = 'session_meta') AS sources,
                groupUniqArrayArray([parent_session_id, parent_agent_id]) AS parents
         FROM idb.raw_lines WHERE harness = 'codex' AND session_id IN {ids:Array(String)}`,
        { params: { ids: params.ids } },
      )
    : { rows: [] }
  const inSet = new Set(ids)
  const parents = new Set((sources.rows[0]?.parents as string[] | undefined) ?? [])
  const kinds = new Map<string, CopyKind>()
  for (const id of (sources.rows[0]?.sources as string[] | undefined) ?? [])
    if (!inSet.has(id) && !parents.has(id)) kinds.set(id, CopyKind.CodexSource)
  for (const row of forks.rows) kinds.set(text(row, 'session_id'), CopyKind.CodexFork)
  for (const row of resumed.rows)
    if (!kinds.has(text(row, 'session_id'))) kinds.set(text(row, 'session_id'), CopyKind.Resumed)
  kinds.delete('')
  return kinds
}

/** Ask threads whose messages name an ID of the set, also deleted threads: their rows still hold the text. */
async function findThreads(db: ClickHouseClient, ids: readonly string[], account: string) {
  const needles = ids.filter((id) => id.length >= MIN_THREAD_ID_MATCH)
  if (needles.length === 0) return []
  const { rows } = await db.query(
    `SELECT thread_id, argMax(title, updated_at) AS title, argMax(owner, updated_at) AS owner, argMax(scope, updated_at) AS scope
     FROM ai.threads
     WHERE thread_id IN (SELECT DISTINCT thread_id FROM ai.messages WHERE arrayExists(id -> position(content, id) > 0, {ids:Array(String)}))
     GROUP BY thread_id ORDER BY thread_id`,
    { params: { ids: arrayParam(needles) } },
  )
  return rows.map((row) => ({
    threadId: text(row, 'thread_id'),
    title: text(row, 'scope') === ThreadScope.Private && text(row, 'owner') !== account ? '' : text(row, 'title'),
  }))
}

/** The plan of a delete: the set, its counts and files, and the copies and Ask threads that the owner can add. */
export async function planDelete(db: ClickHouseClient, sessionId: string, account: string): Promise<DeletePlan> {
  const ids = await descendants(db, [sessionId])
  const files = await sessionFiles(db, ids)
  const inSet = new Set(ids)
  const copies: DeletePlan['copies'] = []
  for (const [copyId, kind] of await findCopies(db, ids, files)) {
    const copyFiles = await sessionFiles(db, [copyId])
    copies.push({
      sessionId: copyId,
      kind,
      title: '',
      started: copyFiles.map((file) => file.firstTs).sort()[0] ?? '',
      lines: copyFiles.reduce((sum, file) => sum + file.lines, 0),
      ids: (await descendants(db, [copyId])).filter((id) => !inSet.has(id)),
    })
  }
  const all = unique([...ids, ...copies.flatMap((copy) => copy.ids)])
  const params = {
    ids: arrayParam(ids),
    all: arrayParam(all),
    copies: arrayParam(copies.map((copy) => copy.sessionId)),
  }
  const [counts, titles, links, continued] = await Promise.all([
    db.query(
      `SELECT (SELECT count() FROM ai.notes FINAL WHERE session_id IN {ids:Array(String)}) AS notes,
         (SELECT count() FROM ai.tag_links FINAL WHERE session_id IN {ids:Array(String)}) AS tags,
         (SELECT count() FROM idb.media FINAL WHERE session_id IN {ids:Array(String)})
           + (SELECT count() FROM idb.attachments FINAL WHERE session_id IN {ids:Array(String)}) AS media`,
      { params },
    ),
    copies.length
      ? db.query(
          `SELECT session_id, meta_title FROM idb.session_meta_preferred WHERE session_id IN {copies:Array(String)}`,
          { params },
        )
      : Promise.resolve({ rows: [] as QueryRow[] }),
    db.query(
      `SELECT child_id, groupUniqArray(parent_id) AS parents FROM idb.links
       WHERE child_id IN {all:Array(String)} AND parent_id NOT IN {ids:Array(String)}
         AND child_id NOT IN {copies:Array(String)} AND child_id != {start:String}
       GROUP BY child_id`,
      { params: { ...params, start: sessionId } },
    ),
    db.query(
      `SELECT DISTINCT parent_id FROM idb.links
       WHERE kind = 'continuation' AND child_id IN {ids:Array(String)} AND parent_id NOT IN {ids:Array(String)}`,
      { params },
    ),
  ])
  const title = new Map(titles.rows.map((row) => [text(row, 'session_id'), text(row, 'meta_title')]))
  const count = counts.rows[0] ?? {}
  return {
    sessionId,
    ids,
    lines: files.reduce((sum, file) => sum + file.lines, 0),
    notes: Number(count.notes ?? 0),
    tags: Number(count.tags ?? 0),
    media: Number(count.media ?? 0),
    files: storedFiles(files),
    copies: copies.map((copy) => ({ ...copy, title: title.get(copy.sessionId) ?? '' })),
    threads: await findThreads(db, all, account),
    continuedFrom: continued.rows
      .map((row) => text(row, 'parent_id'))
      .filter((id) => id && !copies.some((copy) => copy.sessionId === id)),
    parents: Object.fromEntries(
      links.rows.map((row) => [text(row, 'child_id'), (row.parents as string[] | undefined) ?? []]),
    ),
  }
}

function storedFiles(files: readonly SessionFile[]): StoredFile[] {
  const seen = new Map(files.map((file) => [`${file.host}\n${file.fileKey}`, { host: file.host, path: file.fileKey }]))
  return [...seen.values()].sort((a, b) => a.host.localeCompare(b.host) || a.path.localeCompare(b.path))
}

/**
 * The tombstone rows: one for each (session, host, file key).
 * - A file key is kept only when every stored line of the file belongs to the set. A resumed file that also holds a session that stays keeps `''`, so the collector still sends that session.
 */
async function tombstones(db: ClickHouseClient, scope: DeleteScope, files: readonly SessionFile[], now: number) {
  const { ids } = scope
  const keys = unique(files.map((file) => file.fileKey))
  const owned = new Set<string>()
  if (keys.length) {
    const { rows } = await db.query(
      `SELECT host, file_key FROM idb.raw_lines WHERE file_key IN {keys:Array(String)}
       GROUP BY host, file_key HAVING countIf(session_id NOT IN {ids:Array(String)}) = 0`,
      { params: { keys: arrayParam(keys), ids: arrayParam(ids) } },
    )
    for (const row of rows) owned.add(`${text(row, 'host')}\n${text(row, 'file_key')}`)
  }
  const deletedAt = new Date(now).toISOString()
  const secondPassAt = new Date(now + SECOND_PASS_DELAY_MS).toISOString()
  const rows = files.map((file) => ({
    session_id: file.sessionId,
    host: file.host,
    file_key: owned.has(`${file.host}\n${file.fileKey}`) ? file.fileKey : '',
  }))
  const withFiles = new Set(files.map((file) => file.sessionId))
  for (const id of ids) if (!withFiles.has(id)) rows.push({ session_id: id, host: '', file_key: '' })
  return rows.map((row) => ({ ...row, thread_ids: scope.threads, deleted_at: deletedAt, second_pass_at: secondPassAt }))
}

/** The tables of one pass, in order: `idb.raw_lines` first, then the derived `idb` tables, then `ai`, then `otel`. */
export function deleteStatements(scope: DeleteScope & { blobs: readonly string[]; runs: readonly string[] }) {
  const ids = { ids: arrayParam(scope.ids) }
  const bySession = 'session_id IN {ids:Array(String)}'
  const statements: DeleteStatement[] = [
    { table: 'idb.raw_lines', where: bySession, params: ids },
    ...[
      'idb.parts',
      'idb.usage',
      'idb.agents',
      'idb.session_meta',
      'idb.hook_runs',
      'idb.media',
      'idb.attachments',
    ].map((table) => ({ table, where: bySession, params: ids })),
    {
      table: 'idb.links',
      where: 'child_id IN {ids:Array(String)} OR parent_id IN {ids:Array(String)} OR root_id IN {ids:Array(String)}',
      params: ids,
    },
    {
      table: 'idb.workflow_events',
      where: 'workflow_id IN {ids:Array(String)} OR root_session_id IN {ids:Array(String)}',
      params: ids,
    },
  ]
  if (scope.blobs.length)
    statements.push({
      table: 'idb.blobs',
      where: 'sha256 IN {blobs:Array(String)}',
      params: { blobs: arrayParam(scope.blobs) },
    })
  const threads = { ...ids, threads: arrayParam(scope.threads) }
  /** Ask also writes `thread_id` on the notes and tags that it puts on other sessions (`tools.ts`). Those rows stay: only the rows of the thread itself go. */
  const bySessionOrThread =
    "session_id IN {ids:Array(String)} OR (thread_id IN {threads:Array(String)} AND session_id = '')"
  statements.push(
    { table: 'ai.notes', where: bySessionOrThread, params: threads },
    { table: 'ai.tag_links', where: bySessionOrThread, params: threads },
    {
      table: 'ai.calls',
      where:
        "(subject_kind = 'session' AND subject_id IN {ids:Array(String)}) OR (subject_kind = 'thread' AND subject_id IN {threads:Array(String)})",
      params: threads,
    },
  )
  if (scope.threads.length)
    for (const table of ['ai.threads', 'ai.messages', 'ai.stream_runs'])
      statements.push({ table, where: 'thread_id IN {threads:Array(String)}', params: threads })
  if (scope.runs.length)
    statements.push({
      table: 'ai.stream_chunks',
      where: 'run_id IN {runs:Array(String)}',
      params: { runs: arrayParam(scope.runs) },
    })
  statements.push({
    table: 'otel.otel_logs',
    where:
      "LogAttributes['session.id'] IN {ids:Array(String)} OR LogAttributes['conversation.id'] IN {ids:Array(String)} OR LogAttributes['agent_id'] IN {ids:Array(String)}",
    params: ids,
  })
  return statements
}

/** The tables with an unfinished delete of this route ({@link ROUTE_MARK}). A pass starts no new delete on them. */
async function busyTables(db: ClickHouseClient, tables: readonly string[]): Promise<Set<string>> {
  const { rows } = await db.query(
    `SELECT DISTINCT concat(database, '.', table) AS name FROM system.mutations
     WHERE is_done = 0 AND concat(database, '.', table) IN {tables:Array(String)} AND position(command, {mark:String}) > 0`,
    { params: { tables: arrayParam(tables), mark: ROUTE_TAG } },
  )
  return new Set(rows.map((row) => text(row, 'name')))
}

/**
 * One delete pass over every table of the scope. A timeout or a failure on one table does not stop the next table.
 * - The blob hashes and the stream run IDs are read first: the pass deletes the rows that name them.
 * - A table with an unfinished delete of this route is skipped. When that read fails, the pass starts no delete.
 */
export async function runDeletes(
  db: ClickHouseClient,
  scope: DeleteScope,
  log: Pick<Console, 'error'>,
): Promise<{ running: string[]; skipped: string[]; failed: string[] }> {
  const params = { ids: arrayParam(scope.ids), threads: arrayParam(scope.threads) }
  const [blobs, runs] = await Promise.all([
    db.query(
      `SELECT DISTINCT sha256 FROM idb.attachments WHERE session_id IN {ids:Array(String)} AND sha256 != ''
         AND sha256 NOT IN (SELECT sha256 FROM idb.attachments WHERE session_id NOT IN {ids:Array(String)})`,
      { params },
    ),
    scope.threads.length
      ? db.query(`SELECT DISTINCT run_id FROM ai.stream_runs WHERE thread_id IN {threads:Array(String)}`, { params })
      : Promise.resolve({ rows: [] as QueryRow[] }),
  ])
  const statements = deleteStatements({
    ...scope,
    blobs: blobs.rows.map((row) => text(row, 'sha256')),
    runs: runs.rows.map((row) => text(row, 'run_id')),
  })
  const tables = statements.map((statement) => statement.table)
  let busy: Set<string>
  try {
    busy = await busyTables(db, tables)
  } catch (error) {
    log.error(
      'Session delete: cannot read system.mutations. No delete started.',
      error instanceof Error ? error.message : error,
    )
    return { running: [], skipped: [], failed: tables }
  }
  const running: string[] = []
  const skipped: string[] = []
  const failed: string[] = []
  for (const statement of statements) {
    const outcome = busy.has(statement.table) ? StatementOutcome.Skipped : await runStatement(db, statement, log)
    if (outcome === StatementOutcome.Running) running.push(statement.table)
    if (outcome === StatementOutcome.Skipped) skipped.push(statement.table)
    if (outcome === StatementOutcome.Failed) failed.push(statement.table)
  }
  if (running.length === 0) return { running, skipped, failed }
  try {
    return { running: [...(await busyTables(db, running))].sort(), skipped, failed }
  } catch {
    return { running, skipped, failed }
  }
}

async function runStatement(db: ClickHouseClient, statement: DeleteStatement, log: Pick<Console, 'error'>) {
  try {
    await db.command(
      `ALTER TABLE ${statement.table} DELETE WHERE ${ROUTE_MARK} AND (${statement.where}) SETTINGS mutations_sync = 2`,
      {
        params: statement.params,
        timeoutMs: MUTATION_TIMEOUT_MS,
      },
    )
    return StatementOutcome.Done
  } catch (error) {
    if (error instanceof ClickHouseError && error.code !== undefined && MISSING_CODES.has(error.code))
      return StatementOutcome.Missing
    if (error instanceof ClickHouseError && error.failure === DatabaseFailure.NoAnswer) return StatementOutcome.Running
    log.error(`Session delete: ${statement.table} failed.`, error instanceof Error ? error.message : error)
    return StatementOutcome.Failed
  }
}

/**
 * The delete route: read the set and the chosen copies, write the tombstones, then run the first pass.
 * - A copy or a thread that the plan does not list is refused, so a request cannot widen the delete.
 */
export async function deleteSession(
  db: ClickHouseClient,
  sessionId: string,
  input: DeleteRequest,
  account: string,
  log: Pick<Console, 'error'>,
  now = Date.now(),
): Promise<DeleteResult> {
  const plan = await planDelete(db, sessionId, account)
  const copies = new Map(plan.copies.map((copy) => [copy.sessionId, copy]))
  const threads = new Set(plan.threads.map((thread) => thread.threadId))
  const unknown = [...input.copies.filter((id) => !copies.has(id)), ...input.threads.filter((id) => !threads.has(id))]
  if (unknown.length)
    throw new RequestError(
      'The copies of this session changed. Close the dialog and open it again.',
      HttpStatus.Conflict,
    )
  const scope = {
    ids: unique([...plan.ids, ...input.copies.flatMap((id) => copies.get(id)?.ids ?? [])]),
    threads: unique(input.threads),
  }
  const files = await sessionFiles(db, scope.ids)
  const rows = await tombstones(db, scope, files, now)
  await db.command(
    `INSERT INTO idb.deleted_sessions (session_id, host, file_key, thread_ids, deleted_at, second_pass_at) FORMAT JSONEachRow\n${rows
      .map((row) => JSON.stringify(row))
      .join('\n')}\n`,
  )
  const outcome = await runDeletes(db, scope, log)
  return { sessions: scope.ids.length, threads: scope.threads.length, files: storedFiles(files), ...outcome }
}

/**
 * The second pass of each delete whose `second_pass_at` has passed. The app runs it at start and once a minute (`explorer/lib/app.mjs`).
 * - The rows are done only when no table is running, skipped or failed. Else `not_done` keeps those tables, and the pass runs again:
 *   a minute later for the first `maxTries` runs, then once an hour ({@link SLOW_RETRY_MS}). A delete never stops with its rows left.
 * - Each run writes the rows again with the next `second_pass_tries` (`ReplacingMergeTree(updated_at)`). The column is `UInt8`, so the count stops at 255.
 * Returns the number of sessions of the pass.
 */
export async function runSecondPasses(
  db: ClickHouseClient,
  log: Pick<Console, 'error'>,
  maxTries = SECOND_PASS_TRIES,
): Promise<number> {
  const { rows } = await db.query(
    `SELECT session_id, host, file_key, thread_ids, deleted_at, second_pass_at, second_pass_tries
     FROM idb.deleted_sessions FINAL WHERE second_pass_done = 0 AND second_pass_at <= now64(3)`,
  )
  const ids = unique(rows.map((row) => text(row, 'session_id')))
  if (ids.length === 0) return 0
  const threads = unique(rows.flatMap((row) => (row.thread_ids as string[] | undefined) ?? []))
  const { running, skipped, failed } = await runDeletes(db, { ids, threads }, log)
  const notDone = unique([...running, ...skipped, ...failed]).sort()
  const now = Date.now()
  const next = rows.map((row) => {
    const tries = Math.min(Number(row.second_pass_tries ?? 0) + 1, 255)
    const slow = notDone.length > 0 && tries >= maxTries
    return {
      ...row,
      second_pass_at: slow ? new Date(now + SLOW_RETRY_MS).toISOString() : row.second_pass_at,
      second_pass_tries: tries,
      second_pass_done: notDone.length === 0 ? 1 : 0,
      not_done: notDone,
      updated_at: new Date(now).toISOString(),
    }
  })
  if (notDone.length && next.some((row) => row.second_pass_tries >= maxTries))
    log.error(`Session delete: the second pass is still not done in ${notDone.join(', ')}. It runs again in 1 hour.`)
  await db.command(
    `INSERT INTO idb.deleted_sessions (session_id, host, file_key, thread_ids, deleted_at, second_pass_at, second_pass_tries, second_pass_done, not_done, updated_at) FORMAT JSONEachRow\n${next
      .map((row) => JSON.stringify(row))
      .join('\n')}\n`,
  )
  return ids.length
}

/** The `curator` client, or a 503 when the install has no `IDB_CURATOR_PASSWORD`. */
export function curatorClient(config: Pick<ServerConfig, 'clickhouseUrl' | 'curatorPassword'>): ClickHouseClient {
  if (!config.curatorPassword)
    throw new RequestError(
      'Session delete is not set up on this install. Run ./intellagents up to add its database password.',
      HttpStatus.ServiceUnavailable,
    )
  return createClickHouseClient({
    url: config.clickhouseUrl,
    user: DatabaseUser.Curator,
    password: config.curatorPassword,
  })
}

let secondPassRunning = false

/** The timer job of the app: run the due second passes once. A run that is still busy skips this tick. Exported by the server module. */
export async function runDueDeletes(
  config: Pick<ServerConfig, 'clickhouseUrl' | 'curatorPassword'>,
  log: Pick<Console, 'error'>,
): Promise<void> {
  if (secondPassRunning || !config.curatorPassword) return
  secondPassRunning = true
  try {
    await runSecondPasses(curatorClient(config), log)
  } catch (error) {
    log.error(
      'Session delete: the second pass failed. It runs again in 1 minute.',
      error instanceof Error ? error.message : error,
    )
  } finally {
    secondPassRunning = false
  }
}

/** The deleted sessions whose rows stay in some tables (`not_done`), for the line in Settings. Empty when there are none or the read fails. */
async function unfinishedDeletes(curator: () => ClickHouseClient, log: Pick<Console, 'error'>) {
  try {
    const { rows } = await curator().query(
      `SELECT uniqExact(session_id) AS sessions, arraySort(groupUniqArrayArray(not_done)) AS tables
       FROM idb.deleted_sessions FINAL WHERE second_pass_done = 0 AND notEmpty(not_done)`,
    )
    const sessions = Number(rows[0]?.sessions ?? 0)
    return sessions ? { unfinished: { sessions, tables: (rows[0]?.tables as string[] | undefined) ?? [] } } : {}
  } catch (error) {
    log.error('Session delete: cannot read the unfinished deletes.', error instanceof Error ? error.message : error)
    return {}
  }
}

/**
 * Routes {@link SESSION_DELETE_PATH}. Returns false for another path.
 * - `GET` the path: `{ canDelete }` for the signed-in account, and `unfinished` for an owner when a delete is not done.
 * - `GET` and `POST` the path with a session ID: owner only (403). `POST` needs the typed word {@link DELETE_WORD} (400).
 */
export async function handleSessionDelete(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown; log: Pick<Console, 'error'> },
  curator: () => ClickHouseClient,
): Promise<boolean> {
  if (ctx.pathname !== SESSION_DELETE_PATH && !ctx.pathname.startsWith(`${SESSION_DELETE_PATH}/`)) return false
  const account = accountId(req)
  if (ctx.pathname === SESSION_DELETE_PATH) {
    if (ctx.method !== HttpMethod.Get)
      throw new RequestError('Use GET for the delete access.', HttpStatus.MethodNotAllowed)
    const owner = isInstallOwner(req)
    jsonResponse(res, { canDelete: owner, ...(owner ? await unfinishedDeletes(curator, ctx.log) : {}) })
    return true
  }
  if (!isInstallOwner(req)) throw new RequestError('Only an owner account can delete a session.', HttpStatus.Forbidden)
  let sessionId: string
  try {
    sessionId = decodeURIComponent(ctx.pathname.slice(SESSION_DELETE_PATH.length + 1))
  } catch {
    throw new RequestError('The session ID is not a valid URL value.')
  }
  if (!sessionId || sessionId.includes('/')) throw new RequestError('Give one session ID.', HttpStatus.NotFound)
  if (ctx.method === HttpMethod.Get) {
    jsonResponse(res, await planDelete(curator(), sessionId, account))
    return true
  }
  if (ctx.method !== HttpMethod.Post)
    throw new RequestError('Use GET for the plan or POST to delete.', HttpStatus.MethodNotAllowed)
  const input = deleteRequestSchema.parse(ctx.body)
  if (input.confirm.trim() !== DELETE_WORD)
    throw new RequestError(`Type ${DELETE_WORD} to confirm. A delete cannot be undone.`)
  jsonResponse(res, await deleteSession(curator(), sessionId, input, account, ctx.log))
  return true
}
