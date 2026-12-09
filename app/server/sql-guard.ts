import { z } from 'zod'
import { SqlKind } from '../shared/contract'
import { ClickHouseError, type ClickHouseClient } from './clickhouse'
import { HttpStatus } from './constants'

const normalizedRowSchema = z.object({ sql: z.string() })
const outsideFunctions = new Set(
  [
    'url',
    'urlCluster',
    's3',
    's3Cluster',
    'gcs',
    'azureBlobStorage',
    'hdfs',
    'remote',
    'remoteSecure',
    'cluster',
    'clusterAllReplicas',
    'mysql',
    'postgresql',
    'mongodb',
    'redis',
    'jdbc',
    'odbc',
    'sqlite',
    'file',
    'executable',
    'input',
    'deltaLake',
    'iceberg',
    'hudi',
  ].map((name) => name.toLowerCase()),
)
const outsideEngines = new Set(
  [
    'Buffer',
    'Distributed',
    'Alias',
    'URL',
    'S3',
    'S3Queue',
    'AzureQueue',
    'HDFS',
    'Kafka',
    'RabbitMQ',
    'NATS',
    'MySQL',
    'PostgreSQL',
    'MaterializedPostgreSQL',
    'MongoDB',
    'Redis',
    'JDBC',
    'ODBC',
    'SQLite',
    'Remote',
    'File',
    'Executable',
    'ExecutablePool',
    'Dictionary',
    'DeltaLake',
    'Iceberg',
    'Hudi',
  ].map((name) => name.toLowerCase()),
)

/**
 * The Ask tables that hold the text of threads. A thread can be private to one account (`shared/threads.ts`), and the database users `reader` and `agent` can read every table, so no SQL from Ask or from a person may name them.
 * - `ai.calls` (the AI call log) names accounts and Ask threads, so it has the same rule.
 * <agent>The store reads them with its own client (`store.ts`, `chat-streams.ts`), never through this guard. The SQL page has the same rule in `explorer/lib/app.mjs` `runAdHoc`. A ClickHouse user with no grant on these tables would close this without a text check: that needs the owner's approval in production.</agent>
 */
const threadTables = new Set(['threads', 'messages', 'stream_runs', 'stream_chunks', 'calls'])
/**
 * Table functions that read a table by its database name or by a pattern, so they can reach {@link threadTables} without naming them.
 * - Only a quoted database name other than ai passes: a bare name can be a `WITH` alias (`WITH 'ai' AS d … merge(d, …)`), and an expression can build "ai" (`'a' || 'i'`).
 */
const databaseFunctions = new Set(['merge', 'loop', 'mergetreeindex', 'mergetreeprojection'])
/**
 * The `ai` tables of the project settings (spec settings-onboarding M3). Ask may read them. A statement that names one and does more than read is refused.
 * - `ai.projects` is the source of the row filters of hidden projects (`stack/clickhouse/users.d/idb.xml`), so Ask must not change it.
 * - A REVOKE on the `agent` user does not work: the server writes `ai.projects` as `agent` (`projects.ts`).
 * <agent>
 * - `ai.project_summaries` is in `stack/sql/101-ai-jobs.sql` (M5). Milestone M4 adds `idb.discovered`.
 * - Each new table that holds project data needs a row filter for `reader` and `agent` in `idb.xml`, and a case in `tests/test_hidden_projects.py`.
 * </agent>
 */
const projectSettingsTables = new Set(['projects', 'project_summaries'])
const projectSettingsRefusal =
  'Ask can read ai.projects and ai.project_summaries, but SQL cannot change them. The owner changes project settings on the Projects page and in Settings.'
/**
 * The databases of the stored data. A statement that changes data and names one of them as a whole is refused (`TRUNCATE DATABASE ai`, `RENAME DATABASE ai`, `TRUNCATE ALL TABLES FROM ai`).
 * - Such a statement could empty or move `ai.projects`, the source of the row filters of hidden projects, with no table name for {@link projectSettingsTables} to find.
 */
const storeDatabases = new Set(['ai', 'idb', 'otel'])
const storeDatabaseRefusal =
  'SQL that changes data cannot name the ai, idb or otel database as a whole. Name one table in a database outside them.'
