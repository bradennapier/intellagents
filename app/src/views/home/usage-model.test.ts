import { describe, expect, it } from 'vitest'
import { Dimension, Metric } from '../../data/metrics'
import { NEUTRAL } from '../../gallery/palette'
import {
  dailyStacks,
  dayRange,
  effectiveChoice,
  heatCells,
  HomeMetric,
  HomeSplit,
  modelPlan,
  OTHER_KEY,
  projectPlan,
  rankRowLabel,
  shareExact,
  shares,
  shareShort,
  shareWithUnit,
  TOKEN_TYPE_PLAN,
  trendsSearchFor,
} from './usage-model'

const model = (key: string, fresh: number, requests = fresh) => ({
  slice: 'model',
  key,
  fresh_tokens: fresh,
  requests,
  tool_calls: 0,
  sessions: 1,
})

describe(effectiveChoice.name, () => {
  it('draws fresh tokens split by model by default', () => {
    expect(effectiveChoice(undefined, undefined, false)).toEqual({
      metric: HomeMetric.FreshTokens,
      split: HomeSplit.Model,
      tokenTypeAllowed: true,
    })
  })

  it('falls back to fresh tokens when the range has no cost', () => {
    expect(effectiveChoice(HomeMetric.Cost, HomeSplit.Agent, false).metric).toBe(HomeMetric.FreshTokens)
    expect(effectiveChoice(HomeMetric.Cost, HomeSplit.Agent, true).metric).toBe(HomeMetric.Cost)
  })

  it('splits by model when token type does not fit the metric', () => {
    expect(effectiveChoice(HomeMetric.Requests, HomeSplit.TokenType, false)).toMatchObject({
      split: HomeSplit.Model,
      tokenTypeAllowed: false,
    })
  })

  it('keeps tool errors and turns token type off for them', () => {
    expect(effectiveChoice(HomeMetric.ToolErrors, HomeSplit.TokenType, false)).toEqual({
      metric: HomeMetric.ToolErrors,
      split: HomeSplit.Model,
      tokenTypeAllowed: false,
    })
    expect(effectiveChoice(HomeMetric.ToolErrors, HomeSplit.Agent, true).split).toBe(HomeSplit.Agent)
  })
})

describe(trendsSearchFor.name, () => {
  it('opens the token parts with no split for token type', () => {
    expect(trendsSearchFor(effectiveChoice(HomeMetric.FreshTokens, HomeSplit.TokenType, false))).toStrictEqual({
      metric: Metric.TokenParts,
    })
  })

  it('keeps the metric and gives the agent split as the harness dimension', () => {
    expect(trendsSearchFor(effectiveChoice(HomeMetric.ToolErrors, HomeSplit.Agent, false))).toStrictEqual({
      metric: Metric.ToolErrors,
      split: Dimension.Harness,
    })
  })
})

