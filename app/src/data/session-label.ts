import { z } from 'zod'
import { displayTitle, LOCALE, parseTime } from './format'

/** The hidden saved query that returns one {@link SessionFacts} row per listed session id. */
export const SESSION_LABELS_QUERY = 'session_labels'
export const sessionLinkLabelKey = (id: string | undefined) => ['session-link-label', id] as const

/** `title_source` values of `queries/session_labels.sql`. */
export const TitleSource = {
  /** A title that the agent saved (`ai.notes` kind `title`). It wins over the application titles. */
  Ai: 'ai',
  /** The T3 Code thread title. */
  T3Code: 't3-code',
  /** The Claude Desktop conversation title. */
  ClaudeDesktop: 'claude-desktop',
  /** The first useful prompt of the session (the `session_titles.sql` rule). */
  Prompt: 'prompt',
  /** The session has no title and no prompt. */
  None: '',
} as const
export type TitleSource = (typeof TitleSource)[keyof typeof TitleSource]

/** The step of the title rule that named the session ({@link sessionTitle}). */
export const TitleRule = {
  /** 1. The application or AI title (`idb.session_meta_preferred`). */
  App: 'app',
  /** 2. A subagent with no own title: its description "in" the title of its root session. */
  Subagent: 'subagent',
  /** 3. The first useful prompt. */
  Prompt: 'prompt',
  /** 4. Built from the tickets, the branch or worktree, the project and the start date. */
  Derived: 'derived',
} as const
export type TitleRule = (typeof TitleRule)[keyof typeof TitleRule]

const text = z.preprocess((value) => (value === null || value === undefined ? '' : String(value)), z.string())

/** One row of `queries/session_labels.sql`. */
export const sessionFactsSchema = z.object({
  session_id: z.string().min(1),
  root_session_id: text,
  harness: text,
  title: text,
  /** Free text from the database. Compare it with {@link TitleSource}; an unknown non-empty source counts as an application title. */
  title_source: text,
  tickets: z.array(z.string()).catch([]),
  worktree: text,
  git_branch: text,
  project: text,
  agent_type: text,
  agent_description: text,
  root_title: text,
  root_title_source: text,
  first_ts: text,
  /** The first useful prompt, up to 320 characters: the description of the session preview. */
  summary: text,
  /** The main model of the session. */
  model: text,
})
export type SessionFacts = z.infer<typeof sessionFactsSchema>

/** The name of one session, and the facts that tell the user where it came from. */
export interface SessionLabel {
  sessionId: string
  rootId: string
  harness: string
  title: string
  rule: TitleRule
  tickets: readonly string[]
  /** The branch, else the last folder of the worktree. A T3 Code worktree name (`t3-…`) says less than its branch. */
  place: string
  started?: string
  project: string
  /** Present for a subagent session. */
  subagent?: { type: string; description: string }
  /**
   * The description in the session preview: the first useful prompt.
   * - Absent when the title already is that prompt, or when it equals the description of a subagent.
   * - A subagent's summary is its task prompt: its description is often only a short label (owner, REQUEST.md follow-up 15).
   */
  summary?: string
  model?: string
}

export interface LabelOptions {
  /** For tests. The browser zone and {@link LOCALE} otherwise. */
  timeZone?: string
}

const spaces = (value: string) => value.replace(/\s+/g, ' ').trim()

const isSubagent = (facts: Pick<SessionFacts, 'session_id' | 'root_session_id'>) =>
  facts.root_session_id !== '' && facts.root_session_id !== facts.session_id

/**
 * A prompt made only of local-command markup names nothing.
 * - Also the rewritten form: `runSavedQuery` passes every `title` column through `displayTitle` (`data/client.ts`), which turns that markup into "(local commands only)" before this rule runs (U10 review).
 */
const LOCAL_COMMANDS = /^\s*(?:<local-command-caveat>|\(local commands only\)\s*$)/

/** A prompt title that is only a slash command: raw markup, or its rewritten form "/plugin args" from `displayTitle`. */
const isCommandTitle = (title: string) => /^\s*</.test(title) || /^\/[\w:-]+/.test(title.trim())

function ownTitle(title: string, source: string): { title: string; rule: TitleRule } | undefined {
  if (source === TitleSource.None || LOCAL_COMMANDS.test(title)) return undefined
  const clean = spaces(displayTitle(spaces(title)))
  if (!clean) return undefined
  return { title: clean, rule: source === TitleSource.Prompt ? TitleRule.Prompt : TitleRule.App }
}

