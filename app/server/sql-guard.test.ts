import { beforeAll, describe, expect, it, vi } from 'vitest'
import { SqlKind } from '../shared/contract'
import { createClickHouseClient, ClickHouseError } from './clickhouse'
import { DatabaseUser, HttpStatus } from './constants'
import { classify, maskQuotedText } from './sql-guard'
import { FakeDatabase } from './test-support'

const cases: [string, SqlKind][] = [
  ['SELECT 1', SqlKind.Read],
  ['WITH 1 AS x SELECT x', SqlKind.Read],
  ['SHOW TABLES', SqlKind.Read],
  ['DESCRIBE TABLE ai.messages', SqlKind.Refused],
  ['DESCRIBE TABLE idb.parts', SqlKind.Read],
  ['DESCRIBE TABLE ai.notes', SqlKind.Read],
  ['SHOW TABLES FROM ai', SqlKind.Read],
  /** A scalar subquery runs during analysis, so a DESCRIBE, SHOW or EXPLAIN of a thread table could leak its text through an error or a type size. */
  ['DESCRIBE (SELECT throwIf(1, (SELECT any(content) FROM ai.messages)))', SqlKind.Refused],
  ["DESC (SELECT toFixedString('a', (SELECT length(any(title)) FROM ai.threads)))", SqlKind.Refused],
  ['SHOW TABLES FROM ai WHERE name IN (SELECT thread_id FROM ai.stream_runs)', SqlKind.Refused],
  ['EXPLAIN SELECT * FROM ai.stream_chunks', SqlKind.Refused],
  ['EXPLAIN SELECT 1', SqlKind.Read],
  /** `ai.projects` is the source of the row filters of hidden projects: Ask may read it and change nothing in it (spec settings-onboarding M3). */
  ['SELECT project, alias FROM ai.projects FINAL WHERE hidden = 1', SqlKind.Read],
  ["INSERT INTO ai.projects (project, hidden) VALUES ('storefront', 0)", SqlKind.Refused],
  ['ALTER TABLE ai.projects UPDATE hidden = 0 WHERE 1', SqlKind.Refused],
  ['ALTER TABLE `ai`.`projects` DELETE WHERE hidden = 1', SqlKind.Refused],
  ['TRUNCATE TABLE ai.projects', SqlKind.Refused],
  ['DROP TABLE ai.projects', SqlKind.Refused],
  ['RENAME TABLE ai.projects TO scratch.p', SqlKind.Refused],
  ['CREATE TABLE ai.project_summaries (project String) ENGINE = Memory', SqlKind.Refused],
  ["INSERT INTO ai.project_summaries (project, summary) VALUES ('storefront', 'x')", SqlKind.Refused],
  ["ALTER TABLE ai.project_summaries DELETE WHERE project = 'storefront'", SqlKind.Refused],
  ['SELECT project, summary FROM ai.project_summaries ORDER BY created_at DESC', SqlKind.Read],
  ['CREATE TABLE scratch.p AS SELECT * FROM ai.projects', SqlKind.Refused],
  ['INSERT INTO scratch.x SELECT project FROM ai.projects', SqlKind.Refused],
  /** A copy of data parts skips the row filters of hidden projects. A copy of rows (INSERT … SELECT) reads through them. */
  ['CREATE TABLE scratch.p CLONE AS idb.parts', SqlKind.Refused],
  ['CREATE TABLE IF NOT EXISTS scratch.r CLONE AS idb.raw_lines', SqlKind.Refused],
  ['CREATE OR REPLACE TABLE scratch.p CLONE AS idb.parts', SqlKind.Refused],
  ['REPLACE TABLE scratch.p CLONE AS idb.parts', SqlKind.Refused],
  ['/* note */ CREATE TABLE scratch.p CLONE AS idb.parts', SqlKind.Refused],
  ['-- note\nCREATE TABLE scratch.p CLONE AS idb.parts', SqlKind.Refused],
  ['(CREATE TABLE scratch.p CLONE AS idb.parts)', SqlKind.Refused],
  ['CREATE TABLE `scratch`.`p` CLONE   AS `idb`.`parts`', SqlKind.Refused],
  ['create table scratch.p clone as idb.parts', SqlKind.Refused],
  ['ALTER TABLE scratch.p ATTACH PARTITION tuple() FROM idb.parts', SqlKind.Refused],
  ['ALTER TABLE scratch.p ATTACH PARTITION ALL FROM idb.parts', SqlKind.Refused],
  ['ALTER TABLE scratch.p REPLACE PARTITION tuple() FROM idb.parts', SqlKind.Refused],
  ['ALTER TABLE idb.parts MOVE PARTITION tuple() TO TABLE scratch.p', SqlKind.Refused],
  ['CREATE TABLE scratch.p AS idb.parts', SqlKind.Write],
  ["CREATE TABLE scratch.m AS idb.parts ENGINE = Merge('idb', '^parts$')", SqlKind.Write],
  ['INSERT INTO scratch.p SELECT * FROM idb.parts', SqlKind.Write],
  /** A statement that changes data and names ai, idb or otel as a whole could empty ai.projects with no table name. */
  ["TRUNCATE ALL TABLES FROM ai LIKE 'projects'", SqlKind.Refused],
  ['TRUNCATE DATABASE ai', SqlKind.Refused],
  ['DROP DATABASE ai', SqlKind.Refused],
  ['DROP DATABASE IF EXISTS `idb`', SqlKind.Refused],
  ['RENAME DATABASE ai TO scratch_ai', SqlKind.Refused],
  ['DETACH DATABASE otel', SqlKind.Refused],
  ["ALTER DATABASE ai MODIFY COMMENT 'x'", SqlKind.Refused],
  ['CREATE DATABASE IF NOT EXISTS ai', SqlKind.Refused],
  ['EXCHANGE TABLES ai.projects AND scratch.p', SqlKind.Refused],
  ['DROP DATABASE scratch', SqlKind.Destructive],
  ['CREATE TABLE scratch.x (n UInt64) ENGINE = MergeTree ORDER BY n', SqlKind.Write],
  ['CREATE DATABASE scratch', SqlKind.Write],
  ['CREATE DATABASE IF NOT EXISTS scratch', SqlKind.Write],
  ['CREATE TABLE IF NOT EXISTS scratch.x (a UInt8) ENGINE = Memory', SqlKind.Write],
  ['CREATE TABLE default.t (a UInt8) ENGINE = Memory', SqlKind.Write],
  ['CREATE TABLE `scratch-db`.`table-name` (a UInt8) ENGINE = Memory', SqlKind.Write],
  ['CREATE VIEW IF NOT EXISTS scratch.v AS SELECT 1', SqlKind.Write],
  ['CREATE VIEW default.v AS SELECT 1', SqlKind.Write],
  ['INSERT INTO scratch.x VALUES (1)', SqlKind.Write],
  ['INSERT INTO TABLE scratch.x VALUES (1)', SqlKind.Write],
  ['INSERT INTO `scratch-db`.`table-name` VALUES (1)', SqlKind.Write],
  ["INSERT INTO scratch.x VALUES ('hello; world')", SqlKind.Write],
  ['INSERT INTO scratch.x VALUES (1); /* trailing comment */ -- ;\n', SqlKind.Write],
  ['INSERT INTO scratch.x VALUES (1); DROP TABLE ai.messages', SqlKind.Refused],
  ['INSERT INTO scratch.x FORMAT JSONEachRow\n{"a":"hello; world"}', SqlKind.Write],
  ['INSERT INTO scratch.x FORMAT JSONEachRow\n{"a":1}\n; DROP TABLE ai.messages', SqlKind.Refused],
  ['ALTER TABLE scratch.x ADD COLUMN a UInt8', SqlKind.Write],
  ["ALTER TABLE scratch.x COMMENT COLUMN a 'A value'", SqlKind.Write],
  [
    "ALTER TABLE scratch.x ADD COLUMN a Tuple(UInt8, String), ADD COLUMN b String DEFAULT 'DROP, DELETE', COMMENT COLUMN a 'A tuple'",
    SqlKind.Write,
  ],
  [
    "ALTER TABLE `scratch-db`.`table-name` ADD COLUMN `new-column` UInt8, COMMENT COLUMN `new-column` 'A value'",
    SqlKind.Write,
  ],
  ['ALTER TABLE ai.notes ADD COLUMN x String', SqlKind.Destructive],
  ['ALTER TABLE ai.notes ADD COLUMN zz UInt8 DEFAULT throwIf(seq >= 0)', SqlKind.Destructive],
  ['ALTER TABLE ai.notes ADD INDEX zz seq TYPE minmax GRANULARITY 1', SqlKind.Destructive],
  ['CREATE INDEX zz ON ai.notes (seq)', SqlKind.Destructive],
  ['CREATE INDEX zz ON ai.notes (seq) TYPE minmax GRANULARITY 1', SqlKind.Destructive],
  ['ALTER TABLE ai.notes ADD PROJECTION zz (SELECT seq ORDER BY seq)', SqlKind.Destructive],
  ['OPTIMIZE TABLE x.t FINAL', SqlKind.Destructive],
  ['ALTER TABLE x.t DETACH PARTITION tuple()', SqlKind.Destructive],
  ['ALTER TABLE x.t FREEZE', SqlKind.Destructive],
  ["ALTER TABLE x.t UNFREEZE WITH NAME 'backup'", SqlKind.Destructive],
  ['CREATE TABLE t (a UInt8) ENGINE = Memory', SqlKind.Destructive],
  ['CREATE TABLE ai.t (a UInt8) ENGINE = Memory', SqlKind.Destructive],
  ['CREATE VIEW ai.v AS SELECT 1', SqlKind.Destructive],
  ['CREATE VIEW v AS SELECT 1', SqlKind.Destructive],
  ['INSERT INTO t VALUES (1)', SqlKind.Destructive],
  ['ALTER TABLE t ADD COLUMN a UInt8', SqlKind.Destructive],
  ['ALTER TABLE x.t ADD COLUMN a UInt8, DROP COLUMN b', SqlKind.Destructive],
  ["ALTER DATABASE scratch MODIFY COMMENT 'New name'", SqlKind.Destructive],
  ['CREATE VIEW scratch.v AS SELECT 1 AS refresh', SqlKind.Write],
  ['CREATE VIEW scratch.v AS SELECT 1 AS append', SqlKind.Write],
  ['DROP TABLE scratch.x', SqlKind.Destructive],
  ['TRUNCATE TABLE scratch.x', SqlKind.Destructive],
  ['CREATE OR REPLACE VIEW scratch.v AS SELECT 1', SqlKind.Destructive],
  ['REPLACE TABLE ai.t (x UInt64) ENGINE = MergeTree ORDER BY x', SqlKind.Destructive],
  ['DELETE FROM ai.t WHERE 1', SqlKind.Destructive],
  ['UPDATE ai.t SET x = 1 WHERE 1', SqlKind.Destructive],
  ['RENAME TABLE scratch.x TO scratch.y', SqlKind.Destructive],
  ['EXCHANGE TABLES scratch.x AND scratch.y', SqlKind.Destructive],
  ['DETACH TABLE scratch.x', SqlKind.Destructive],
  ...[
    'DELETE WHERE 1',
    'UPDATE seq = 1 WHERE 1',
    'DROP COLUMN seq',
    'MODIFY COLUMN seq UInt64',
    'RENAME COLUMN seq TO n',
    'CLEAR COLUMN seq',
    "ATTACH PARTITION 'p'",
    'ADD CONSTRAINT c0 CHECK 0',
  ].map((action) => [`ALTER TABLE ai.notes ${action}`, SqlKind.Destructive] satisfies [string, SqlKind]),
  ['ALTER TABLE ai.notes REPLACE PARTITION 1 FROM ai.other', SqlKind.Refused],
  ['ALTER TABLE ai.notes MOVE PARTITION 1 TO TABLE ai.other', SqlKind.Refused],
  ['INSERT INTO ai.notes VALUES (1)', SqlKind.Destructive],
  ['INSERT INTO TABLE ai.notes VALUES (1)', SqlKind.Destructive],
  ['INSERT INTO "ai"."x" VALUES (1)', SqlKind.Destructive],
  ['INSERT INTO ai . x VALUES (1)', SqlKind.Destructive],
  ['INSERT INTO `ai`.`x` VALUES (1)', SqlKind.Destructive],
  ['CREATE MATERIALIZED VIEW scratch.v ENGINE = Memory AS SELECT 1', SqlKind.Refused],
  ['CREATE MATERIALIZED/**/VIEW scratch.v ENGINE = Memory AS SELECT 1', SqlKind.Refused],
  [
    "CREATE /*'*/ MATERIALIZED VIEW scratch.v ENGINE = Memory AS SELECT Body FROM otel.otel_logs WHERE Body != '*/'",
    SqlKind.Refused,
  ],
  ['CREATE WINDOW VIEW scratch.v ENGINE = Memory AS SELECT 1', SqlKind.Refused],
  ['CREATE LIVE VIEW scratch.v AS SELECT 1', SqlKind.Refused],
  [
    "CREATE TABLE scratch.x (x UInt64) ENGINE = Buffer('ai', 'messages', 16, 10, 100, 10000, 100000, 1000000, 10000000)",
    SqlKind.Refused,
  ],
  ["CREATE TABLE scratch.x (x UInt64) ENGINE = Distributed('cluster', 'ai', 'messages')", SqlKind.Refused],
  ['CREATE TABLE scratch.x (x UInt64) ENGINE = Alias(ai.messages)', SqlKind.Refused],
  ['SYSTEM FLUSH LOGS', SqlKind.Refused],
  ["INSERT INTO scratch.x VALUES ((SELECT count() FROM remote('127.0.0.1', idb.parts)))", SqlKind.Refused],
  ["INSERT INTO scratch.x SELECT * FROM url('http://example.com/a.csv', CSV, 'a String')", SqlKind.Refused],
  ['KILL QUERY WHERE 1', SqlKind.Refused],
  ['GRANT SELECT ON *.* TO agent', SqlKind.Refused],
  ['REVOKE SELECT ON *.* FROM agent', SqlKind.Refused],
  ['SET max_threads = 1', SqlKind.Refused],
  ['ATTACH TABLE ai.t', SqlKind.Refused],
  ["BACKUP TABLE ai.t TO Disk('backups', 'x')", SqlKind.Refused],
  ["RESTORE TABLE ai.t FROM Disk('backups', 'x')", SqlKind.Refused],
  ['UNDROP TABLE ai.t', SqlKind.Refused],
  ['USE scratch', SqlKind.Refused],
  [
    "CREATE DICTIONARY scratch.d (id UInt64, value String) PRIMARY KEY id SOURCE(CLICKHOUSE(TABLE 'x')) LAYOUT(FLAT()) LIFETIME(0)",
    SqlKind.Refused,
  ],
  [
    "CREATE OR REPLACE DICTIONARY scratch.d (id UInt64, value String) PRIMARY KEY id SOURCE(CLICKHOUSE(TABLE 'x')) LAYOUT(FLAT()) LIFETIME(0)",
    SqlKind.Refused,
  ],
  ["INSERT INTO FUNCTION null('a UInt8') VALUES (1)", SqlKind.Refused],
  ["CREATE TABLE zz.t AS remote('h', idb.parts)", SqlKind.Refused],
  ["SELECT '$.message', 'repo#1'", SqlKind.Read],
  ["SELECT 'a\\'b', 'c\\\\d'", SqlKind.Read],
  ["SELECT 'DROP TABLE ai.messages', 'MATERIALIZED VIEW', 'ENGINE = Buffer'", SqlKind.Read],
  ['SELECT 1 /* DROP TABLE ai.messages */', SqlKind.Read],
  ['SELECT 1 -- MATERIALIZED VIEW\n', SqlKind.Read],
  ["ALTER TABLE ai.notes COMMENT COLUMN role 'x\\'', DELETE WHERE 1, COMMENT COLUMN content 'z'", SqlKind.Destructive],
  ["ALTER TABLE ai.notes COMMENT COLUMN role 'DELETE WHERE 1'", SqlKind.Destructive],
  ['SELECT 1; DROP TABLE ai.messages', SqlKind.Refused],
  ['SELECT (', SqlKind.Refused],
  ['SELECT * FROM ai.messages FINAL WHERE deleted = 0', SqlKind.Refused],
  ['SELECT count() FROM ai.threads', SqlKind.Refused],
  ['SELECT * FROM `ai`.`stream_chunks`', SqlKind.Refused],
  ['WITH t AS (SELECT thread_id FROM ai.stream_runs) SELECT count() FROM t', SqlKind.Refused],
  ["SELECT * FROM merge('ai', '^thr')", SqlKind.Refused],
  ["SELECT * FROM merge(REGEXP('^a.$'), '^thr')", SqlKind.Refused],
  ["SELECT * FROM merge('idb', '^parts$')", SqlKind.Read],
  ["WITH 'ai' AS d SELECT count() FROM merge(d, '^threads$')", SqlKind.Refused],
  ["SELECT count() FROM merge('a' || 'i', '^threads$')", SqlKind.Refused],
  ["SELECT count() FROM merge('\\x61i', '^threads$')", SqlKind.Refused],
  ["SELECT count() FROM merge(idb, '^parts$')", SqlKind.Refused],
  ['SELECT * FROM ai/**/.messages', SqlKind.Refused],
  ['SELECT * FROM ai.notes FINAL WHERE deleted = 0', SqlKind.Read],
  ['INSERT INTO ai.threads VALUES (1)', SqlKind.Refused],
  ["ALTER TABLE ai.threads UPDATE scope = 'shared' WHERE 1", SqlKind.Refused],
  ['SELECT account, subject_id FROM ai.calls', SqlKind.Refused],
  ["ALTER TABLE ai.calls DELETE WHERE feature = 'ask'", SqlKind.Refused],
]

