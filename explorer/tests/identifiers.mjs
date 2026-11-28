import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  GROUP_COLUMNS,
  IDENTIFIER_PARAMS,
  METRIC_COLUMNS,
  ParamError,
  SORT_COLUMNS,
  SPLIT_COLUMNS,
  buildParams,
  coerceIdentifier,
  describeQuery,
  loadQueries,
} from '../lib/queries.mjs'
import { call, fixtureDir, startApp } from './helpers.mjs'

const REPO_QUERIES = fileURLToPath(new URL('../../queries/', import.meta.url))

const COMPARE_SQL = [
  '-- @title Compare',
  '-- @group project ticket day',
  '-- @split none project model',
  '-- @metric sessions tool_errors',
  '-- @param top = 30 | Values',
  'SELECT arrayJoin({group:Identifier}) AS key, arrayJoin({split:Identifier}) AS key2, count() AS sessions',
  'FROM t GROUP BY key, key2 ORDER BY {metric:Identifier} DESC LIMIT {top:UInt32}',
].join('\n')
const BOARD_SQL = [
  '-- @title Board',
  '-- @sort last_ts fresh_tokens duration_s',
  '-- @param min_tokens = 0 | Min',
  '-- @param search = | Text',
  "SELECT * FROM t WHERE fresh_tokens >= {min_tokens:UInt64} AND {search:String} = '' ORDER BY {sort:Identifier} DESC",
].join('\n')
const compare = describeQuery('cmp', COMPARE_SQL)
const leaderboard = describeQuery('board', BOARD_SQL)

