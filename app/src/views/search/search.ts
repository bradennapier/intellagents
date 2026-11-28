import { z } from 'zod'

/** Part kinds of `queries/search.sql` and `queries/search_sessions.sql` (`kind` param). Absent: every kind. */
export const SearchKind = {
  Prompt: 'prompt',
  Reply: 'reply',
  Thinking: 'thinking',
  ToolInput: 'tool_input',
  ToolOutput: 'tool_output',
} as const
export type SearchKind = (typeof SearchKind)[keyof typeof SearchKind]

/** How the Search page lists its results (`group` param). Absent: {@link SearchGrouping.Session}. */
export const SearchGrouping = {
  /** One collapsible row per session (`queries/search_sessions.sql`, 25 sessions per page). A row opens to its matches (`search.sql` with `session`). */
  Session: 'session',
  /** Every match, newest first (`queries/search.sql`, 50 matches per page), grouped by session within the page. */
  Match: 'match',
} as const
export type SearchGrouping = (typeof SearchGrouping)[keyof typeof SearchGrouping]

/**
 * Session ids in an `open` param: letters, digits, `-`, `_`, `.` and `:`, joined by commas.
 * <agent>The Sessions list (`views/sessions/search.ts`) reads its `open` param with the same pattern.</agent>
 */
export const OPEN_IDS = /^[\w.:-]+(,[\w.:-]+)*$/

/**
 * Search params of `/search`. U3 owns this file. Never add a global filter key here.
 * - Every value arrives as a string (`src/search-params.ts`). `open` is one comma-joined string, so the URL stays readable: `open=a1b2,c3d4`.
 */
export const searchSearchSchema = z.object({
  /** Text to find in transcripts. */
  q: z.string().min(1).optional().catch(undefined),
  kind: z
    .enum(Object.values(SearchKind) as [SearchKind, ...SearchKind[]])
    .optional()
    .catch(undefined),
  /** {@link SearchGrouping.Match} lists every match. Absent: one row per session. */
  group: z
    .enum(Object.values(SearchGrouping) as [SearchGrouping, ...SearchGrouping[]])
    .optional()
    .catch(undefined),
  /** Zero-based page: 25 sessions (`search_sessions.sql`) or 50 matches (`search.sql`), as `group` says. */
  page: z.coerce.number().int().min(0).optional().catch(undefined),
  /** The session rows that show their matches, comma-joined session ids. A link to a search keeps them open. */
  open: z.string().regex(OPEN_IDS).optional().catch(undefined),
})
export type SearchSearch = z.infer<typeof searchSearchSchema>
