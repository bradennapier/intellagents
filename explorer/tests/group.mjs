import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { GROUP_COLUMNS, ParamError, coerceGroup, describeQuery } from '../lib/queries.mjs'
import { call, startApp } from './helpers.mjs'

const query = describeQuery(
  'g',
  '-- @title G\n-- @group project host tool\nSELECT toString({group:Identifier}) AS key FROM t GROUP BY key',
)
const plain = describeQuery('p', '-- @title P\nSELECT 1')

describe('group-by allowlist', () => {
  test('the fixed list has the documented columns', () => {
    assert.deepEqual(
      [...GROUP_COLUMNS],
      [
        'project',
        'host',
        'harness',
        'client',
        'model',
        'tool',
        'repo',
        'worktree',
        'git_branch',
        'agent_type',
        'program',
        'ticket',
        'day',
        'week',
        'origin',
        'automation',
      ],
    )
  })

  test('a value must be in the fixed list and in the query @group line', () => {
    assert.equal(coerceGroup(query, 'host'), 'host')
    assert.equal(coerceGroup(query, undefined), 'project', 'the first @group value is the default')
    assert.equal(coerceGroup(query, ''), 'project')
    for (const v of ['harness', 'ts', 'text', 'project; DROP TABLE x', '`project`', 'Project', ['project'], 1]) {
      assert.throws(() => coerceGroup(query, v), ParamError, JSON.stringify(v))
    }
  })

  test('a query without {group:Identifier} takes no group-by', () => {
    assert.equal(coerceGroup(plain, undefined), null)
    assert.throws(() => coerceGroup(plain, 'project'), ParamError)
  })

  test('the header may only name allowlisted columns, and only the identifier parameters may be an Identifier', () => {
    assert.match(
      describeQuery('x', '-- @title X\n-- @group project secret\nSELECT {group:Identifier}').errors.join(),
      /"secret" is not in the allowlist/,
    )
    assert.match(
      describeQuery('x', '-- @title X\nSELECT {col:Identifier}').errors.join(),
      /only the parameters group, split, sort, metric can have type Identifier/,
    )
    assert.match(describeQuery('x', '-- @title X\nSELECT {group:Identifier}').errors.join(), /needs an @group line/)
    assert.match(
      describeQuery('x', '-- @title X\n-- @group host\nSELECT 1').errors.join(),
      /does not use \{group:Identifier\}/,
    )
  })
})

describe('group-by through the API', () => {
  let app
  before(async () => {
    app = await startApp()
  })
  after(() => app.close())

  test('an allowed value is sent as param_group', async () => {
    const res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'by_group', params: { group: 'tool' } },
    })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.group, 'tool')
    assert.equal(app.ch.requests.at(-1).params.get('param_group'), 'tool')
  })

  test('the default is sent when the request has no group', async () => {
    await call(app.base, '/api/query', { method: 'POST', body: { name: 'by_group' } })
    assert.equal(app.ch.requests.at(-1).params.get('param_group'), 'project')
  })

  test('a value outside the lists is refused before ClickHouse', async () => {
    const before = app.ch.requests.length
    for (const group of ['model', 'ts', 'project) UNION SELECT 1 --']) {
      const res = await call(app.base, '/api/query', { method: 'POST', body: { name: 'by_group', params: { group } } })
      assert.equal(res.status, 400, group)
      assert.match(res.json.error, /not allowed/)
    }
    const res = await call(app.base, '/api/query', {
      method: 'POST',
      body: { name: 'typed', params: { group: 'project', label: 'x', day: '2026-01-01', ratio: 1, flag: 1 } },
    })
    assert.equal(res.status, 400)
    assert.match(res.json.error, /has no group-by/)
    assert.equal(app.ch.requests.length, before)
  })
})
