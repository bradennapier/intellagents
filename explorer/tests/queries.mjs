import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { FILTER_DEFAULTS, describeQuery, loadQueries } from '../lib/queries.mjs'
import { FIXTURES, READER_PASSWORD, call, startApp } from './helpers.mjs'

const REPO_QUERIES = fileURLToPath(new URL('../../queries/', import.meta.url))

describe('saved query allowlist', () => {
  let app
  before(async () => {
    app = await startApp()
  })
  after(() => app.close())

  test('only names of *.sql files in the folder run', async () => {
    const before = app.ch.requests.length
    for (const name of [
      'nope',
      '../by_group',
      'by_group.sql',
      'BY_GROUP',
      'notes',
      '/etc/passwd',
      '',
      42,
      null,
      'by_group;',
    ]) {
      const res = await call(app.base, '/api/query', { method: 'POST', body: { name } })
      assert.equal(res.status, 404, String(name))
      assert.ok(res.json.error)
    }
    assert.equal(app.ch.requests.length, before, 'no unknown name reached ClickHouse')
  })

  test('a listed name runs its file as reader, with the SQL text unchanged', async () => {
    const res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'by_group', params: { project: "x' OR 1=1 --" } },
    })
    assert.equal(res.status, 200, res.text)
    const sent = app.ch.requests.at(-1)
    assert.equal(sent.body, FIXTURES['by_group.sql'].trim())
    assert.equal(sent.headers.authorization, `Basic ${Buffer.from(`reader:${READER_PASSWORD}`).toString('base64')}`)
    assert.equal(sent.params.get('param_project'), "x' OR 1=1 --")
    assert.ok(!sent.body.includes('OR 1=1'), 'the value is not in the SQL text')
    assert.equal(sent.params.get('log_comment'), 'explorer:by_group')
  })

  test('a new file in the folder becomes runnable without a restart', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(`${app.dir}/later.sql`, '-- @title Later\nSELECT 1\n')
    const res = await call(app.base, '/api/query', { method: 'POST', body: { name: 'later' } })
    assert.equal(res.status, 200, res.text)
  })

  test('GET /api/queries lists the header of each file', async () => {
    const res = await call(app.base, '/api/queries')
    assert.equal(res.status, 200)
    const byName = Object.fromEntries(res.json.queries.map((q) => [q.name, q]))
    assert.deepEqual(
      Object.keys(byName)
        .filter((n) => n !== 'later')
        .sort(),
      ['broken', 'by_group', 'paged', 'typed'],
    )
    assert.equal(byName.by_group.title, 'By group')
    assert.equal(byName.by_group.description, 'Calls per group.')
    assert.deepEqual(byName.by_group.group, { options: ['project', 'host', 'tool'], default: 'project' })
    assert.deepEqual(byName.by_group.chart, { kind: 'bar', x: ['key'], y: ['calls'], series: null })
    assert.deepEqual(
      byName.by_group.params.map((p) => [p.name, p.type, p.filter]),
      [
        ['from', 'DateTime', true],
        ['project', 'String', true],
      ],
    )
    assert.deepEqual(
      byName.typed.params.find((p) => p.name === 'top'),
      { name: 'top', type: 'UInt32', label: 'Rows', default: '25', filter: false },
    )
    assert.equal(byName.paged.paged, 200)
    assert.equal(byName.paged.hidden, true)
    assert.equal(byName.by_group.error, null)
    assert.match(byName.broken.error, /Array\(String\)/)
  })

  test('an invalid file is listed with its error and does not run', async () => {
    const before = app.ch.requests.length
    const res = await call(app.base, '/api/query', { method: 'POST', body: { name: 'broken' } })
    assert.equal(res.status, 500)
    assert.match(res.json.error, /not valid/)
    assert.equal(app.ch.requests.length, before)
  })
})

