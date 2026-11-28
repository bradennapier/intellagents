import { describe, expect, it } from 'vitest'
import { ChartKind } from '../shared/contract'
import { validateChartColumns } from './charts'
import { normalizeTag } from './tags'

describe('tags', () => {
  it.each([
    [' Code Review ', 'code-review'],
    ['Café & API', 'cafe-api'],
    ['foo___bar', 'foo-bar'],
    ['A---B', 'a-b'],
    ['x', 'x'],
    ['a'.repeat(40), 'a'.repeat(40)],
  ])('normalizes %s', (input, output) => expect(normalizeTag(input)).toBe(output))
  it.each(['', '---', '你好', 'a'.repeat(41)])('refuses an invalid normalized tag %s', (input) =>
    expect(() => normalizeTag(input)).toThrow(),
  )
})

describe('chart columns', () => {
  const columns = [
    { name: 'day', type: 'Date' },
    { name: 'tokens', type: 'UInt64' },
    { name: 'model', type: 'String' },
  ]
  it.each(Object.values(ChartKind))('accepts %s with known fields', (kind) => {
    const chart = { kind, x: 'day', y: 'tokens', series: 'model', logX: false, logY: true }
    expect(validateChartColumns(chart, columns)).toEqual(chart)
  })
  it.each([{ x: 'missing' }, { y: 'missing' }, { series: 'missing' }])('refuses a missing column %j', (override) => {
    expect(() => validateChartColumns({ kind: ChartKind.Bar, x: 'day', y: 'tokens', ...override }, columns)).toThrow(
      'not a result column',
    )
  })
  it('refuses an invalid chart shape', () =>
    expect(() => validateChartColumns({ kind: 'pie', x: 'day', y: 'tokens' }, columns)).toThrow())
})
