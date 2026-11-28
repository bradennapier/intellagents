import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describeQuery, loadQueries } from '../lib/queries.mjs'
import { call, fixtureDir, startApp } from './helpers.mjs'

const QUERIES_DIR = fileURLToPath(new URL('../../queries/', import.meta.url))

/** The answer of ClickHouse 26.3 for a table that does not exist (HTTP 404, code 60). */
const unknownTable = (table) => ({
  status: 404,
  body: `Code: 60. DB::Exception: Unknown table expression identifier '${table}' in scope SELECT * FROM ${table}. (UNKNOWN_TABLE) (version 26.3.64.3 (official build))`,
})

describe('@optional tables', () => {
  test('the header lists database.table names, and a name without a database is an error', () => {
    const query = describeQuery('x', '-- @title X\n-- @optional idb.media idb.attachments\nSELECT 1')
    assert.deepEqual(query.errors, [])
    assert.deepEqual(query.optional, ['idb.media', 'idb.attachments'])
    assert.deepEqual(describeQuery('x', '-- @title X\nSELECT 1').optional, [])
    assert.match(describeQuery('x', '-- @title X\n-- @optional media\nSELECT 1').errors.join(), /database\.table/)
  })

  test('the media index declares the tables of stack/sql/099-media.sql', async () => {
    assert.deepEqual((await loadQueries(QUERIES_DIR)).get('session_media_index').optional, [
      'idb.media',
      'idb.attachments',
    ])
  })

  test('a missing optional table answers 200 with no rows and missingTables, and other unknown tables still fail', async (t) => {
    const dir = await fixtureDir({
      'media_index.sql': '-- @title Media index\n-- @optional idb.media\n-- @hidden\nSELECT * FROM idb.media\n',
      'other_index.sql': '-- @title Other index\n-- @optional idb.attachments\n-- @hidden\nSELECT * FROM idb.media\n',
      'plain_media.sql': '-- @title Plain media\n-- @hidden\nSELECT * FROM idb.media\n',
    })
    const app = await startApp({ queriesDir: dir, reply: () => unknownTable('idb.media') })
    t.after(app.close)

    const optional = await call(app.base, '/api/query', { method: 'POST', body: { name: 'media_index', params: {} } })
    assert.equal(optional.status, 200, optional.text)
    assert.deepEqual(optional.json.rows, [])
    assert.deepEqual(optional.json.columns, [])
    assert.deepEqual(optional.json.missingTables, ['idb.media'])
    assert.equal(optional.json.truncated, false)

    for (const name of ['other_index', 'plain_media']) {
      const failed = await call(app.base, '/api/query', { method: 'POST', body: { name, params: {} } })
      assert.equal(failed.status, 400, name)
      assert.match(failed.json.error, /Unknown table expression identifier 'idb\.media'/)
      assert.equal(failed.json.missingTables, undefined)
    }
  })

  test('a query whose optional tables exist answers its rows with no missingTables', async (t) => {
    const dir = await fixtureDir({
      'media_index.sql': '-- @title Media index\n-- @optional idb.media\n-- @hidden\nSELECT * FROM idb.media\n',
    })
    const app = await startApp({ queriesDir: dir })
    t.after(app.close)
    const res = await call(app.base, '/api/query', { method: 'POST', body: { name: 'media_index', params: {} } })
    assert.equal(res.status, 200, res.text)
    assert.deepEqual(res.json.rows, [{ x: 1 }])
    assert.equal(res.json.missingTables, undefined)
  })
})
