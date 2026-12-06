/** One glossary entry: the term as the UI names it, and its explanation. */
export interface GlossaryEntry {
  term: string
  text: string
}

/**
 * The glossary terms, keyed by the column or filter name they explain: a port of the old explorer's `GLOSSARY` (`explorer/public/glossary.js:8-33`).
 *
 * <agent>
 * - Every "?" toggletip in the app comes from here through `Tip` (`shell/tip/Tip.tsx`). To explain a new term, add one entry and call `<Tip term={GlossaryTerm.X} />` next to its label.
 * - Keys are column names on purpose: a result table finds the term of a column with {@link glossaryEntry}, without a map.
 * - {@link GLOSSARY_ALIASES} reuses an entry for a second column name, as the old file did.
 * </agent>
 */
export const GLOSSARY = {
  input_tokens: {
    term: 'Uncached input',
    text: 'Tokens the model read new in a request, not from the prompt cache. For Codex: input minus cached input.',
  },
  cache_write_tokens: {
    term: 'Cache writes',
    text: 'Tokens added to the prompt cache in a request, so later requests can re-read them cheaply.',
  },
  cache_read_tokens: {
    term: 'Cache reads',
    text: 'Context re-read from the prompt cache. Each request re-reads the whole conversation so far, so this grows with session length. It costs about a tenth of new input per token.',
  },
  output_tokens: { term: 'Output', text: 'Tokens the model wrote: replies, thinking and tool calls.' },
  input_side: {
    term: 'Input tokens',
    text: 'Everything the model read in its requests. Cache reads are cached: the earlier context, read again from the prompt cache at about a tenth of the price. Uncached input and cache writes are uncached: new context at full price. Cache writes are also saved to the cache for the next request, at a higher price.',
  },
  cache_hit_rate: {
    term: 'Cached input %',
    text: 'The share of input tokens read from the prompt cache: cache reads ÷ (uncached input + cache writes + cache reads). A drop means more of the context was sent again at full price. Common causes: a pause longer than the cache lifetime, a model switch, or a change near the start of the context, such as the system prompt, the tools or CLAUDE.md.',
  },
  fresh_tokens: { term: 'Fresh tokens', text: 'Uncached input + cache writes + output. The new work in a request.' },
  requests: {
    term: 'Requests',
    text: 'Calls to the model API. One prompt usually makes many requests: one for each round of tool calls.',
  },
  avg_context_tokens: {
    term: 'Average context',
    text: 'Average of input + cache reads + cache writes per request: how much conversation the model held each time.',
  },
  session: {
    term: 'Session',
    text: 'One Claude Code, Codex, Antigravity or Pi conversation (one transcript). A session tree also contains its subagents.',
  },
  subagents: {
    term: 'Subagent',
    text: "A separate agent started by a tool call (Claude's Agent or Task tool, Codex's spawn_agent). It has its own context; its tokens count toward its parent's session tree.",
  },
  origin: {
    term: 'Origin',
    text: 'Interactive means you started it (terminal, T3 Code, desktop or phone app). Automated means a program did (Agent SDK, claude -p, codex exec), for example the security-guidance plugin, which reviews each commit.',
  },
  tool_calls: {
    term: 'Tool calls and tool errors',
    text: 'Calls the model made to tools. Claude marks a result as an error when the tool failed, for example a nonzero exit code. Codex results have no error flag, so Codex errors come from shell exit codes where known.',
  },
  program: {
    term: 'Shell program',
    text: 'The main program of a shell command, with the subcommand for tools such as git and pnpm (git status, pnpm test). Wrappers such as sudo, env and timeout are skipped.',
  },
  exit_code: { term: 'Exit code', text: '0 means the command succeeded. Empty means unknown.' },
  encrypted: {
    term: 'Encrypted thinking',
    text: 'Thinking that the provider returned only in encrypted form. Only its size is stored.',
  },
  project: {
    term: 'Project',
    text: 'The repository name, or the folder name under projects/ or a worktree folder when the folder no longer exists.',
  },
  worktree: { term: 'Worktree', text: 'The git worktree folder name, for example a T3 Code or Claude Code worktree.' },
  ticket: {
    term: 'Ticket',
    text: 'A Linear-style ID (SHOP-1234) from the branch or worktree name. Ticket mentions come from your prompts and are less precise.',
  },
  pr: {
    term: 'PR',
    text: "A GitHub pull request linked anywhere in the session (owner/repo#123). Research sessions also link other people's PRs.",
  },
  compaction: {
    term: 'Compaction',
    text: 'Claude Code summarized the conversation to free context. It shows as a sharp drop in context size.',
  },
  p90: { term: 'p90', text: '90% of the values are at or below this number.' },
  host: { term: 'Host', text: 'The machine, by its tailnet name.' },
  client: {
    term: 'Client',
    text: 'The app that ran the session (cli, t3-code, claude-desktop, sdk-py, codex-tui, …).',
  },
  part: { term: 'Part', text: 'One entry in a transcript: a prompt, a reply, thinking, a tool call or a tool result.' },
  cost_usd: { term: 'Cost (USD)', text: 'Cost in US dollars. Only Claude Code sessions with telemetry have a cost.' },
} as const satisfies Record<string, GlossaryEntry>

export type GlossaryKey = keyof typeof GLOSSARY

/** Column names that show another entry. */
export const GLOSSARY_ALIASES: Readonly<Record<string, GlossaryKey>> = {
  tool_errors: 'tool_calls',
  p90_ms: 'p90',
}

/** The glossary keys by name, so callers never write a bare key string. */
export const GlossaryTerm = {
  InputTokens: 'input_tokens',
  CacheWriteTokens: 'cache_write_tokens',
  CacheReadTokens: 'cache_read_tokens',
  OutputTokens: 'output_tokens',
  InputSide: 'input_side',
  CacheHitRate: 'cache_hit_rate',
  FreshTokens: 'fresh_tokens',
  Requests: 'requests',
  AvgContextTokens: 'avg_context_tokens',
  Session: 'session',
  Subagents: 'subagents',
  Origin: 'origin',
  ToolCalls: 'tool_calls',
  Program: 'program',
  ExitCode: 'exit_code',
  Encrypted: 'encrypted',
  Project: 'project',
  Worktree: 'worktree',
  Ticket: 'ticket',
  Pr: 'pr',
  Compaction: 'compaction',
  P90: 'p90',
  Host: 'host',
  Client: 'client',
  Part: 'part',
  CostUsd: 'cost_usd',
} as const satisfies Record<string, GlossaryKey>

/** The glossary key for a column or filter name, through the aliases. Null when the name has no entry. */
export function glossaryKey(name: string | null | undefined): GlossaryKey | null {
  if (!name) return null
  if (Object.hasOwn(GLOSSARY, name)) return name as GlossaryKey
  return Object.hasOwn(GLOSSARY_ALIASES, name) ? (GLOSSARY_ALIASES[name] ?? null) : null
}

/** The entry for a column or filter name, or undefined. */
export function glossaryEntry(name: string | null | undefined): GlossaryEntry | undefined {
  const key = glossaryKey(name)
  return key ? GLOSSARY[key] : undefined
}