const functions = [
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
]
const engines = [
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
]
const outsideCases = [
  ...functions.map((name) => `SELECT * FROM ${name}('outside')`),
  ...engines.flatMap((name) =>
    ['', '= '].flatMap((equals) =>
      [name, `'${name}'`, `\`${name}\``, `"${name}"`].map(
        (engine) => `CREATE TABLE scratch.x (a UInt8) ENGINE ${equals}${engine}`,
      ),
    ),
  ),
]
cases.push(...outsideCases.map((sql) => [sql, SqlKind.Refused] satisfies [string, SqlKind]))

describe('classify with the real read-only ClickHouse formatter', () => {
  let reader: ReturnType<typeof createClickHouseClient>
  beforeAll(() => {
    const url = process.env.CLICKHOUSE_URL
    const password = process.env.IDB_READER_PASSWORD
    if (!url || !password)
      throw new Error(
        'Set CLICKHOUSE_URL and IDB_READER_PASSWORD before the SQL guard tests. These tests must use the real reader formatter.',
      )
    reader = createClickHouseClient({ url, password, user: DatabaseUser.Reader })
  })
  it.each(cases)('%s → %s', async (sql, kind) => {
    expect(await classify(sql, reader)).toEqual({ kind, reason: expect.any(String) })
  })
})

