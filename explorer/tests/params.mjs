import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { ParamError, coerceParam, escapeStringParam } from '../lib/queries.mjs'
import { call, startApp } from './helpers.mjs'

const ok = (type, value) => coerceParam('p', type, value)
const bad = (type, value) =>
  assert.throws(() => coerceParam('p', type, value), ParamError, `${type} ${JSON.stringify(value)}`)

describe('parameter types', () => {
  test('integers are whole numbers inside the range of the type', () => {
    assert.equal(ok('UInt32', '25'), '25')
    assert.equal(ok('UInt32', 25), '25')
    assert.equal(ok('UInt32', ' 7 '), '7')
    assert.equal(ok('UInt64', '18446744073709551615'), '18446744073709551615')
    assert.equal(ok('Int64', '-9223372036854775808'), '-9223372036854775808')
    assert.equal(ok('Int8', -128), '-128')
    for (const v of ['-1', '1.5', '4294967296', 'abc', '25; DROP TABLE x', '', '1e3', 1.5, true, {}, []])
      bad('UInt32', v)
    bad('UInt8', 256)
    bad('Int8', 128)
  })

  test('floats are finite numbers', () => {
    assert.equal(ok('Float64', '0.25'), '0.25')
    assert.equal(ok('Float64', -3), '-3')
    for (const v of ['NaN', 'Infinity', 'abc', '', Number.POSITIVE_INFINITY]) bad('Float64', v)
  })

  test('Bool accepts true, false, 1 and 0', () => {
    assert.equal(ok('Bool', true), 'true')
    assert.equal(ok('Bool', '0'), 'false')
    bad('Bool', 'yes')
  })

  test('Date is a real calendar date', () => {
    assert.equal(ok('Date', '2026-11-16'), '2026-11-16')
    for (const v of ['2026-02-30', '2026-13-01', '16/11/2026', "2026-11-16' OR 1=1"]) bad('Date', v)
  })

  test('DateTime is sent as epoch seconds, so the server time zone has no effect', () => {
    assert.equal(ok('DateTime', '2026-11-16T05:00:00Z'), String(Date.UTC(2026, 10, 16, 5) / 1000))
    assert.equal(ok('DateTime', '2026-11-16T00:00:00-05:00'), String(Date.UTC(2026, 10, 16, 5) / 1000))
    assert.equal(ok('DateTime', '2026-11-16'), String(Date.UTC(2026, 10, 16) / 1000))
    assert.equal(ok('DateTime', 1763251200), '1763251200')
    assert.equal(ok('DateTime', '1763251200'), '1763251200')
    assert.equal(ok('DateTime', 0), '0000000000', 'ClickHouse refuses "0"; it reads 5 or more digits as epoch seconds')
    assert.equal(ok('DateTime', '1970-01-01T00:00:01Z'), '0000000001')
    for (const v of ['2026-11-16T05:00:00', 'yesterday', 'now()', -1, '99999999999']) bad('DateTime', v)
  })

  test('String values are escaped the way ClickHouse reads HTTP parameters', () => {
    assert.equal(escapeStringParam('a\\b'), 'a\\\\b')
    assert.equal(escapeStringParam('a\tb\nc\rd\0'), 'a\\tb\\nc\\rd\\0')
    assert.equal(ok('String', "it's {x:String}"), "it's {x:String}")
    assert.equal(ok('String', 42), '42')
    bad('String', { a: 1 })
  })

  test('String values may fill 120000 URL-encoded characters, so a long session node list fits', () => {
    const nodes = Array.from({ length: 3000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(
      ',',
    )
    assert.equal(ok('String', nodes), nodes)
    assert.equal(ok('String', 'x'.repeat(120_000)).length, 120_000)
    bad('String', 'x'.repeat(120_001))
    assert.equal(ok('String', 'é'.repeat(20_000)).length, 20_000, 'each é is %C3%A9')
    bad('String', 'é'.repeat(20_001))
    bad('String', '\\'.repeat(20_001))
  })

  test('Identifier never comes from a plain parameter', () => {
    bad('Identifier', 'project')
  })
})

describe('parameters through the API', () => {
  let app
  before(async () => {
    app = await startApp()
  })
  after(() => app.close())

  const run = (params, name = 'typed') => call(app.base, '/api/query', { method: 'POST', body: { name, params } })
  const good = { label: 'hello\tworld', day: '2026-11-16', ratio: 0.5, flag: true }

  test('valid values reach ClickHouse as param_<name>, never in the SQL text', async () => {
    const res = await run(good)
    assert.equal(res.status, 200, res.text)
    const sent = app.ch.requests.at(-1)
    assert.equal(sent.params.get('param_top'), '25', 'header default')
    assert.equal(sent.params.get('param_label'), 'hello\\tworld')
    assert.equal(sent.params.get('param_day'), '2026-11-16')
    assert.equal(sent.params.get('param_ratio'), '0.5')
    assert.equal(sent.params.get('param_flag'), 'true')
    assert.ok(!sent.body.includes('hello'))
  })

  test('a wrong type, an unknown name or a missing required value is refused before ClickHouse', async () => {
    const before = app.ch.requests.length
    for (const [params, pattern] of [
      [{ ...good, top: 'ten' }, /top \(UInt32\)/],
      [{ ...good, top: -5 }, /top \(UInt32\)/],
      [{ ...good, day: 'tomorrow' }, /day \(Date\)/],
      [{ ...good, extra: 1 }, /no parameter "extra"/],
      [{ day: '2026-11-16', ratio: 1, flag: false }, /label is required/],
      [[1, 2], /params must be an object/],
    ]) {
      const res = await run(params)
      assert.equal(res.status, 400, JSON.stringify(params))
      assert.match(res.json.error, pattern)
    }
    assert.equal(app.ch.requests.length, before)
  })

  test('filter parameters get defaults when the request leaves them out', async () => {
    const res = await call(app.base, '/api/query', { method: 'POST', body: { name: 'by_group' } })
    assert.equal(res.status, 200, res.text)
    const sent = app.ch.requests.at(-1)
    const from = Number(sent.params.get('param_from'))
    assert.ok(Math.abs(from - (Date.now() / 1000 - 30 * 86400)) < 120, 'from defaults to 30 days ago')
    assert.equal(sent.params.get('param_project'), '')
  })
})
