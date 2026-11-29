import { describe, expect, it } from 'vitest'
import { FilterOrigin } from '../../shell/filters'
import { SessionSort } from '../sessions/sessions-model'
import { FailureGroup, ShellCause } from '../../gallery/search'
import {
  hiddenSessions,
  HomeErrors,
  HomeSessions,
  homeTotals,
  sessionsParams,
  sessionsSummary,
  sessionsTitle,
  shellErrorRows,
  type TotalCell,
  totalCells,
} from './home-model'
import { homeSearchSchema } from './search'

const parts = (input: number, cacheWrite: number, cacheRead: number, output: number) => ({
  input_tokens: input,
  cache_write_tokens: cacheWrite,
  cache_read_tokens: cacheRead,
  output_tokens: output,
})

describe('homeTotals', () => {
  it('sums the harness rows and keeps the four parts apart', () => {
    const totals = homeTotals([
      {
        sessions: 2,
        subagents: 1,
        prompts: 5,
        tool_calls: 10,
        tool_errors: 1,
        requests: 4,
        fresh_tokens: 30,
        ...parts(10, 10, 80, 10),
      },
      {
        sessions: 1,
        subagents: 0,
        prompts: 2,
        tool_calls: 3,
        tool_errors: 0,
        requests: 1,
        fresh_tokens: 5,
        ...parts(0, 0, 100, 5),
      },
    ])
    expect(totals.sessions).toBe(3)
    expect(totals.parts).toEqual(parts(10, 10, 180, 15))
    expect(totals.avgContext).toBe(200 / 5)
    expect(totals.cachedShare).toBeCloseTo(180 / 200)
    expect(totals.freshTokens).toBe(35)
  })

  it('has no average context and no share without requests or input', () => {
    const totals = homeTotals([])
    expect(totals.avgContext).toBe(0)
    expect(totals.cachedShare).toBeNull()
  })
})

describe('hiddenSessions', () => {
  const rows = [
    { origin: 'interactive', automation: '', sessions: 40 },
    { origin: 'automated', automation: 'script', sessions: 3 },
    { origin: 'automated', automation: 'security-review', sessions: 2 },
  ]

  it('counts the automated sessions behind the default filter, with their kinds', () => {
    expect(hiddenSessions(rows, FilterOrigin.Interactive)).toEqual({
      count: 5,
      hidden: 'automated',
      kinds: '3 scripts, 2 security reviews',
    })
  })

  it('counts the interactive sessions behind the automated filter', () => {
    expect(hiddenSessions(rows, FilterOrigin.Automated)).toEqual({ count: 40, hidden: 'interactive', kinds: '' })
  })

  it('hides nothing for all sessions, or when the other origin is empty', () => {
    expect(hiddenSessions(rows, FilterOrigin.All)).toBeNull()
    expect(hiddenSessions(rows.slice(0, 1), FilterOrigin.Interactive)).toBeNull()
  })
})

describe(totalCells.name, () => {
  const row = (sessions: number, cacheRead: number) => ({
    sessions,
    subagents: 0,
    prompts: 0,
    tool_calls: 0,
    tool_errors: 0,
    requests: 1,
    fresh_tokens: 0,
    ...parts(100 - cacheRead, 0, cacheRead, 0),
  })
  const cell = (cells: TotalCell[], label: string) => cells.find((entry) => entry.label === label)

  it('compares each count with the previous period of the same length', () => {
    const cells = totalCells(homeTotals([row(112, 50)]), homeTotals([row(100, 40)]), 'previous 30 days')
    expect(cell(cells, 'Sessions')).toMatchObject({
      display: '112',
      exact: '112 sessions, 0 subagents, 0 prompts',
      change: '+12%',
    })
    expect(cell(cells, 'Cache reads')?.change).toBe('+25%')
  })

  it('has no change line without a previous period', () => {
    expect(totalCells(homeTotals([row(5, 0)]), null, null).every((entry) => entry.change === null)).toBe(true)
  })

  it('says when the previous period had none', () => {
    expect(
      cell(totalCells(homeTotals([row(5, 0)]), homeTotals([row(0, 0)]), 'previous 7 days'), 'Sessions')?.change,
    ).toBe('From 0')
  })
})

