import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { runSavedQuery } from './client'

/**
 * The hidden saved query that returns one {@link SessionCard} row per listed top-level session id.
 * <agent>
 * - The Sessions list loads a page with `sessions_list.sql`, then this query with the ids of that page. Never call it for more than {@link SESSION_CARDS_MAX} ids.
 * - The SQL rules (tree, owner rule for tokens, ticket rule, snippet rule) are in the `-- Detail:` header of `queries/session_cards.sql`. Keep this file's TSDoc in step with it.
 * </agent>
 */
export const SESSION_CARDS_QUERY = 'session_cards'

/** The most ids of one call: one page of `sessions_list.sql`. The query takes about 0.6 s for 100 ids. */
export const SESSION_CARDS_MAX = 100

/** Where {@link SessionCard.snippet} comes from. */
export const SnippetSource = {
  /** The newest AI note of kind `summary` through `idb_summary_text`: Markdown marks removed (a `_` or `*` inside a word stays), and a first sentence "Session <id> (…)." skipped. */
  Summary: 'summary',
  /**
   * The first useful prompt (`idb_useful_prompt`: a person wrote it, not skill or other harness text) that does not repeat the row title (lower case, first 160 characters). Each prompt counts once (by `part_uid`). Code fences and Markdown marks are removed (`idb_markdown_text`).
   * Without an application or AI title, the parts of the first useful message are skipped, because one of them is the title.
   */
  Prompt: 'prompt',
  /** The first assistant text, when no such prompt exists, with code fences and Markdown marks removed. */
  Reply: 'reply',
  /** No text. */
  None: '',
} as const
export type SnippetSource = (typeof SnippetSource)[keyof typeof SnippetSource]

/** Where {@link SessionCard.tickets} come from. Both lists passed the ticket rule (`idb_project_tickets`). */
export const TicketsSource = {
  /** The branch and worktree names of the tree. */
  Branch: 'branch',
  /** The first 3 tickets that the prompts name, because the branch and worktree named none. Show them as weaker. */
  Prompt: 'prompt',
  /** No ticket. */
  None: '',
} as const
export type TicketsSource = (typeof TicketsSource)[keyof typeof TicketsSource]

/** The kind of a node in {@link SessionCard.agents}. */
export const AgentKind = {
  /** A native subagent (Claude Code Task or Agent call, Codex thread) at any depth below the session. */
  Subagent: 'subagent',
  /** A T3 Code thread that a node of the tree started (`idb.links` kind `delegated`). It is also its own row in the list. */
  Delegated: 'delegated',
  /** An agent of a Workflow run that a node of the tree launched. */
  WorkflowAgent: 'workflow_agent',
} as const
export type AgentKind = (typeof AgentKind)[keyof typeof AgentKind]

/** How {@link SessionCard.started_by} started this session (`idb.links` kind). */
export const StarterKind = {
  /** Another T3 Code thread started this session's thread: a `delegate_task` task or a `t3_thread_launch` thread. */
  Delegated: 'delegated',
  /** T3 Code continued a thread in a new session. */
  Continuation: 'continuation',
} as const
export type StarterKind = (typeof StarterKind)[keyof typeof StarterKind]

const text = z.preprocess((value) => (value === null || value === undefined ? '' : String(value)), z.string())
const count = z.coerce.number().int().nonnegative().catch(0)
const list = <T extends z.ZodType>(item: T) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((value) => {
        const parsed = item.safeParse(value)
        return parsed.success ? [parsed.data] : []
      }),
    )

/** One model of a node: its requests and fresh tokens (uncached input + cache writes + output). */
export const modelUseSchema = z.object({ model: text, requests: count, fresh_tokens: count })
export type ModelUse = z.infer<typeof modelUseSchema>

/** One group of {@link SessionCard.agents}: the nodes with the same kind, harness, provider, model and agent type. */
export const agentGroupSchema = z.object({
  kind: text,
  harness: text,
  provider: text,
  /** The model with the most fresh tokens of each node. `''` for a node with no stored request. */
  model: text,
  /** The subagent type (`workflow-subagent`, `Explore`, …). `''` for a delegated session. */
  agent_type: text,
  nodes: count,
  fresh_tokens: count,
})
export type AgentGroup = z.infer<typeof agentGroupSchema>

