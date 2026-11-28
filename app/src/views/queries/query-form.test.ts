import { describe, expect, it } from 'vitest'
import type { QueryInfo, QueryParam } from '../../data/catalog'
import {
  InputType,
  inputType,
  isSameSearch,
  missingRequired,
  ParamControl,
  paramControl,
  paramLabel,
  runValues,
  searchPatch,
} from './query-form'

const QUERY: QueryInfo = {
  name: 'shell_programs',
  title: 'Shell programs',
  description: '',
  params: [
    { name: 'from', type: 'DateTime', label: null, default: null, filter: true },
    { name: 'top', type: 'UInt32', label: 'Programs to show', default: '40', filter: false },
    { name: 'q', type: 'String', label: null, default: null, filter: false },
  ],
  group: { options: ['project', 'model'], default: 'project' },
  split: null,
  sort: null,
  metric: null,
  paged: 0,
  hidden: false,
  error: null,
}

describe('runValues', () => {
  it('takes valid URL values and falls back to the defaults', () => {
    expect(runValues(QUERY, {})).toEqual({ group: 'project', top: '40', q: '' })
    expect(runValues(QUERY, { group: 'model', 'p.top': '5', 'p.q': 'git' })).toEqual({
      group: 'model',
      top: '5',
      q: 'git',
    })
  })

  it('ignores an identifier value that is not an option, and never lists filter params', () => {
    const values = runValues(QUERY, { group: 'host', 'p.from': 'x' })
    expect(values.group).toBe('project')
    expect(values).not.toHaveProperty('from')
  })
})

describe('searchPatch', () => {
  const read = (fields: Record<string, string>) => (name: string) => fields[name] ?? ''

  it('clears keys at their default or empty, and keeps changed values', () => {
    expect(searchPatch(QUERY, read({ group: 'project', 'p.top': '40', 'p.q': '' }))).toEqual({
      group: undefined,
      'p.top': undefined,
      'p.q': undefined,
    })
    expect(searchPatch(QUERY, read({ group: 'model', 'p.top': ' 7 ', 'p.q': 'git' }))).toEqual({
      group: 'model',
      'p.top': '7',
      'p.q': 'git',
    })
  })

  it('tells when a patch leaves the URL as it is', () => {
    const patch = searchPatch(QUERY, read({ group: 'model', 'p.top': '40', 'p.q': '' }))
    expect(isSameSearch({ group: 'model', range: '7d' }, patch)).toBe(true)
    expect(isSameSearch({ group: 'model', 'p.q': 'git' }, patch)).toBe(false)
  })
})

describe('missingRequired', () => {
  it('lists own params with no default and no value only', () => {
    expect(missingRequired(QUERY, runValues(QUERY, {})).map((param) => param.name)).toEqual(['q'])
    expect(missingRequired(QUERY, runValues(QUERY, { 'p.q': 'git' }))).toEqual([])
  })
})

describe('inputType', () => {
  it('maps ClickHouse types to input types', () => {
    expect(inputType('UInt32')).toBe(InputType.Number)
    expect(inputType('Float64')).toBe(InputType.Number)
    expect(inputType('Date')).toBe(InputType.Date)
    expect(inputType('DateTime')).toBe(InputType.Text)
    expect(inputType('String')).toBe(InputType.Text)
  })
})

describe(paramControl.name, () => {
  const param = (name: string, label: string): QueryParam => ({
    name,
    label,
    type: 'UInt64',
    default: '0',
    filter: false,
  })
  const all = [
    param('asc', 'Smallest first (1 = yes)'),
    param('min_subagents', 'Subagents at least'),
    param('max_subagents', 'Subagents below (0 = no limit)'),
    param('top', 'Sessions to show'),
  ]

  it('makes 0-or-1 values a checkbox and puts both bounds of a no-limit pair in the limits', () => {
    expect(all.map((entry) => paramControl(entry, all))).toEqual([
      ParamControl.Checkbox,
      ParamControl.Limit,
      ParamControl.Limit,
      ParamControl.Field,
    ])
  })

  it('drops the value notes from the label', () => {
    expect(paramLabel(param('asc', 'Smallest first (1 = yes)'))).toBe('Smallest first')
    expect(paramLabel(param('max_duration_s', 'Duration below (seconds, 0 = no limit)'))).toBe(
      'Duration below (seconds)',
    )
    expect(paramLabel(param('max_subagents', 'Subagents below (0 = no limit)'))).toBe('Subagents below')
    expect(paramLabel(param('texts', '1 = include the prompt and reply text'))).toBe(
      'Include the prompt and reply text',
    )
  })
})