describe('header format', () => {
  test('header errors are reported', () => {
    assert.deepEqual(describeQuery('x', 'SELECT 1').errors, ['@title is missing'])
    assert.match(describeQuery('x', '-- @title T\n-- @chart pie x=a y=b\nSELECT 1').errors.join(), /bar, hbar or line/)
    assert.match(describeQuery('x', '-- @title T\n-- @paged 0\nSELECT 1').errors.join(), /@paged/)
    assert.match(describeQuery('x', '-- @title T\n-- @param nothing = 1\nSELECT 1').errors.join(), /not used/)
    assert.match(
      describeQuery('x', '-- @title T\n-- @param n = abc\nSELECT {n:UInt8}').errors.join(),
      /not a whole number/,
    )
    assert.match(describeQuery('x', '-- @title T\n-- @colour red\nSELECT 1').errors.join(), /unknown header key/)
    assert.match(describeQuery('x', '-- @title T\nSELECT {a:UInt8}, {a:String}').errors.join(), /two types/)
  })

  test('the header ends at the first line that is not a comment', () => {
    const q = describeQuery('x', '-- @title T\nSELECT 1\n-- @hidden\n')
    assert.equal(q.hidden, false)
    assert.deepEqual(q.errors, [])
  })
})

describe('the repository queries folder', () => {
  test('every saved query parses without errors and uses only plain-word types', async () => {
    const queries = await loadQueries(REPO_QUERIES)
    assert.ok(queries.size >= 10)
    for (const [name, q] of queries) {
      assert.deepEqual(q.errors, [], name)
      assert.ok(
        !/\b(LIMIT|SETTINGS|FORMAT)\s+\S+\s*;?\s*$/i.test(q.sql.trim()),
        `${name} must not end with LIMIT, SETTINGS or FORMAT: idb doctor appends LIMIT 1`,
      )
      for (const p of q.params) {
        if (p.filter) assert.ok(Object.hasOwn(FILTER_DEFAULTS, p.name))
      }
    }
    for (const name of [
      'overview_daily',
      'tools',
      'top_sessions',
      'subagents',
      'thinking',
      'tickets',
      'prs',
      'sessions_list',
      'session_tree',
      'session_previews',
      'session_transcript',
      'session_requests',
      'filter_values',
      'compare_activity',
      'compare_tokens',
      'compare_cost',
      'compare_shell',
      'distributions',
      'session_timeline',
      'session_search',
      'part_locate',
      'search',
      'session_titles',
      'session_events',
      'session_turns',
      'session_activity',
      'workflow_runs',
      'spawn_call',
      'session_hook_runs',
      'hook_inventory',
      'hook_version',
    ]) {
      assert.ok(queries.has(name), `saved query ${name} exists`)
    }
  })

  test('the session hook runs include the agents of a Workflow run, as the media index does (spec hook-inventory)', async () => {
    const { readFile } = await import('node:fs/promises')
    const read = (name) => readFile(new URL(`../../queries/${name}.sql`, import.meta.url), 'utf8')
    const expansion =
      "kind = 'workflow_agent' AND parent_id IN (SELECT arrayJoin(given)) AND startsWith(parent_id, 'wf_')"
    assert.ok((await read('session_media_index')).includes(expansion))
    assert.ok((await read('session_hook_runs')).includes(expansion))
  })

  test('the session tree, its previews and its activity walk the same links (spec unified-explorer U15)', async () => {
    const { readFile } = await import('node:fs/promises')
    const walk = async (name) => {
      const sql = await readFile(new URL(`../../queries/${name}.sql`, import.meta.url), 'utf8')
      const start = sql.indexOf('  -- walk: start')
      const end = sql.indexOf('  -- walk: end')
      assert.ok(start >= 0 && end > start, `${name} has the walk markers`)
      return sql.slice(start, end)
    }
    assert.equal(await walk('session_previews'), await walk('session_tree'))
    assert.equal(await walk('session_tree_activity'), await walk('session_tree'))
  })
})
