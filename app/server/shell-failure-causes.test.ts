/**
 * @packageDocumentation Records the cause rules of `queries/shell_failures.sql` on the real ClickHouse reader.
 * - The test runs the rule block between `-- cause rules: start` and `-- cause rules: end` on one invented literal row per case. It reads no table.
 * - One case or more per rule, plus order cases: a TypeScript "does not exist" error, a Playwright timeout, output text that names a hook, a zsh glob error in a search (the shell rule wins over the search rule), and a traceback piped into a search (a text rule wins over the chain-end search rule).
 * - One more test checks that {@link ShellCause} holds each cause literal of the block, in rule order.
 */
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { ShellCause } from '../src/gallery/search'
import { createClickHouseClient } from './clickhouse'
import { DatabaseUser } from './constants'

const SQL_FILE = new URL('../../queries/shell_failures.sql', import.meta.url)

/** The `multiIf(...) AS cause` block of the saved query, exactly as the explorer sends it. */
function causeRules(): string {
  const text = readFileSync(SQL_FILE, 'utf8')
  const start = text.indexOf('-- cause rules: start')
  const end = text.indexOf('-- cause rules: end')
  if (start < 0 || end < start) throw new Error('shell_failures.sql: the cause rule markers are missing.')
  return text.slice(text.indexOf('\n', start) + 1, end)
}

/**
 * One failed command, in the columns that the rules read.
 * - `code` is the exit code as text. An empty `code` is a command with no exit code.
 */
interface FailedCommand {
  harness: string
  head: string
  /**
   * The last program of the chain: `programs[-1]` of `idb.shell_commands`.
   * - Absent: the program of `head`.
   */
  last?: string
  code: string
  out: string
}

const CLAUDE = 'claude-code'
const CODEX = 'codex'