describe(modelPlan.name, () => {
  const colors = [
    model('claude-opus-5-5', 900),
    model('claude-fable-5-2', 50),
    model('gpt-6.1-sol', 30),
    model('z-ai/glm-5.3', 20),
    model('', 0, 80),
  ]

  it('keeps the colors of a model when the metric changes', () => {
    const byFresh = modelPlan(colors, colors, HomeMetric.FreshTokens, 6)
    const byRequests = modelPlan(colors, colors, HomeMetric.Requests, 6)
    const color = (plan: typeof byFresh, key: string) => plan.list.find((entry) => entry.key === key)?.color
    expect(color(byFresh, 'claude-opus-5-5')).toBe(color(byRequests, 'claude-opus-5-5'))
    expect(color(byFresh, 'gpt-6.1-sol')).toBe(color(byRequests, 'gpt-6.1-sol'))
  })

  it('puts a model without a family color in "Other", and "Other" last in gray', () => {
    const plan = modelPlan(colors, colors, HomeMetric.FreshTokens, 6)
    expect(plan.seriesOf('z-ai/glm-5.3')).toBe(OTHER_KEY)
    expect(plan.seriesOf('')).toBe(OTHER_KEY)
    expect(plan.list.at(-1)).toMatchObject({ key: OTHER_KEY, color: NEUTRAL })
  })

  it('gives the second version of Fable and GPT another hue, and puts the GPT one under Opus', () => {
    const rows = [
      model('claude-opus-5-5', 900),
      model('claude-fable-5-2', 50),
      model('claude-fable-5-1', 40),
      model('gpt-6.1-sol', 30),
      model('gpt-6-astra', 20),
    ]
    const plan = modelPlan(rows, rows, HomeMetric.FreshTokens, 6)
    expect(plan.list.find((entry) => entry.key === 'claude-fable-5-2')?.color).toBe('var(--family-fable-1)')
    expect(plan.list.find((entry) => entry.key === 'claude-fable-5-1')?.color).toBe('var(--series-4)')
    expect(plan.list.map((entry) => entry.key)).toEqual([
      'gpt-6-astra',
      'claude-opus-5-5',
      'gpt-6.1-sol',
      'claude-fable-5-2',
      'claude-fable-5-1',
      OTHER_KEY,
    ])
    expect(plan.list[0]?.color).toBe('var(--series-8)')
  })

  it('gives no color step to a newer id with a tiny share, so the busy version keeps the family color', () => {
    const rows = [model('claude-opus-5-5', 100_000), model('gpt-6.1-sol', 5_000), model('gpt-6.2-astra', 1, 1)]
    const plan = modelPlan(rows, rows, HomeMetric.FreshTokens, 6)
    expect(plan.list.find((entry) => entry.key === 'gpt-6.1-sol')?.color).toBe('var(--family-gpt-1)')
    expect(plan.seriesOf('gpt-6.2-astra')).toBe(OTHER_KEY)
  })

  it('keeps only the largest models for the drawn metric', () => {
    const plan = modelPlan(colors, colors, HomeMetric.FreshTokens, 2)
    expect(plan.list.map((entry) => entry.key)).toEqual(['claude-opus-5-5', 'claude-fable-5-2', OTHER_KEY])
  })
})

describe(projectPlan.name, () => {
  it('gives the project slots by fresh tokens, whatever the drawn metric', () => {
    const rows = [
      { key: 'a', fresh_tokens: 10, requests: 900 },
      { key: 'b', fresh_tokens: 500, requests: 1 },
    ]
    const plan = projectPlan(rows, rows, HomeMetric.Requests, 6)
    expect(plan.list.find((entry) => entry.key === 'b')?.color).toBe('var(--series-1)')
    expect(plan.list.find((entry) => entry.key === 'a')?.color).toBe('var(--series-2)')
  })
})

describe(dailyStacks.name, () => {
  const plan = modelPlan([model('claude-opus-5-5', 10)], [model('claude-opus-5-5', 10)], HomeMetric.FreshTokens, 6)

  it('keeps a gap day on the axis with no bar', () => {
    const stacks = dailyStacks(
      [
        { day: '2026-11-14', key: 'claude-opus-5-5', fresh_tokens: 5 },
        { day: '2026-11-16', key: 'claude-opus-5-5', fresh_tokens: 7 },
        { day: '2026-11-16', key: 'z-ai/glm-5.3', fresh_tokens: 1 },
      ],
      plan,
      HomeMetric.FreshTokens,
      false,
    )
    expect(stacks.days).toEqual(['2026-11-14', '2026-11-15', '2026-11-16'])
    expect(stacks.totals.get('2026-11-15')).toBe(0)
    expect(stacks.totals.get('2026-11-16')).toBe(8)
    expect(stacks.series.map((entry) => entry.key)).toEqual(['claude-opus-5-5', OTHER_KEY])
  })

  it('draws one bar for one day', () => {
    expect(
      dailyStacks([{ day: '2026-11-16', key: 'claude-opus-5-5', fresh_tokens: 3 }], plan, HomeMetric.FreshTokens, false)
        .days,
    ).toEqual(['2026-11-16'])
  })

  it('splits fresh tokens into the three token types from the columns', () => {
    const stacks = dailyStacks(
      [
        {
          day: '2026-11-16',
          key: 'codex',
          input_tokens: 1,
          cache_write_tokens: 2,
          output_tokens: 3,
          cache_read_tokens: 99,
        },
      ],
      TOKEN_TYPE_PLAN,
      HomeMetric.FreshTokens,
      true,
    )
    expect(stacks.totals.get('2026-11-16')).toBe(6)
  })
})

