/** @packageDocumentation Builds the shell failures card data from the rows of `queries/shell_failures.sql`, and checks each field before the card uses it. */
import { FailureGroup, ShellCause } from './search'

/** One cause of one failure group, most failures first. */
export interface CauseRow {
  group: FailureGroup
  cause: string
  failures: number
}

/** One command head (program and subcommand) of one group and cause. */
export interface CommandRow extends CauseRow {
  head: string
  /** Every run of the head in the filters, both agents and every result. */
  runs: number
  /** `failures` ÷ `runs`. */
  rate: number
  /** Up to 3 distinct error lines. */
  examples: readonly string[]
}

/** A cause with its failures over both agents and the change to try. */
export interface FixRow {
  cause: string
  failures: number
  action: string
}

export interface ShellFailureData {
  /** Every shell command in the filters, failed or not. */
  totalRuns: number
  totalFailed: number
  causes: readonly CauseRow[]
  commands: readonly CommandRow[]
  /** The 5 causes with the most real failures (groups {@link FailureGroup.Claude} and {@link FailureGroup.Codex}), never {@link ShellCause.Other}. */
  fixes: readonly FixRow[]
}

/** The change to try for each cause. A cause with no entry gets no action. */
const ACTIONS: Readonly<Record<string, string>> = {
  [ShellCause.Timeout]:
    'Give a long command a timeout that fits, or run it in the background and read its output later.',
  [ShellCause.NoExitCode]:
    'Check the permission rules and the hooks that stopped these calls. These calls did not run.',
  [ShellCause.ShellQuoting]:
    'Put quotes around each word that starts with =. Check that each glob matches a file, or quote it when the program reads the pattern.',
  [ShellCause.NoMatch]: 'No change needed: a search with no match is an expected result.',
  [ShellCause.CommandNotFound]:
    'Install the program, or call it through the package runner of the project (for example pnpm exec).',
  [ShellCause.TestFailure]: 'Read the first failed test. Fix the code or the test, then run only that test again.',
  [ShellCause.TypeOrBuild]: 'Run the type check or the build after each change, and fix the first error first.',
  [ShellCause.LintOrFormat]: 'Run the formatter and the linter with their fix options before the commit.',
  [ShellCause.GitRefused]: 'Pull or rebase before a push, and check the branch and the working tree first.',
  [ShellCause.ResourceLimit]:
    'Stop old processes and watchers, or free disk space and memory. Then run the command again.',
  [ShellCause.PermissionDenied]:
    'Check the file mode, the user and the sandbox rules. Do not run the command with more rights.',
  [ShellCause.PathMissing]: 'Check the path before the command runs, and use paths from the working folder.',
  [ShellCause.Network]: 'Start the service first, or check the address and the network.',
  [ShellCause.ScriptError]: 'Read the last lines of the error. Fix the script, or check its input.',
  [ShellCause.Killed]: 'Check the memory use, or split the command into smaller steps.',
  [ShellCause.SyntaxOrUsage]: 'Read the usage line of the program. Check the options and the quotes.',
  [ShellCause.NoErrorText]:
    'The command printed no error text. Run each step of the chain alone to find the step that fails.',
}

/** The action for a cause, or the advice to read the examples ({@link ShellCause.Other}). */
export const causeAction = (cause: string): string =>
  ACTIONS[cause] ?? 'No rule matched these failures. Read the example lines of each command.'

const GROUPS: ReadonlySet<string> = new Set(Object.values(FailureGroup))
const REAL_GROUPS: ReadonlySet<string> = new Set([FailureGroup.Claude, FailureGroup.Codex])

function text(row: Readonly<Record<string, unknown>>, key: string): string {
  const value = row[key]
  if (typeof value !== 'string') throw new Error(`shell_failures: ${key} must be text.`)
  return value
}
function count(row: Readonly<Record<string, unknown>>, key: string): number {
  const value = row[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error(`shell_failures: ${key} must be a number of 0 or more.`)
  return value
}
function group(row: Readonly<Record<string, unknown>>): FailureGroup {
  const value = text(row, 'grp')
  if (!GROUPS.has(value) || value === FailureGroup.All) throw new Error(`shell_failures: unknown group "${value}".`)
  return value as FailureGroup
}

/** Card data per result rows array, so a page render does not build it again and the card keeps its memos. */
const built = new WeakMap<object, ShellFailureData>()

/** {@link buildShellFailures} with one result per rows array. */
export function shellFailuresOf(rows: readonly Readonly<Record<string, unknown>>[]): ShellFailureData {
  const cached = built.get(rows)
  if (cached) return cached
  const data = buildShellFailures(rows)
  built.set(rows, data)
  return data
}

/**
 * The card data from the `shell_failures` rows (one row per group, cause and head).
 * - Throws on a field of the wrong kind or an unknown group, so a changed query fails inside the card's error boundary.
 * - `total_runs` holds the same value on every row: all shell commands in the filters.
 */
export function buildShellFailures(rows: readonly Readonly<Record<string, unknown>>[]): ShellFailureData {
  const commands: CommandRow[] = rows.map((row) => {
    const failures = count(row, 'failures')
    const runs = count(row, 'runs')
    const examples = row.examples
    if (!Array.isArray(examples) || !examples.every((line) => typeof line === 'string'))
      throw new Error('shell_failures: examples must be a list of text.')
    return {
      group: group(row),
      cause: text(row, 'cause'),
      head: text(row, 'head'),
      failures,
      runs,
      rate: runs > 0 ? failures / runs : 0,
      examples,
    }
  })
  const causeTotals = new Map<string, CauseRow>()
  const fixTotals = new Map<string, number>()
  for (const row of commands) {
    const key = `${row.group}:${row.cause}`
    const entry = causeTotals.get(key) ?? { group: row.group, cause: row.cause, failures: 0 }
    entry.failures += row.failures
    causeTotals.set(key, entry)
    if (REAL_GROUPS.has(row.group) && row.cause !== ShellCause.Other)
      fixTotals.set(row.cause, (fixTotals.get(row.cause) ?? 0) + row.failures)
  }
  const first = rows[0]
  return {
    totalRuns: first ? count(first, 'total_runs') : 0,
    totalFailed: commands.reduce((total, row) => total + row.failures, 0),
    causes: [...causeTotals.values()].sort((a, b) => b.failures - a.failures || a.cause.localeCompare(b.cause)),
    commands: commands.sort((a, b) => b.failures - a.failures || a.head.localeCompare(b.head)),
    fixes: [...fixTotals.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([cause, failures]) => ({ cause, failures, action: causeAction(cause) })),
  }
}