const cases: [string, FailedCommand, ShellCause][] = [
  [
    'a harness timeout with no exit code',
    { harness: CLAUDE, head: 'pnpm build', code: '', out: 'Command timed out after 2m 0.0s' },
    ShellCause.Timeout,
  ],
  [
    'a refused call with no exit code',
    {
      harness: CLAUDE,
      head: 'git push',
      code: '',
      out: 'Permission to use Bash with command git push has been denied.',
    },
    ShellCause.NoExitCode,
  ],
  [
    'a Claude result with no exit code at the start, but one later in the text',
    { harness: CLAUDE, head: 'pnpm build', code: '', out: 'Output saved to a file.\nExit code 1\nbuild failed' },
    ShellCause.TypeOrBuild,
  ],
  [
    'an unquoted word that starts with = in zsh',
    { harness: CLAUDE, head: 'cat', code: '1', out: 'Exit code 1\n(eval):1: ==== not found' },
    ShellCause.ShellQuoting,
  ],
  [
    'a zsh glob with no match in a search',
    { harness: CODEX, head: 'rg', code: '1', out: 'zsh:1: no matches found: src/*.toml' },
    ShellCause.ShellQuoting,
  ],
  ['a search with no match', { harness: CLAUDE, head: 'rg', code: '1', out: '' }, ShellCause.NoMatch],
  [
    'a missing program',
    { harness: CLAUDE, head: 'foo', code: '127', out: 'zsh: command not found: foo' },
    ShellCause.CommandNotFound,
  ],
  [
    'a Playwright timeout inside a test run',
    {
      harness: CLAUDE,
      head: 'pnpm playwright',
      code: '1',
      out: 'Error: Timed out 5000ms waiting for expect(locator).toBeVisible()',
    },
    ShellCause.TestFailure,
  ],
  [
    'a Codex test run whose output names a hook',
    { harness: CODEX, head: 'pnpm test', code: '1', out: 'PreToolUse hook printed a line\n2 failed, 14 passed' },
    ShellCause.TestFailure,
  ],
  [
    'a TypeScript error that says "does not exist"',
    {
      harness: CLAUDE,
      head: 'pnpm tsc',
      code: '2',
      out: "src/cart.ts(3,5): error TS2339: Property 'total' does not exist on type 'Cart'.",
    },
    ShellCause.TypeOrBuild,
  ],
  [
    'a Rust build error',
    {
      harness: CODEX,
      head: 'cargo run',
      code: '101',
      out: 'error: could not compile `demo` (bin "demo") due to 2 previous errors',
    },
    ShellCause.TypeOrBuild,
  ],
  [
    'a lint error',
    { harness: CLAUDE, head: 'pnpm lint', code: '1', out: "13:11  error  'x' is assigned a value but never used" },
    ShellCause.LintOrFormat,
  ],
  [
    'a rejected push',
    { harness: CLAUDE, head: 'git push', code: '1', out: ' ! [rejected]  main -> main (non-fast-forward)' },
    ShellCause.GitRefused,
  ],
  [
    'a fork that the process limit stopped',
    { harness: CLAUDE, head: 'ls', code: '1', out: 'zsh: fork failed: resource temporarily unavailable' },
    ShellCause.ResourceLimit,
  ],
  [
    'a file that the user cannot read',
    { harness: CLAUDE, head: 'cat', code: '1', out: 'cat: /etc/shadow: Permission denied' },
    ShellCause.PermissionDenied,
  ],
  [
    'a write in a read-only sandbox',
    { harness: CODEX, head: 'touch', code: '1', out: 'zsh:1: read-only file system: notes.txt' },
    ShellCause.PermissionDenied,
  ],
  [
    'a missing file',
    { harness: CLAUDE, head: 'cat', code: '1', out: 'cat: notes.txt: No such file or directory' },
    ShellCause.PathMissing,
  ],
  [
    'a directory in place of a file',
    { harness: CLAUDE, head: 'cat', code: '1', out: 'cat: src: Is a directory' },
    ShellCause.PathMissing,
  ],
  [
    'a refused connection',
    { harness: CODEX, head: 'curl', code: '7', out: 'curl: (7) Failed to connect to localhost port 8080' },
    ShellCause.Network,
  ],
  [
    'a Python exception',
    { harness: CLAUDE, head: 'python3', code: '1', out: 'Traceback (most recent call last):\n  File "run.py", line 3' },
    ShellCause.ScriptError,
  ],
  [
    'a traceback piped into a search',
    {
      harness: CLAUDE,
      head: 'python3',
      last: 'grep',
      code: '1',
      out: 'Traceback (most recent call last):\n  File "report.py", line 8',
    },
    ShellCause.ScriptError,
  ],
  [
    'an uncaught Node.js error',
    {
      harness: CLAUDE,
      head: 'node',
      code: '1',
      out: 'Error: config not loaded\n    at main (file:///app/run.mjs:4:9)\n\nNode.js v22.11.0',
    },
    ShellCause.ScriptError,
  ],
  [
    'an uncaught Bun error',
    {
      harness: CODEX,
      head: 'bun',
      code: '1',
      out: 'error: config not loaded\n    at main (/app/run.ts:4:9)\n\nBun v1.2.4 (Linux x64)',
    },
    ShellCause.ScriptError,
  ],
  [
    'a timeout message with an exit code',
    { harness: CLAUDE, head: 'npm install', code: '1', out: 'npm error network request timed out' },
    ShellCause.Timeout,
  ],
  ['a killed process', { harness: CLAUDE, head: 'node', code: '137', out: 'Killed' }, ShellCause.Killed],
  [
    'a wrong option',
    { harness: CLAUDE, head: 'ls', code: '2', out: "ls: unrecognized option '--foo'" },
    ShellCause.SyntaxOrUsage,
  ],
  [
    'an unknown flag of a Go command line tool',
    { harness: CLAUDE, head: 'gh pr', code: '1', out: 'unknown flag: --colour' },
    ShellCause.SyntaxOrUsage,
  ],
  [
    'too many arguments for a Go command line tool',
    { harness: CLAUDE, head: 'gh issue', code: '1', out: 'accepts at most 1 arg(s), received 2' },
    ShellCause.SyntaxOrUsage,
  ],
  [
    'a chain that ends in a search with no match',
    { harness: CLAUDE, head: 'cat', last: 'grep', code: '1', out: 'Exit code 1' },
    ShellCause.NoMatch,
  ],
  [
    'a Claude command that printed only its exit code',
    { harness: CLAUDE, head: 'ls', code: '1', out: 'Exit code 1' },
    ShellCause.NoErrorText,
  ],
  ['a Codex command with no output', { harness: CODEX, head: 'tail', code: '1', out: '' }, ShellCause.NoErrorText],
  ['an unknown failure', { harness: CLAUDE, head: 'npx', code: '1', out: 'something odd happened' }, ShellCause.Other],
]

describe('shell_failures cause rules on the real reader', () => {
  let reader: ReturnType<typeof createClickHouseClient>
  let sql: string
  beforeAll(() => {
    const url = process.env.CLICKHOUSE_URL
    const password = process.env.IDB_READER_PASSWORD
    if (!url || !password) throw new Error('Set CLICKHOUSE_URL and IDB_READER_PASSWORD before the cause rule tests.')
    reader = createClickHouseClient({ url, password, user: DatabaseUser.Reader })
    sql = `SELECT ${causeRules()} FROM (
      SELECT {harness:String} AS harness, {head:String} AS head, splitByChar(' ', {head:String})[1] AS program,
        {last:String} AS last_program, if({code:String} = '', NULL, toInt32OrNull({code:String})) AS exit_code, lowerUTF8({out:String}) AS low
    ) AS c`
  })
  it.each(cases)('%s', async (_name, command, cause) => {
    const result = await reader.query(sql, {
      params: { ...command, last: command.last ?? command.head.split(' ')[0] ?? '' },
    })
    expect(result.rows[0]?.cause).toBe(cause)
  })
  it('ShellCause holds each cause of the rules, in rule order', () => {
    const literals = [...causeRules().matchAll(/'([^']+)'(?:,|\) AS cause)$/gm)].map((match) => match[1])
    expect([...new Set(literals)]).toEqual(Object.values(ShellCause))
  })
})
