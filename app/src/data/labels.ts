/**
 * Display names of the result columns and the group dimensions: a port of the old explorer's `GROUP_LABELS` and `LABELS` (`explorer/public/core.js`).
 * Every table header, chart legend, picker and CSV file name uses them, so one column has one name on every page.
 */

/** Names of the `group` and `split` values of the saved queries, and of the `key` column they fill. */
export const GROUP_LABELS: Readonly<Record<string, string>> = {
  project: 'Project',
  host: 'Host',
  harness: 'Harness',
  client: 'Client',
  model: 'Model',
  tool: 'Tool',
  repo: 'Repo',
  worktree: 'Worktree',
  git_branch: 'Branch',
  agent_type: 'Subagent type',
  program: 'Shell program',
  ticket: 'Ticket',
  day: 'Day',
  week: 'Week (from Monday)',
  origin: 'Origin',
  automation: 'Automation',
  none: 'No split',
}

/** Names of the result columns. A column without an entry shows its name in sentence case ({@link label}). */
export const LABELS: Readonly<Record<string, string>> = {
  ...GROUP_LABELS,
  sessions: 'Sessions',
  subagents: 'Subagents',
  prompts: 'Prompts',
  tool_calls: 'Tool calls',
  tool_errors: 'Tool errors',
  requests: 'Requests',
  input_tokens: 'Uncached input',
  output_tokens: 'Output',
  cache_read_tokens: 'Cache reads',
  cache_write_tokens: 'Cache writes',
  reasoning_tokens: 'Thinking tokens',
  fresh_tokens: 'Fresh tokens',
  avg_context_tokens: 'Average context',
  context_tokens: 'Context',
  token_parts: 'Token types',
  fresh_tokens_per_node: 'Fresh tokens per session',
  first_ts: 'First activity',
  last_ts: 'Last activity',
  title: 'Title',
  session_id: 'Session',
  cwd: 'Folder',
  tickets: 'Tickets',
  pr_refs: 'Pull requests',
  calls: 'Calls',
  errors: 'Errors',
  error_rate: 'Error rate',
  median_ms: 'Median duration',
  p90_ms: '90th percentile duration',
  timed_calls: 'Calls with a duration',
  nodes: 'Nodes',
  thinking_parts: 'Thinking blocks',
  visible: 'Visible',
  encrypted: 'Encrypted',
  encrypted_only: 'Encrypted only',
  visible_chars: 'Visible characters',
  encrypted_bytes: 'Encrypted bytes',
  pr: 'Pull request',
  mentions: 'Mentions',
  projects: 'Projects',
  branches: 'Branches',
  models: 'Models',
  duration_s: 'Duration',
  cost_usd: 'Cost (USD)',
  commands: 'Shell commands',
  failed: 'Shell failures',
  fail_rate: 'Failure rate',
  trees: 'Session trees',
}

/**
 * The display name of a column.
 * - `key` (and `key2`) hold the values of a group dimension: pass that dimension as `group` to get its name ("Project").
 * - An unknown column gets its name in sentence case: `cache_hit` becomes "Cache hit".
 */
export function label(name: string, group?: string | null): string {
  if ((name === 'key' || name === 'key2') && group) return GROUP_LABELS[group] ?? group
  return LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, ' ')
}