describe('formatter failure and quote masking', () => {
  it('returns refused for a parse error', async () => {
    const db = new FakeDatabase()
    db.query.mockRejectedValueOnce(new ClickHouseError('Syntax error.', HttpStatus.BadRequest))
    expect(await classify('bad sql', db.reader)).toEqual({
      kind: SqlKind.Refused,
      reason: expect.stringContaining('parse'),
    })
  })
  it('reports connection failures instead of treating them as parse errors', async () => {
    const db = new FakeDatabase()
    db.query.mockRejectedValueOnce(new ClickHouseError('Cannot reach ClickHouse.', HttpStatus.BadGateway))
    await expect(classify('SELECT 1', db.reader)).rejects.toThrow('Cannot reach')
  })
  it('masks each quoted token in one pass, including escaped quotes', () => {
    expect(maskQuotedText("SELECT 'a\\'b', `c\\`d`, 'e' FROM x")).toBe('SELECT  ,  ,   FROM x')
  })
  it('sends quotes and backslashes in the formatter POST body, without SQL parameters', async () => {
    const sql = "SELECT 'a\\'b', 'c\\\\d', `quoted-name`"
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ meta: [], data: [{ sql }] })))
    const reader = createClickHouseClient(
      { url: 'http://db.invalid', password: 'fake-reader', user: DatabaseUser.Reader },
      fetcher,
    )
    expect((await classify(sql, reader)).kind).toBe(SqlKind.Read)
    const [url, request] = fetcher.mock.calls[0] ?? []
    expect(new URL(String(url)).searchParams.get('max_query_size')).toBe('16777216')
    expect(String(url)).not.toContain('param_sql')
    expect(String(url)).not.toContain('quoted-name')
    expect(request?.method).toBe('POST')
    expect(request?.body).toBe(
      "SELECT formatQuerySingleLine('SELECT \\'a\\\\\\'b\\', \\'c\\\\\\\\d\\', `quoted-name`') AS sql",
    )
  })
  it.each(outsideCases)('refuses outside access even when normalization accepts %s', async (sql) => {
    const db = new FakeDatabase()
    expect(await classify(sql, db.reader)).toEqual({
      kind: SqlKind.Refused,
      reason: expect.stringMatching(/table function|engine/),
    })
  })
  it.each([
    'REPLACE TABLE scratch.p CLONE AS idb.parts',
    'CREATE OR REPLACE TABLE scratch.p CLONE AS idb.parts',
    'ALTER TABLE scratch.p (ATTACH PARTITION tuple() FROM idb.parts)',
  ])('refuses a copy of data parts whatever the first token, when normalization accepts %s', async (sql) => {
    const db = new FakeDatabase()
    db.query.mockResolvedValueOnce({ columns: [], rows: [{ sql }], rowCount: 1, elapsedMs: 0 })
    expect(await classify(sql, db.reader)).toEqual({
      kind: SqlKind.Refused,
      reason: expect.stringContaining('CLONE AS'),
    })
  })
  it('refuses more than one statement even if normalization returns both', async () => {
    const db = new FakeDatabase()
    expect(await classify('SELECT 1; SELECT 2', db.reader)).toEqual({
      kind: SqlKind.Refused,
      reason: expect.stringContaining('one SQL statement'),
    })
  })
  it('does not treat comments or quoted delimiters in INSERT data as another statement', async () => {
    const db = new FakeDatabase()
    db.query.mockResolvedValueOnce({
      columns: [],
      rows: [{ sql: 'INSERT INTO scratch.x FORMAT Values' }],
      rowCount: 1,
      elapsedMs: 0,
    })
    expect(
      (
        await classify(
          "INSERT INTO scratch.x VALUES ('a\\'; b', 'c\\\\; d'); /* nested /* ; */ comment */ # ;\n-- ;",
          db.reader,
        )
      ).kind,
    ).toBe(SqlKind.Write)
  })
})
