import { z } from 'zod'
import { OPEN_IDS } from '../search/search'

const count = z.coerce.number().min(0).optional().catch(undefined)

/**
 * The range params of `queries/sessions_list.sql` (`min_*` inclusive, `max_*` exclusive). Distributions bars on Compare link here (the old `RANGES`, `explorer/public/pages.js:144-150`).
 * A missing bound means "no bound".
 */
export const SESSION_RANGE_KEYS = [
  'min_fresh_tokens',
  'max_fresh_tokens',
  'min_cache_read_tokens',
  'max_cache_read_tokens',
  'min_subagents',
  'max_subagents',
  'min_tool_calls',
  'max_tool_calls',
  'min_duration_s',
  'max_duration_s',
] as const
export type SessionRangeKey = (typeof SESSION_RANGE_KEYS)[number]

/** How the Sessions list groups its rows (`group` param). Absent: {@link SessionGrouping.Parent}. */
export const SessionGrouping = {
  /** One row per top-level session (`queries/sessions_list.sql`). The reader opts in with "None" (`?group=flat`). */
  Flat: 'flat',
  /**
   * One row per group of linked sessions (`queries/sessions_groups.sql`): a session that another session started (T3 Code delegation) or continued nests under that session, several levels deep.
   * - The row of a group shows the totals of its sessions. Sort and paging work on the groups.
   * - A tag list (`tag`) has no grouping.
   * - The default: an absent `group` param means this grouping (owner choice, 2026-11-28).
   */
  Parent: 'parent',
} as const
export type SessionGrouping = (typeof SessionGrouping)[keyof typeof SessionGrouping]

/**
 * Search params of `/sessions`. U2 owns this file. Never add a global filter key here (`src/shell/filters.ts` `FILTER_KEYS`).
 * - Values arrive as strings (`src/search-params.ts`), so numbers use `z.coerce`.
 * - `search` is the list's text search: the name that `link_to` writes (`app/server/links.ts`, unified style).
 */
export const sessionsSearchSchema = z.object({
  /** A `@sort` column of `queries/sessions_list.sql`. Absent: `last_ts`, the query default. */
  sort: z.string().min(1).optional().catch(undefined),
  /** `1`: smallest first. */
  asc: z.coerce.number().int().min(0).max(1).optional().catch(undefined),
  /** Zero-based page of 100 rows (`@paged 100`): sessions, or groups with {@link SessionGrouping.Parent}. */
  page: z.coerce.number().int().min(0).optional().catch(undefined),
  /** Lists the sessions with this tag (U2, `queries/sessions_by_tag.sql`). */
  tag: z.string().min(1).optional().catch(undefined),
  /** Title, folder, branch, ticket, PR or session id text. */
  search: z.string().min(1).optional().catch(undefined),
  /** {@link SessionGrouping.Flat} shows a flat list. Absent: grouped, each session under the session that started or continued it (see `sessionGrouping` in `sessions-model.ts`). */
  group: z
    .enum(Object.values(SessionGrouping) as [SessionGrouping, ...SessionGrouping[]])
    .optional()
    .catch(undefined),
  /** The grouped sessions that show their child sessions, comma-joined session ids (`a1b2,c3d4`). A link keeps them open. Only {@link SessionGrouping.Parent} reads it. */
  open: z.string().regex(OPEN_IDS).optional().catch(undefined),
  /**
   * The grouped sessions that a match opens by itself and that the reader closed, comma-joined session ids. Only {@link SessionGrouping.Parent} reads it.
   * - A new search, a new range or a new grouping clears it.
   * @see `autoOpenIds` and `groupOpenPatch` in `sessions-model.ts`
   */
  closed: z.string().regex(OPEN_IDS).optional().catch(undefined),
  ...(Object.fromEntries(SESSION_RANGE_KEYS.map((key) => [key, count])) as Record<SessionRangeKey, typeof count>),
})
export type SessionsSearch = z.infer<typeof sessionsSearchSchema>