describe(shares.name, () => {
  const colors = [model('claude-opus-5-5', 990), model('claude-fable-5-2', 5), model('gpt-6.1-sol', 5)]

  it('folds a slice under 1% into "Other"', () => {
    const result = shares(colors, modelPlan(colors, colors, HomeMetric.FreshTokens, 5), HomeMetric.FreshTokens, {
      minShare: 0.01,
    })
    expect(result.parts.map((part) => part.key)).toEqual(['claude-opus-5-5', OTHER_KEY])
    expect(result.parts[1]?.share).toBeCloseTo(0.01)
    expect(result.total).toBe(1000)
  })

  it('sums the tool calls of each part and folds them into "Other" with the part', () => {
    const tools = (key: string, fresh: number, calls: number, errors: number) => ({
      ...model(key, fresh),
      tool_calls: calls,
      tool_errors: errors,
    })
    const rows = [
      tools('claude-opus-5-5', 900, 2000, 200),
      tools('claude-fable-5-2', 50, 40, 1),
      tools('z-ai/glm-5.3', 20, 30, 2),
      tools('gpt-6-astra', 30, 78, 0),
    ]
    const result = shares(rows, modelPlan(rows, rows, HomeMetric.ToolErrors, 5), HomeMetric.ToolErrors, {
      minShare: 0.01,
    })
    expect(result.parts.map(({ key, value, calls }) => ({ key, value, calls }))).toEqual([
      { key: 'claude-opus-5-5', value: 200, calls: 2000 },
      { key: OTHER_KEY, value: 3, calls: 148 },
    ])
    expect(result).toMatchObject({ total: 203, calls: 2148 })
  })
})

describe('share values', () => {
  it('writes tool errors with their tool calls', () => {
    expect(shareShort(HomeMetric.ToolErrors, { value: 15, calls: 176 })).toBe('15 of 176')
    expect(shareWithUnit(HomeMetric.ToolErrors, { value: 15, calls: 176 })).toBe('15 of 176 tool calls')
    expect(shareExact(HomeMetric.ToolErrors, { value: 1234, calls: 5678 })).toBe('1,234 of 5,678 tool calls')
  })

  it('names a rank row with its visible text first, then the unit', () => {
    const part = { label: 'storefront', value: 1_200_000, calls: 0, share: 0.34 }
    const name = rankRowLabel(HomeMetric.FreshTokens, part)
    expect(name.startsWith('storefront 1.2M 34%')).toBe(true)
    expect(name).toContain('1.2M fresh tokens')
    const errors = rankRowLabel(HomeMetric.ToolErrors, { label: 'billing-api', value: 15, calls: 176, share: 0.03 })
    expect(errors.startsWith('billing-api 15 of 176 3.0%')).toBe(true)
    expect(errors).toContain('15 of 176 tool calls')
    expect(rankRowLabel(HomeMetric.Cost, { label: 'docs', value: 41.2, calls: 0, share: 0.5 })).toContain('of the cost')
  })

  it('writes the other metrics with no tool calls', () => {
    expect(shareWithUnit(HomeMetric.Sessions, { value: 15, calls: 176 })).toBe('15 sessions')
    expect(shareExact(HomeMetric.ToolCalls, { value: 1234, calls: 1234 })).toBe('1,234')
  })
})

describe(heatCells.name, () => {
  it('has all 168 cells and steps by the peak', () => {
    const heat = heatCells(
      [
        { dow: 1, hour: 9, requests: 10 },
        { dow: 7, hour: 23, requests: 1 },
      ],
      HomeMetric.Requests,
    )
    expect(heat.cells).toHaveLength(168)
    expect(heat.cells.find((cell) => cell.dow === 1 && cell.hour === 9)?.step).toBe(7)
    expect(heat.cells.find((cell) => cell.dow === 7 && cell.hour === 23)?.step).toBe(1)
    expect(heat.cells.find((cell) => cell.dow === 2 && cell.hour === 0)?.step).toBe(0)
  })
})

describe(dayRange.name, () => {
  it('includes both ends', () => {
    expect(dayRange('2026-10-31', '2026-11-02')).toEqual(['2026-10-31', '2026-11-01', '2026-11-02'])
  })
})