describe('totalCells cost', () => {
  const totals = homeTotals([])
  it('adds a cost cell only when the range has a cost', () => {
    expect(totalCells(totals, null, null, { now: 0, before: null }).some((entry) => entry.label === 'Cost')).toBe(false)
    expect(
      totalCells(totals, totals, 'previous 7 days', { now: 41.2, before: 20.6 }).find(
        (entry) => entry.label === 'Cost',
      ),
    ).toMatchObject({ display: '$41.20', change: '+100%' })
  })

  it('says when the previous period had no cost: telemetry started later', () => {
    expect(
      totalCells(totals, totals, 'previous 7 days', { now: 3, before: 0 }).find((entry) => entry.label === 'Cost')
        ?.change,
    ).toBe('None before')
  })

  it('shows the 8 cells that answer "how much"', () => {
    expect(totalCells(totals, null, null, { now: 1, before: null }).map((entry) => entry.label)).toEqual([
      'Sessions',
      'Fresh tokens',
      'Output tokens',
      'Cache reads',
      'Requests',
      'Tool calls',
      'Tool errors',
      'Cost',
    ])
  })
})

describe('the sessions order', () => {
  it('sorts Largest by fresh tokens and keeps the query default for Newest', () => {
    expect(sessionsParams(HomeSessions.Largest)).toEqual({ sort: SessionSort.FreshTokens })
    expect(sessionsParams(HomeSessions.Newest)).toEqual({})
  })

  it('gives the same params object on each call, so the query key and the memos stay stable', () => {
    expect(sessionsParams(HomeSessions.Largest)).toBe(sessionsParams(HomeSessions.Largest))
    expect(sessionsParams(HomeSessions.Newest)).toBe(sessionsParams(HomeSessions.Newest))
  })

  it('names the list for the Ask title and the list label', () => {
    expect(sessionsTitle(HomeSessions.Newest)).toBe('Recent sessions')
    expect(sessionsTitle(HomeSessions.Largest)).toBe('Largest sessions')
  })

  it('adds the fresh tokens of each tree to the Ask summary only for Largest', () => {
    const rows = [
      { title: 'Fix the cart', project: 'storefront', session_id: 'a1', fresh_tokens: 200_600 },
      { title: '', project: '', session_id: 'b2', fresh_tokens: '97500' },
    ]
    expect(sessionsSummary(rows, HomeSessions.Largest)).toBe(
      'Fix the cart (storefront, a1, 200,600 fresh tokens); (no prompt) (No project, b2, 97,500 fresh tokens)',
    )
    expect(sessionsSummary(rows, HomeSessions.Newest)).toBe(
      'Fix the cart (storefront, a1); (no prompt) (No project, b2)',
    )
  })

  it('reads the order from the URL and drops an unknown value', () => {
    expect(homeSearchSchema.parse({ sessions: 'largest' })).toEqual({ sessions: HomeSessions.Largest })
    expect(homeSearchSchema.parse({ sessions: 'x' })).toEqual({})
    expect(homeSearchSchema.parse({})).toEqual({})
  })
})

describe('shellErrorRows', () => {
  const row = (grp: string, cause: string, head: string, failures: number, runs: number) => ({
    grp,
    cause,
    head,
    failures,
    runs,
  })

  it('sums the failures of a head over its causes and takes its runs once', () => {
    const rows = [
      row(FailureGroup.Claude, ShellCause.TestFailure, 'uv run', 2, 18),
      row(FailureGroup.Claude, ShellCause.ScriptError, 'uv run', 1, 18),
      row(FailureGroup.Claude, ShellCause.Other, 'uv run', 1, 18),
      row(FailureGroup.Codex, ShellCause.TestFailure, 'uv run', 1, 18),
      row(FailureGroup.Codex, ShellCause.Other, 'uv run', 1, 18),
      row(FailureGroup.Claude, ShellCause.PathMissing, 'cat', 1, 3),
    ]
    expect(shellErrorRows(rows).rows).toEqual([
      { key: 'uv run', failed: 6, commands: 18, fail_rate: 6 / 18 },
      { key: 'cat', failed: 1, commands: 3, fail_rate: 1 / 3 },
    ])
  })

  it('leaves out the not-real errors and counts them by cause', () => {
    const view = shellErrorRows([
      row(FailureGroup.NotErrors, ShellCause.NoMatch, 'rg', 4, 20),
      row(FailureGroup.NotErrors, ShellCause.NoExitCode, 'git push', 2, 5),
      row(FailureGroup.NotErrors, ShellCause.NoExitCode, 'rm', 1, 2),
      row(FailureGroup.Claude, ShellCause.GitRefused, 'git push', 1, 5),
    ])
    expect(view.rows).toEqual([{ key: 'git push', failed: 1, commands: 5, fail_rate: 0.2 }])
    expect(view.noMatch).toBe(4)
    expect(view.noExitCode).toBe(3)
  })

  it('reads the view from the URL and drops an unknown value', () => {
    expect(homeSearchSchema.parse({ errors: 'command' })).toEqual({ errors: HomeErrors.Command })
    expect(homeSearchSchema.parse({ errors: 'x' })).toEqual({})
  })
})