describe('identifier allowlists (split, sort, metric)', () => {
  test('no allowlist offers a token total that includes cache reads', () => {
    for (const list of [SORT_COLUMNS, METRIC_COLUMNS]) {
      assert.ok(
        !list.includes('total_tokens') && !list.includes('tokens'),
        'a total with cache reads misleads (about 98% is cache reads)',
      )
      assert.ok(
        list.includes('fresh_tokens') &&
          list.includes('cache_read_tokens') &&
          list.includes('avg_context_tokens') &&
          list.includes('requests'),
      )
    }
  })

  test('the fixed lists have the documented values', () => {
    assert.deepEqual([...SPLIT_COLUMNS], [...GROUP_COLUMNS, 'none'])
    assert.deepEqual(
      [...SORT_COLUMNS],
      [
        'last_ts',
        'first_ts',
        'fresh_tokens',
        'output_tokens',
        'cache_read_tokens',
        'cache_hit_rate',
        'avg_context_tokens',
        'requests',
        'subagents',
        'tool_calls',
        'tool_errors',
        'prompts',
        'duration_s',
      ],
    )
    assert.deepEqual(
      [...METRIC_COLUMNS],
      [
        'sessions',
        'prompts',
        'tool_calls',
        'tool_errors',
        'subagents',
        'token_parts',
        'fresh_tokens',
        'input_tokens',
        'cache_write_tokens',
        'cache_read_tokens',
        'output_tokens',
        'requests',
        'avg_context_tokens',
        'cost_usd',
        'commands',
        'failed',
      ],
    )
    assert.deepEqual(Object.keys(IDENTIFIER_PARAMS), ['group', 'split', 'sort', 'metric'])
  })

  test('the header lists become the query options, and the first value is the default', () => {
    assert.deepEqual(compare.errors, [])
    assert.deepEqual(compare.split, { options: ['none', 'project', 'model'], default: 'none' })
    assert.deepEqual(compare.metric, { options: ['sessions', 'tool_errors'], default: 'sessions' })
    assert.equal(compare.sort, null)
    assert.deepEqual(leaderboard.sort, { options: ['last_ts', 'fresh_tokens', 'duration_s'], default: 'last_ts' })
    assert.deepEqual(
      compare.params.map((p) => p.name),
      ['top'],
      'identifier parameters are not in the plain parameter list',
    )
  })

  test('a value must be in the fixed list and in the header line', () => {
    assert.equal(coerceIdentifier(compare, 'split', 'model'), 'model')
    assert.equal(coerceIdentifier(compare, 'split', ''), 'none')
    assert.equal(coerceIdentifier(compare, 'metric', 'tool_errors'), 'tool_errors')
    assert.equal(coerceIdentifier(leaderboard, 'sort', undefined), 'last_ts')
    assert.equal(coerceIdentifier(leaderboard, 'sort', 'duration_s'), 'duration_s')
    for (const [q, name, v] of [
      [compare, 'split', 'host'],
      [compare, 'split', 'none; DROP TABLE x'],
      [compare, 'split', 'NONE'],
      [compare, 'split', ['none']],
      [compare, 'metric', 'cost_usd'],
      [compare, 'metric', 'sessions DESC'],
      [compare, 'metric', 7],
      [leaderboard, 'sort', 'title'],
      [leaderboard, 'sort', 'fresh_tokens ASC'],
      [leaderboard, 'sort', 'output_tokens'],
      [leaderboard, 'sort', 'total_tokens'],
      [compare, 'metric', 'total_tokens'],
    ]) {
      assert.throws(() => coerceIdentifier(q, name, v), ParamError, `${name} ${JSON.stringify(v)}`)
    }
  })

  test('a query without the placeholder takes no value for it', () => {
    assert.equal(coerceIdentifier(leaderboard, 'metric', undefined), null)
    assert.throws(() => coerceIdentifier(leaderboard, 'metric', 'sessions'), /has no metric/)
    assert.throws(() => coerceIdentifier(compare, 'sort', 'last_ts'), /has no sort/)
    assert.throws(() => coerceIdentifier(compare, 'column', 'x'), /not an identifier parameter/)
  })

  test('header lines must name allowlisted values and match the SQL', () => {
    const errors = (sql) => describeQuery('x', `-- @title X\n${sql}`).errors.join('; ')
    assert.match(
      errors('-- @split none secret\nSELECT {split:Identifier}'),
      /@split value "secret" is not in the allowlist/,
    )
    assert.match(
      errors('-- @sort title\nSELECT 1 ORDER BY {sort:Identifier}'),
      /@sort value "title" is not in the allowlist/,
    )
    assert.match(
      errors('-- @metric total\nSELECT {metric:Identifier}'),
      /@metric value "total" is not in the allowlist/,
    )
    assert.match(errors('SELECT {sort:Identifier}'), /needs an @sort line/)
    assert.match(errors('-- @metric sessions\nSELECT 1'), /does not use \{metric:Identifier\}/)
    assert.match(errors('-- @sort last_ts\nSELECT {sort:String}'), /"sort" must have type Identifier/)
  })

  test('buildParams sends each identifier and refuses unknown names', () => {
    const out = buildParams(compare, { group: 'ticket', split: 'project', metric: 'tool_errors', top: 5 })
    assert.deepEqual(out, { top: '5', group: 'ticket', split: 'project', metric: 'tool_errors' })
    assert.deepEqual(buildParams(compare, {}), { top: '30', group: 'project', split: 'none', metric: 'sessions' })
    assert.throws(() => buildParams(compare, { order: 'x' }), /no parameter "order"/)
  })

  test('new parameter types are checked: UInt64 ranges and String search text', () => {
    assert.deepEqual(buildParams(leaderboard, { min_tokens: '1000000', search: "x' OR 1=1" }), {
      min_tokens: '1000000',
      search: "x' OR 1=1",
      sort: 'last_ts',
    })
    for (const bad of [-1, '1e6', '10 OR 1=1', 1.5, '18446744073709551616']) {
      assert.throws(() => buildParams(leaderboard, { min_tokens: bad }), /min_tokens \(UInt64\)/, String(bad))
    }
    assert.throws(() => buildParams(leaderboard, { search: { a: 1 } }), /search \(String\)/)
  })
})