/** The branch, else the last folder of the worktree (`session_labels.sql` may return a full path from the application metadata). */
export function placeOf(facts: Pick<SessionFacts, 'worktree' | 'git_branch'>): string {
  if (facts.git_branch) return facts.git_branch
  return facts.worktree.split('/').filter(Boolean).at(-1) ?? ''
}

function startDate(value: string, timeZone: string | undefined): string {
  const ms = parseTime(value)
  if (Number.isNaN(ms)) return ''
  return new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(
    ms,
  )
}

/**
 * Rule 4 of {@link sessionTitle}: "SHOP-142 on feat/x in storefront, Nov 16".
 * - At most 2 tickets. The project is left out when it equals the place.
 * - With no ticket, place or project: "Session started Nov 16".
 */
export function derivedTitle(
  facts: Pick<SessionFacts, 'tickets' | 'worktree' | 'git_branch' | 'project' | 'first_ts'>,
  options: LabelOptions = {},
): string {
  const place = placeOf(facts)
  const date = startDate(facts.first_ts, options.timeZone)
  let head = [facts.tickets.slice(0, 2).join(', '), place].filter(Boolean).join(' on ')
  if (facts.project && facts.project !== place)
    head = head ? `${head} in ${facts.project}` : `Session in ${facts.project}`
  if (!head) return date ? `Session started ${date}` : 'Untitled session'
  return date ? `${head}, ${date}` : head
}

/**
 * The display title of one session, in this order:
 * 1. the application or AI title;
 * 2. a subagent: its description "in" the title of its root session (the root's own title, else rule 4 from the subagent's facts);
 * 3. the first useful prompt. When every prompt starts with markup (a slash command such as "/plugin"), rule 4 wins if the session has a ticket, a place or a project;
 * 4. {@link derivedTitle}.
 *
 * <agent>The Search page and the ⌘K palette both name sessions with this rule. Keep `queries/session_labels.sql` returning every field it reads.</agent>
 */
export function sessionTitle(facts: SessionFacts, options: LabelOptions = {}): { title: string; rule: TitleRule } {
  const own = ownTitle(facts.title, facts.title_source)
  if (own?.rule === TitleRule.App) return own
  const description = spaces(facts.agent_description)
  if (isSubagent(facts) && description) {
    const root = ownTitle(facts.root_title, facts.root_title_source)?.title ?? derivedTitle(facts, options)
    return { title: `${description} in “${root}”`, rule: TitleRule.Subagent }
  }
  const commandOnly = facts.title_source === TitleSource.Prompt && isCommandTitle(facts.title)
  const hasPlace = facts.tickets.length > 0 || placeOf(facts) !== '' || facts.project !== ''
  if (own && !(commandOnly && hasPlace)) return own
  return { title: derivedTitle(facts, options), rule: TitleRule.Derived }
}

export function sessionLabel(facts: SessionFacts, options: LabelOptions = {}): SessionLabel {
  const { title, rule } = sessionTitle(facts, options)
  return {
    sessionId: facts.session_id,
    rootId: facts.root_session_id || facts.session_id,
    harness: facts.harness,
    title,
    rule,
    tickets: facts.tickets,
    place: placeOf(facts),
    started: facts.first_ts,
    project: facts.project,
    ...(isSubagent(facts)
      ? { subagent: { type: facts.agent_type, description: spaces(facts.agent_description) } }
      : {}),
    ...(rule !== TitleRule.Prompt && spaces(facts.summary) && spaces(facts.summary) !== spaces(facts.agent_description)
      ? { summary: spaces(facts.summary) }
      : {}),
    ...(facts.model ? { model: facts.model } : {}),
  }
}

/** Parses `session_labels.sql` rows into labels by session id. A row of an unknown shape is skipped. */
export function labelsById(rows: readonly unknown[], options: LabelOptions = {}): Map<string, SessionLabel> {
  const labels = new Map<string, SessionLabel>()
  for (const row of rows) {
    const parsed = sessionFactsSchema.safeParse(row)
    if (parsed.success) labels.set(parsed.data.session_id, sessionLabel(parsed.data, options))
  }
  return labels
}

/** The `ids` parameter of `session_labels.sql`: unique, non-empty, sorted, so the query key stays stable while results reorder. */
export const labelIds = (ids: Iterable<string>): string => [...new Set(ids)].filter(Boolean).sort().join(',')
