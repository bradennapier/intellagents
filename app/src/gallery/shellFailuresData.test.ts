import { describe, expect, it } from 'vitest'
import { FailureGroup, ShellCause } from './search'
import { buildShellFailures, causeAction } from './shellFailuresData'

const row = (grp: string, cause: string, head: string, failures: number, runs: number, examples: string[] = []) => ({
  grp,
  cause,
  head,
  failures,
  runs,
  total_runs: 400,
  examples,
})

describe('buildShellFailures', () => {
  it('totals the failures and keeps every run of the filters', () => {
    const data = buildShellFailures([
      row(FailureGroup.Claude, ShellCause.TestFailure, 'pnpm test', 6, 30, ['2 failed']),
      row(FailureGroup.Codex, ShellCause.TestFailure, 'pnpm test', 2, 30),
      row(FailureGroup.NotErrors, ShellCause.NoMatch, 'rg', 9, 50),
    ])
    expect(data.totalRuns).toBe(400)
    expect(data.totalFailed).toBe(17)
    expect(data.causes[0]).toEqual({ group: FailureGroup.NotErrors, cause: ShellCause.NoMatch, failures: 9 })
    expect(data.commands[1]).toMatchObject({
      head: 'pnpm test',
      failures: 6,
      runs: 30,
      rate: 0.2,
      examples: ['2 failed'],
    })
  })

  it('offers the 5 causes with the most real failures, over both agents, never "Other" or not-real errors', () => {
    const data = buildShellFailures([
      row(FailureGroup.Claude, ShellCause.Other, 'npx', 50, 60),
      row(FailureGroup.NotErrors, ShellCause.NoExitCode, 'git push', 40, 45),
      row(FailureGroup.Claude, ShellCause.PathMissing, 'cat', 3, 10),
      row(FailureGroup.Codex, ShellCause.PathMissing, 'ls', 4, 10),
      row(FailureGroup.Claude, ShellCause.TestFailure, 'pnpm test', 6, 30),
      row(FailureGroup.Claude, ShellCause.GitRefused, 'git push', 5, 45),
      row(FailureGroup.Claude, ShellCause.LintOrFormat, 'pnpm lint', 4, 8),
      row(FailureGroup.Claude, ShellCause.ScriptError, 'python3', 2, 9),
      row(FailureGroup.Claude, ShellCause.Timeout, 'pnpm build', 1, 9),
    ])
    expect(data.fixes.map((fix) => [fix.cause, fix.failures])).toEqual([
      [ShellCause.PathMissing, 7],
      [ShellCause.TestFailure, 6],
      [ShellCause.GitRefused, 5],
      [ShellCause.LintOrFormat, 4],
      [ShellCause.ScriptError, 2],
    ])
    expect(data.fixes[0]?.action).toBe(causeAction(ShellCause.PathMissing))
    expect(causeAction(ShellCause.Other)).toContain('example lines')
  })

  it('rejects a group that the card does not know and a count that is not a number', () => {
    expect(() => buildShellFailures([row('Some group', ShellCause.Other, 'x', 1, 1)])).toThrow('unknown group')
    expect(() => buildShellFailures([{ ...row(FailureGroup.Claude, ShellCause.Other, 'x', 1, 1), runs: '1' }])).toThrow(
      'runs',
    )
  })

  it('gives no totals for no rows', () => {
    expect(buildShellFailures([])).toMatchObject({ totalRuns: 0, totalFailed: 0, causes: [], fixes: [] })
  })
})
