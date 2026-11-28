import { describe, expect, it } from 'vitest'
import type { QueryInfo } from '../../data/catalog'
import { CompareQuery, Dimension, Metric, NO_SPLIT } from '../../data/metrics'
import {
  compareParams,
  compareSearch,
  explainValue,
  nextCompare,
  queryTop,
  resolveCompare,
  resultTitle,
  tableColumns,
  TIME_TOP_MIN,
} from './compare-model'

const tokensGroups = new Set([
  Dimension.Project,
  Dimension.Model,
  Dimension.AgentType,
  Dimension.Day,
  Dimension.Week,
  Dimension.Origin,
])

function query(name: string, options: string[], fallback: string): QueryInfo {
  const identifier = { options, default: fallback }
  return {
    name,
    title: name,
    description: '',
    params: [],
    group: identifier,
    split: identifier,
    sort: null,
    metric: null,
    paged: 0,
    hidden: false,
    error: null,
  }
}

const catalog = new Map<string, QueryInfo>([
  [CompareQuery.Tokens, query(CompareQuery.Tokens, [...tokensGroups], Dimension.Project)],
  [
    CompareQuery.Shell,
    query(CompareQuery.Shell, [Dimension.Program, Dimension.Project, Dimension.Day], Dimension.Program),
  ],
  [CompareQuery.Cost, query(CompareQuery.Cost, [Dimension.Model, Dimension.Project], Dimension.Model)],
])

describe('resolveCompare', () => {
  it('takes the old defaults for absent keys', () => {
    expect(resolveCompare({}, tokensGroups, Dimension.Project)).toEqual({
      metric: Metric.TokenParts,
      dim: Dimension.Project,
      split: NO_SPLIT,
      top: '30',
    })
  })

  it('falls back to the query default for a dimension the query does not accept', () => {
    const state = resolveCompare(
      { metric: Metric.Commands, dim: Dimension.Tool },
      new Set([Dimension.Program, Dimension.Project]),
      Dimension.Program,
    )
    expect(state.dim).toBe(Dimension.Program)
  })

  it('drops a split that equals "Compare by" or that the query does not accept', () => {
    expect(
      resolveCompare({ dim: Dimension.Model, split: Dimension.Model }, tokensGroups, Dimension.Project).split,
    ).toBe(NO_SPLIT)
    expect(resolveCompare({ dim: Dimension.Model, split: Dimension.Tool }, tokensGroups, Dimension.Project).split).toBe(
      NO_SPLIT,
    )
    expect(
      resolveCompare({ dim: Dimension.Model, split: Dimension.Project }, tokensGroups, Dimension.Project).split,
    ).toBe(Dimension.Project)
  })

  it('keeps the URL values while the catalog loads', () => {
    expect(resolveCompare({ dim: Dimension.Tool, split: Dimension.Host }, new Set(), Dimension.Project)).toMatchObject({
      dim: Dimension.Tool,
      split: Dimension.Host,
    })
  })
})

describe('nextCompare', () => {
  it('checks the current dimension and split against the new metric query', () => {
    const state = resolveCompare({ dim: Dimension.AgentType, split: Dimension.Origin }, tokensGroups, Dimension.Project)
    expect(nextCompare(state, { metric: Metric.CostUsd }, catalog)).toEqual({
      metric: Metric.CostUsd,
      dim: Dimension.Model,
      split: NO_SPLIT,
      top: '30',
    })
  })

  it('clears the split when "Compare by" takes its value', () => {
    const state = resolveCompare({ dim: Dimension.Project, split: Dimension.Model }, tokensGroups, Dimension.Project)
    expect(nextCompare(state, { dim: Dimension.Model }, catalog).split).toBe(NO_SPLIT)
  })
})

describe('compareSearch', () => {
  it('leaves no split and top 30 out of the URL', () => {
    expect(compareSearch({ metric: Metric.Sessions, dim: Dimension.Model, split: NO_SPLIT, top: '30' })).toEqual({
      metric: Metric.Sessions,
      dim: Dimension.Model,
      split: undefined,
      top: undefined,
    })
    expect(
      compareSearch({ metric: Metric.Sessions, dim: Dimension.Model, split: Dimension.Origin, top: '0' }),
    ).toMatchObject({ split: Dimension.Origin, top: '0' })
  })
})

describe('queryTop', () => {
  it('keeps at least 400 buckets for days and weeks, and all values for 0', () => {
    expect(queryTop(Dimension.Day, '30')).toBe(TIME_TOP_MIN)
    expect(queryTop(Dimension.Week, '0')).toBe(0)
    expect(queryTop(Dimension.Project, '30')).toBe(30)
    expect(queryTop(Dimension.Project, '0')).toBe(0)
  })

  it('goes into the query params with the group, split and metric', () => {
    expect(compareParams({ metric: Metric.Prompts, dim: Dimension.Day, split: Dimension.Model, top: '10' })).toEqual({
      group: Dimension.Day,
      split: Dimension.Model,
      metric: Metric.Prompts,
      top: TIME_TOP_MIN,
    })
  })
})

describe('tableColumns', () => {
  const columns = [
    { name: 'key', type: 'String' },
    { name: 'key2', type: 'String' },
    { name: 'input_tokens', type: 'UInt64' },
    { name: 'cache_read_tokens', type: 'UInt64' },
    { name: 'requests', type: 'UInt64' },
    { name: 'token_parts', type: 'UInt64' },
  ]

  it('puts the metric first after the keys and never shows token_parts', () => {
    expect(tableColumns(columns, Metric.Requests, NO_SPLIT)).toEqual([
      'key',
      'requests',
      'input_tokens',
      'cache_read_tokens',
    ])
    expect(tableColumns(columns, Metric.TokenParts, Dimension.Model)).toEqual([
      'key',
      'key2',
      'input_tokens',
      'cache_read_tokens',
      'requests',
    ])
  })
})

describe('resultTitle and explainValue', () => {
  it('names the metric, the dimension and the split', () => {
    expect(resultTitle({ metric: Metric.TokenParts, dim: Dimension.Project, split: Dimension.GitBranch })).toBe(
      'Token types by project, split by branch',
    )
    expect(resultTitle({ metric: Metric.Sessions, dim: Dimension.Week, split: NO_SPLIT })).toBe(
      'Sessions by week (from Monday)',
    )
  })

  it('gives the panel an empty value for "None"', () => {
    expect(explainValue('None')).toBe('')
    expect(explainValue(null)).toBe('')
    expect(explainValue('docs-site')).toBe('docs-site')
  })
})