/** One Workflow run of the tree. */
export const workflowRunSchema = z.object({
  /** `wf_…`. The session page opens it as a tree node. */
  run_id: text,
  /** The workflow name of the launch call, else its summary, else `''`. */
  name: text,
  /** The launch call's one-line summary, or `''`. */
  summary: text,
  agents: count,
  /** Phase names in start order, from the run's journal. Empty when the run has no journal. */
  phases: list(z.string()),
  /** Agent counts per model, largest first. `(none)` = agents with no stored request. */
  models: list(z.object({ model: text, agents: count })),
  fresh_tokens: count,
  /** ISO times of the first and last stored agent line, else of the launch link. */
  first_ts: text,
  last_ts: text,
  /** Agents with a `failed` journal record. 0 when the run has no journal. */
  failed_agents: count,
})
export type WorkflowRun = z.infer<typeof workflowRunSchema>

/** The session that started this one. */
export const sessionStarterSchema = z.object({
  /** The starter node. It can be a subagent; then open {@link SessionStarter.root_session_id}. */
  session_id: z.string().min(1),
  root_session_id: text,
  /** The starter's title by the `sessions_list.sql` rule: the application or AI title, else the first useful prompt, else the first prompt (160 characters). */
  title: text,
  /** Compare with {@link StarterKind}. */
  kind: text,
})
export type SessionStarter = z.infer<typeof sessionStarterSchema>

/** One row of `queries/session_cards.sql`. */
export const sessionCardSchema = z.object({
  /** The top-level session. */
  session_id: z.string().min(1),
  /** The orchestrator: the top-level session's own harness, provider and models (most fresh tokens first). */
  main: z
    .object({ harness: text, provider: text, models: list(modelUseSchema) })
    .catch({ harness: '', provider: '', models: [] }),
  /** The other nodes, grouped, most fresh tokens first. Delegated sessions count only their own tokens, not their subagents. */
  agents: list(agentGroupSchema),
  child_model_usage: list(z.object({ harness: text, provider: text, model: text, requests: count })).optional(),
  /** The Workflow runs, newest start first. */
  workflows: list(workflowRunSchema),
  /** Plain text of 320 characters or fewer, with white space joined. `''` when {@link SessionCard.snippet_source} is `''`. */
  snippet: text,
  /** Compare with {@link SnippetSource}. */
  snippet_source: text,
  /**
   * The Markdown source of the same text as {@link SessionCard.snippet}, from the same source, for the Streamdown renderer.
   * - Line breaks and Markdown marks (lists, bold, inline code, code fences, links) are kept. A summary loses its first sentence "Session <id> (…)." here too.
   * - Trimmed, 3 or more line breaks made 2, cut to 700 characters at a space or line break (`idb_snippet_md`). A cut code fence or bold mark stays open: Streamdown closes it.
   * - `''` when `snippet` is `''`. Transcript text: render it only with the reader's safe Markdown settings.
   */
  snippet_md: text,
  /** The session's own tags (`ai.tag_links` with `part_uid = ''`), sorted. */
  tags: list(z.string()),
  /** Ticket ids such as `SHOP-142`, after the project's ticket rule. Link them with `ticketUrl` in `data/project-links.ts`. */
  tickets: list(z.string()),
  /** Compare with {@link TicketsSource}. */
  tickets_source: text,
  /**
   * Up to 5 `owner/repo#123` refs (only forms that `idb_pr_ref_valid` and `parsePrRef` accept) of the session's own repository ({@link SessionCard.repo} in the form `owner/name`, compared without case), newest mention first.
   * Link them with `prUrl` and `prLabel`. Empty when `repo` is not `owner/name`: then every PR is in {@link SessionCard.other_pr_refs}.
   */
  pr_refs: list(z.string()),
  /** All PRs of the own repository. More than `pr_refs.length` means "+N more". */
  pr_count: count,
  /** Up to 10 refs of other repositories, newest mention first: PRs that the session read or named, usually not its own work. */
  other_pr_refs: list(z.string()),
  /** All PRs of other repositories. */
  other_pr_count: count,
  /** `owner/name` of the top-level session's git remote, a bare folder name without a remote, or `''`. */
  repo: text,
  /** The T3 Code session that delegated or continued this one. The query sends empty fields for none. */
  started_by: z.unknown().transform((value) => {
    const parsed = sessionStarterSchema.safeParse(value)
    return parsed.success ? parsed.data : null
  }),
})
export type SessionCard = z.infer<typeof sessionCardSchema>