describe('identifiers through the API', () => {
  let app
  before(async () => {
    app = await startApp({ queriesDir: await fixtureDir({ 'compare.sql': COMPARE_SQL, 'board.sql': BOARD_SQL }) })
  })
  after(() => app.close())

  test('allowed values reach ClickHouse as param_split, param_sort and param_metric', async () => {
    let res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'compare', params: { group: 'day', split: 'model', metric: 'tool_errors' } },
    })
    assert.equal(res.status, 200, res.text)
    let sent = app.ch.requests.at(-1)
    assert.equal(sent.params.get('param_group'), 'day')
    assert.equal(sent.params.get('param_split'), 'model')
    assert.equal(sent.params.get('param_metric'), 'tool_errors')
    assert.equal(sent.body, COMPARE_SQL.trim(), 'the SQL text is sent unchanged; the identifiers go only in param_*')
    assert.deepEqual(
      [res.json.group, res.json.split, res.json.metric, res.json.sort],
      ['day', 'model', 'tool_errors', null],
    )

    res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'board', params: { sort: 'duration_s' } },
    })
    assert.equal(res.status, 200, res.text)
    sent = app.ch.requests.at(-1)
    assert.equal(sent.params.get('param_sort'), 'duration_s')
    assert.equal(res.json.sort, 'duration_s')
  })

  test('values outside the lists are refused before ClickHouse', async () => {
    const before = app.ch.requests.length
    for (const [name, params, pattern] of [
      ['compare', { split: 'host' }, /Split "host" is not allowed/],
      ['compare', { metric: 'sessions) UNION SELECT 1 --' }, /Metric .* is not allowed/],
      ['compare', { sort: 'last_ts' }, /has no sort/],
      ['board', { sort: 'title' }, /Sort "title" is not allowed/],
      ['board', { metric: 'sessions' }, /has no metric/],
    ]) {
      const res = await call(app.base, '/api/query', { method: 'POST', body: { name, params } })
      assert.equal(res.status, 400, JSON.stringify(params))
      assert.match(res.json.error, pattern)
    }
    assert.equal(app.ch.requests.length, before)
  })
})

describe('the repository compare and leaderboard queries', () => {
  test('each compare query offers only allowlisted dimensions and metrics, and the leaderboard sorts on allowlisted columns', async () => {
    const queries = await loadQueries(REPO_QUERIES)
    for (const name of ['compare_activity', 'compare_tokens', 'compare_cost', 'compare_shell']) {
      const q = queries.get(name)
      assert.ok(q, name)
      assert.deepEqual(q.errors, [], name)
      assert.ok(q.group && q.split && q.metric, `${name} has group, split and metric`)
      assert.equal(q.split.default, 'none', `${name} has no split by default`)
      for (const v of q.group.options)
        assert.ok(GROUP_COLUMNS.includes(v) && q.split.options.includes(v), `${name} ${v}`)
      for (const v of q.metric.options) assert.ok(METRIC_COLUMNS.includes(v), `${name} ${v}`)
    }
    for (const [name, q] of queries) {
      const sql = q.sql
        .split('\n')
        .filter((l) => !l.trim().startsWith('--'))
        .join('\n')
      assert.ok(
        !/(arrayJoin|has)\(\{\w+:Identifier\}/.test(sql),
        `${name}: idb doctor puts 0 in place of an identifier; wrap it (arrayFlatten([...]) or toString)`,
      )
      assert.ok(
        !/ORDER BY[^\n]*[ ,]\{\w+:Identifier\}/.test(sql),
        `${name}: ORDER BY 0 is a positional reference under idb doctor; use toFloat64({x:Identifier})`,
      )
    }
    const sessions = queries.get('sessions_list')
    assert.equal(sessions.sort.default, 'last_ts')
    assert.deepEqual([...sessions.sort.options].sort(), [
      'avg_context_tokens',
      'cache_hit_rate',
      'cache_read_tokens',
      'duration_s',
      'first_ts',
      'fresh_tokens',
      'last_ts',
      'output_tokens',
      'prompts',
      'requests',
      'subagents',
      'tool_calls',
      'tool_errors',
    ])
    assert.equal(sessions.paged, 100)
  })
})