/**
 * Refused because the copy reads the data parts of the source table directly, with no row filter of hidden projects (spec settings-onboarding M3).
 * - `CREATE TABLE … CLONE AS`, and `ATTACH`, `REPLACE` or `MOVE PARTITION` with `FROM` or `TO TABLE`.
 * - `INSERT … SELECT` and `CREATE TABLE … AS SELECT` read through the row filters, so they stay allowed.
 */
const partCopyRefusal =
  'SQL cannot copy the data parts of a table (CLONE AS, or a partition with FROM or TO TABLE). Use INSERT INTO … SELECT to copy rows.'
const threadRefusal =
  'Ask threads can be private to one account. SQL cannot use ai.threads, ai.messages, ai.stream_runs, ai.stream_chunks or ai.calls.'
const databaseFunctionRefusal = `${threadRefusal} Give merge, loop, mergeTreeIndex and mergeTreeProjection a quoted database name other than ai, for example merge('idb', '^parts$').`

export interface SqlClassification {
  kind: SqlKind
  reason: string
}

/** Retains quoted names for target and engine checks. Strings remain separate tokens. */
function tokens(sql: string): string[] {
  return sql.match(/'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|[\p{L}_][\p{L}\p{N}_$]*|[^\s]/gu) ?? []
}

function identifier(token: string | undefined): string | undefined {
  if (token === undefined) return undefined
  if (/^[`"]/.test(token)) return token.slice(1, -1).replace(/\\(.)/g, '$1')
  return /^[\p{L}_][\p{L}\p{N}_$]*$/u.test(token) ? token : undefined
}

function target(parts: string[], start: number): { database: string; end: number } | undefined {
  const database = identifier(parts[start])
  if (database === undefined || parts[start + 1] !== '.' || identifier(parts[start + 2]) === undefined) return undefined
  return { database, end: start + 3 }
}

function onlyColumnAdditions(parts: string[]): boolean {
  let depth = 0
  let start = 0
  for (let index = 0; index <= parts.length; index += 1) {
    const part = parts[index]
    if (part === '(' || part === '[') depth += 1
    if (part === ')' || part === ']') depth -= 1
    if (index === parts.length || (part === ',' && depth === 0)) {
      const actionParts = parts.slice(start, index)
      if (actionParts[0] === '(' && actionParts.at(-1) === ')') {
        actionParts.shift()
        actionParts.pop()
      }
      const action = actionParts[0]?.toUpperCase()
      if (
        (action !== 'ADD' && action !== 'COMMENT') ||
        actionParts[1]?.toUpperCase() !== 'COLUMN' ||
        identifier(actionParts[2]) === undefined
      )
        return false
      start = index + 1
    }
  }
  return depth === 0
}

/** The formatter drops INSERT data. Check the original text for a statement after its delimiter. */
function hasExtraStatement(sql: string): boolean {
  let ended = false
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]
    if (character === undefined || /\s/.test(character)) continue
    if (sql.startsWith('--', index) || character === '#') {
      while (index < sql.length && sql[index] !== '\n' && sql[index] !== '\r') index += 1
      continue
    }
    if (sql.startsWith('/*', index)) {
      let depth = 1
      for (index += 2; index < sql.length && depth > 0; index += 1) {
        if (sql.startsWith('/*', index)) {
          depth += 1
          index += 1
        } else if (sql.startsWith('*/', index)) {
          depth -= 1
          index += 1
        }
      }
      index -= 1
      continue
    }
    if (ended) return true
    if (character === ';') ended = true
    if (character === "'" || character === '`' || character === '"') {
      for (index += 1; index < sql.length; index += 1) {
        if (sql[index] === '\\') index += 1
        else if (sql[index] === character) break
      }
    }
  }
  return false
}

/** ClickHouse removes comments before this pass, so comment markers inside strings stay harmless. */
export function maskQuotedText(sql: string): string {
  let result = ''
  for (let i = 0; i < sql.length; i += 1) {
    const quote = sql[i]
    if (quote !== "'" && quote !== '`') {
      result += quote
      continue
    }
    result += ' '
    for (i += 1; i < sql.length; i += 1) {
      if (sql[i] === '\\') i += 1
      else if (sql[i] === quote) break
    }
  }
  return result
}

/** True when the tokens name `ai.<table>` for a table of `tables`. Quoted strings are separate tokens and never match. */
function namesAiTable(parts: string[], tables: ReadonlySet<string>): boolean {
  return parts.some(
    (part, index) =>
      identifier(part)?.toLowerCase() === 'ai' &&
      parts[index + 1] === '.' &&
      tables.has(identifier(parts[index + 2])?.toLowerCase() ?? ''),
  )
}

/** True when a token names a database of {@link storeDatabases} with no table: the token has no `.` before or after it. */
function namesStoreDatabase(parts: string[]): boolean {
  return parts.some(
    (part, index) =>
      storeDatabases.has(identifier(part)?.toLowerCase() ?? '') && parts[index - 1] !== '.' && parts[index + 1] !== '.',
  )
}

/**
 * True for a `CLONE AS` or a partition copy ({@link partCopyRefusal}). `upper` holds the tokens in upper case.
 * - Each check looks at every token, not at the first one: `CREATE OR REPLACE TABLE … CLONE AS` and `REPLACE TABLE … CLONE AS` copy parts too.
 * - The caller runs it only for a statement that is not a read, so a column named `clone` in a write is refused too.
 */
function copiesDataParts(upper: string[]): boolean {
  if (upper.some((part, index) => part === 'CLONE' && upper[index + 1] === 'AS')) return true
  if (!upper.includes('ALTER') || !upper.some((part) => part === 'PARTITION' || part === 'PART')) return false
  return upper.some((part, index) => part === 'FROM' || (part === 'TO' && upper[index + 1] === 'TABLE'))
}

/** Refuses a statement that names a table of {@link threadTables} in `ai`, or can reach `ai` through a table function of {@link databaseFunctions}. Quoted strings are separate tokens and never match. */
function threadAccess(parts: string[]): SqlClassification | null {
  if (namesAiTable(parts, threadTables)) return { kind: SqlKind.Refused, reason: threadRefusal }
  for (const [index, part] of parts.entries()) {
    const name = identifier(part)?.toLowerCase()
    if (name && parts[index + 1] === '(' && databaseFunctions.has(name)) {
      const first = parts[index + 2]
      const database = first?.startsWith("'") && parts[index + 3] === ',' ? first.slice(1, -1) : undefined
      if (database === undefined || database.toLowerCase() === 'ai')
        return { kind: SqlKind.Refused, reason: databaseFunctionRefusal }
    }
  }
  return null
}

function outsideAccess(parts: string[]): SqlClassification | null {
  for (const [index, part] of parts.entries()) {
    const name = identifier(part)
    if (name && parts[index + 1] === '(' && outsideFunctions.has(name.toLowerCase()))
      return { kind: SqlKind.Refused, reason: `The ${name} table function can access outside data and is not allowed.` }
    if (part.toUpperCase() === 'ENGINE') {
      const engine = parts[index + (parts[index + 1] === '=' ? 2 : 1)]
      const engineName = engine?.startsWith("'") ? engine.slice(1, -1) : identifier(engine)
      if (engineName && outsideEngines.has(engineName.toLowerCase()))
        return {
          kind: SqlKind.Refused,
          reason: `The ${engineName} engine can forward data or access outside data and is not allowed.`,
        }
    }
  }
  return null
}

export async function classify(
  sql: string,
  reader: Pick<ClickHouseClient, 'query'>,
  signal?: AbortSignal,
): Promise<SqlClassification> {
  let normalized: string
  try {
    const escaped = sql.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    const result = await reader.query(`SELECT formatQuerySingleLine('${escaped}') AS sql`, {
      settings: { max_query_size: '16777216' },
      signal,
    })
    normalized = normalizedRowSchema.parse(result.rows[0]).sql
  } catch (error) {
    if (error instanceof ClickHouseError && error.status === HttpStatus.BadRequest)
      return { kind: SqlKind.Refused, reason: 'ClickHouse could not parse this SQL statement.' }
    throw error
  }
  const text = maskQuotedText(normalized).trim()
  if (/;\s*\S/.test(text) || (/^INSERT\b/i.test(text) && hasExtraStatement(sql)))
    return { kind: SqlKind.Refused, reason: 'Run one SQL statement at a time.' }
  if (/\b(?:MATERIALIZED|WINDOW|LIVE)\s+VIEW\b/i.test(text))
    return { kind: SqlKind.Refused, reason: 'Materialized, window, and live views are not allowed.' }
  if (/^CREATE\s+(?:OR\s+REPLACE\s+)?DICTIONARY\b/i.test(text))
    return { kind: SqlKind.Refused, reason: 'Creating a dictionary is not allowed.' }
  if (/^INSERT\s+INTO\s+FUNCTION\b/i.test(text))
    return { kind: SqlKind.Refused, reason: 'Inserting into a table function is not allowed.' }
  if (/^(?:SYSTEM|KILL|GRANT|REVOKE|SET|ATTACH|BACKUP|RESTORE|UNDROP|USE)\b/i.test(text))
    return { kind: SqlKind.Refused, reason: 'Administrative SQL statements are not allowed.' }

  const parts = tokens(normalized)
  /** The formatter drops INSERT data, so the original text is scanned as well; a false match only refuses more. */
  const outside = outsideAccess(parts) ?? outsideAccess(tokens(sql))
  if (outside) return outside
  /**
   * Every statement, DESCRIBE, SHOW and EXPLAIN included. Only the formatted text: the formatter removes comments, so a comment that names a thread table is not refused.
   * <agent>Never exempt a statement kind: ClickHouse evaluates scalar subqueries during analysis, so `DESCRIBE (SELECT throwIf(1, (SELECT … FROM ai.messages)))` leaks thread text through an error or a type size (security review, 2026-11-19).</agent>
   */
  const thread = threadAccess(parts)
  if (thread) return thread
  if (/^(?:SELECT|WITH|SHOW|DESCRIBE|EXPLAIN)\b/i.test(text))
    return { kind: SqlKind.Read, reason: 'This statement reads data.' }
  if (namesAiTable(parts, projectSettingsTables)) return { kind: SqlKind.Refused, reason: projectSettingsRefusal }
  if (namesStoreDatabase(parts)) return { kind: SqlKind.Refused, reason: storeDatabaseRefusal }
  const upper = parts.map((part) => part.toUpperCase())
  if (copiesDataParts(upper)) return { kind: SqlKind.Refused, reason: partCopyRefusal }
  if (/^CREATE\s+DATABASE\b/i.test(text)) return { kind: SqlKind.Write, reason: 'Creating a database is allowed.' }

  if (parts.at(-1) === ';') {
    parts.pop()
    upper.pop()
  }
  let destination: ReturnType<typeof target>
  if (upper[0] === 'CREATE' && (upper[1] === 'TABLE' || upper[1] === 'VIEW')) {
    destination = target(parts, upper.slice(2, 5).join(' ') === 'IF NOT EXISTS' ? 5 : 2)
    if (destination && destination.database !== 'ai')
      return { kind: SqlKind.Write, reason: 'Creating a table or view in a named database outside ai is allowed.' }
  }
  if (upper[0] === 'INSERT' && upper[1] === 'INTO') {
    destination = target(parts, upper[2] === 'TABLE' ? 3 : 2)
    if (destination && destination.database !== 'ai')
      return { kind: SqlKind.Write, reason: 'Adding rows to a named database outside ai is allowed.' }
  }
  if (upper[0] === 'ALTER' && upper[1] === 'TABLE') {
    destination = target(parts, 2)
    if (destination && destination.database !== 'ai' && onlyColumnAdditions(parts.slice(destination.end)))
      return {
        kind: SqlKind.Write,
        reason: 'Only column additions or column comments outside ai are allowed without approval.',
      }
  }
  return {
    kind: SqlKind.Destructive,
    reason: 'This statement needs approval because it is outside the allowed automatic changes.',
  }
}