/** Parses each row on its own: a row of another shape is dropped, and the others stay. */
export function parseSessionCards(rows: readonly unknown[]): Map<string, SessionCard> {
  const cards = new Map<string, SessionCard>()
  for (const row of rows) {
    const parsed = sessionCardSchema.safeParse(row)
    if (parsed.success) cards.set(parsed.data.session_id, parsed.data)
  }
  return cards
}

/** The `ids` parameters of {@link useSessionCardGroups}: each list cut into calls of at most {@link SESSION_CARDS_MAX} distinct ids, in order. Equal calls of two lists count once. */
export function sessionCardChunks(groups: readonly (readonly string[])[]): string[] {
  const keys = groups.flatMap((ids) => {
    const distinct = [...new Set(ids.filter((id) => id !== '' && !id.includes(',')))]
    return Array.from({ length: Math.ceil(distinct.length / SESSION_CARDS_MAX) }, (_, index) =>
      distinct.slice(index * SESSION_CARDS_MAX, (index + 1) * SESSION_CARDS_MAX).join(','),
    )
  })
  return [...new Set(keys)]
}

/** The `ids` parameter: distinct ids in order, at most {@link SESSION_CARDS_MAX}. A stable string, so it can be a query key. */
export function sessionCardIds(ids: readonly string[]): string {
  return [...new Set(ids.filter((id) => id !== '' && !id.includes(',')))].slice(0, SESSION_CARDS_MAX).join(',')
}

export async function fetchSessionCards(ids: string, signal?: AbortSignal): Promise<Map<string, SessionCard>> {
  if (ids === '') return new Map()
  return parseSessionCards((await runSavedQuery(SESSION_CARDS_QUERY, { ids }, 0, signal)).rows)
}

export const sessionCardKeys = { ids: (ids: string) => ['session-cards', ids] as const }

/**
 * The cards of one page of the Sessions list, by session id.
 * - Takes no global filter: a card describes the whole tree, whatever the filters.
 * - Keeps the previous cards while a new page loads, so rows that both pages share do not flash.
 */
export function useSessionCards(ids: readonly string[]) {
  const key = sessionCardIds(ids)
  return useQuery({
    queryKey: sessionCardKeys.ids(key),
    queryFn: ({ signal }) => fetchSessionCards(key, signal),
    enabled: key !== '',
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  })
}

/** The cards of all calls of {@link useSessionCardGroups} in one map, and true while one call loads. */
function mergeCardResults(results: readonly { data: Map<string, SessionCard> | undefined; isFetching: boolean }[]) {
  return {
    data: new Map(results.flatMap((result) => [...(result.data ?? [])])),
    isFetching: results.some((result) => result.isFetching),
  }
}

/**
 * The cards of several lists of sessions, one call for each {@link SESSION_CARDS_MAX} ids of a list.
 * - The grouped Sessions list gives one list for each open session: the sessions directly under it. A group can hold more than 100 sessions.
 * - A list keeps its call when another list opens or closes, so the cards on the screen do not load again.
 */
export function useSessionCardGroups(groups: readonly (readonly string[])[]) {
  return useQueries({
    queries: sessionCardChunks(groups).map((key) => ({
      queryKey: sessionCardKeys.ids(key),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSessionCards(key, signal),
      staleTime: 60_000,
    })),
    combine: mergeCardResults,
  })
}
