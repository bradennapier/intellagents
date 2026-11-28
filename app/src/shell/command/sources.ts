import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { noteSchema, tagCountSchema, threadSummarySchema } from '../../../shared/contract'
import { apiPath } from '../../data/api-path'
import { projectParams } from '../../data/catalog'
import { fetchJson, runSavedQuery, useEffectiveFilters, useQueryCatalog } from '../../data/client'
import { labelsById, SESSION_LABELS_QUERY } from '../../data/session-label'

/** Routes of the Ask server that the palette reads. A 503 means the Ask module is not deployed; the palette then skips them. */
export const PaletteRoute = {
  Tags: apiPath('/api/ai/tags'),
  Notes: apiPath('/api/ai/notes'),
  Threads: apiPath('/api/ai/threads'),
} as const

/** Rows per group in the palette. */
export const GROUP_LIMIT = 6
/** Transcript search scans every part in the window, so it waits for 3 characters. */
export const TRANSCRIPT_MIN_CHARS = 3
const DEBOUNCE_MS = 220

export function useDebounced<T>(value: T, ms = DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}

const text = z.preprocess((value) => (value === null || value === undefined ? '' : String(value)), z.string())
const count = z.coerce.number().catch(0)

const sessionRowSchema = z.object({
  session_id: z.string(),
  title: text,
  project: text,
  last_ts: text,
  requests: count,
  git_branch: text,
})
export type PaletteSession = z.infer<typeof sessionRowSchema>

const matchRowSchema = z.object({
  session_id: z.string(),
  root_session_id: text,
  part_uid: z.string(),
  snippet: text,
  role: text,
  part_type: text,
  tool_name: text,
  project: text,
  ts: text,
  /** Every matching part of the top-level session, not only the 2 rows the query returns. */
  session_matches: count,
  total_matches: count,
})
export type PaletteMatch = z.infer<typeof matchRowSchema>

const parseRows = <T>(schema: z.ZodType<T>, rows: readonly unknown[]) =>
  rows.flatMap((row) => {
    const parsed = schema.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })

/**
 * Sessions whose title, folder, branch, ticket, PR or id contains the text (`sessions_list.sql` `search` param), within the global filters.
 */
export function usePaletteSessions(query: string, enabled: boolean) {
  const catalog = useQueryCatalog()
  const filters = useEffectiveFilters()
  const info = catalog.data?.get('sessions_list')
  const params = info ? projectParams(info, filters, { search: query }) : undefined
  return useQuery({
    queryKey: ['palette', 'sessions', params],
    queryFn: async ({ signal }) =>
      parseRows(sessionRowSchema, (await runSavedQuery('sessions_list', params ?? {}, 0, signal)).rows).slice(
        0,
        GROUP_LIMIT,
      ),
    enabled: enabled && params !== undefined && query.length > 0,
    staleTime: 30_000,
  })
}

/** The palette's transcript query. The Search page keeps `search.sql`, which matches every substring. */
const COMMAND_SEARCH_QUERY = 'command_search'

/**
 * Transcript parts with the text at a word start (`command_search.sql`), within the global filters.
 * - At most 2 parts per top-level session, best part kind first, then newest. One page of 16 parts.
 * - The rule of a word start: `isWordStart` in `./palette-model.ts`.
 */
export function usePaletteMatches(query: string, enabled: boolean) {
  const catalog = useQueryCatalog()
  const filters = useEffectiveFilters()
  const info = catalog.data?.get(COMMAND_SEARCH_QUERY)
  const params = info ? projectParams(info, filters, { q: query }) : undefined
  return useQuery({
    queryKey: ['palette', 'matches', params],
    queryFn: async ({ signal }) => {
      const rows = parseRows(matchRowSchema, (await runSavedQuery(COMMAND_SEARCH_QUERY, params ?? {}, 0, signal)).rows)
      return { rows, total: rows[0]?.total_matches ?? 0 }
    },
    enabled: enabled && params !== undefined && query.length >= TRANSCRIPT_MIN_CHARS,
    staleTime: 30_000,
  })
}

/**
 * Session labels (`session_labels.sql`) for a stable `ids` list (`labelIds` in `data/session-label.ts`).
 * - Keeps the previous labels while new ones load, so titles that both lists share do not flash to the fallback.
 * - Takes no global filter: a label names a session, whatever the filters.
 */
export function usePaletteLabels(ids: string, enabled: boolean) {
  return useQuery({
    queryKey: ['palette', 'labels', ids],
    queryFn: async ({ signal }) => labelsById((await runSavedQuery(SESSION_LABELS_QUERY, { ids }, 0, signal)).rows),
    enabled: enabled && ids !== '',
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
}

/** Parses each item on its own, so one item of an unknown shape (for example a new note kind) drops only that item. */
const lenientList = <T>(schema: z.ZodType<T>) => z.array(z.unknown()).transform((items) => parseRows(schema, items))

/**
 * Tags, notes and threads from the Ask server, loaded once per palette session and filtered in the browser.
 * The lists are small (hundreds of items); the server has no text search for them.
 */
export function useSavedItems(enabled: boolean) {
  const options = { enabled, staleTime: 60_000, retry: false } as const
  const tags = useQuery({
    queryKey: ['palette', 'tags'],
    queryFn: () => fetchJson(PaletteRoute.Tags, lenientList(tagCountSchema)),
    ...options,
  })
  const notes = useQuery({
    queryKey: ['palette', 'notes'],
    queryFn: () => fetchJson(PaletteRoute.Notes, lenientList(noteSchema)),
    ...options,
  })
  const threads = useQuery({
    queryKey: ['palette', 'threads'],
    queryFn: () => fetchJson(PaletteRoute.Threads, lenientList(threadSummarySchema)),
    ...options,
  })
  return { tags, notes, threads }
}

/** Case-insensitive substring test. */
export const matches = (haystack: string, needle: string) =>
  haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase())

/** ClickHouse JSON times have no zone and are UTC (`2026-11-16 12:00:00.000`). */
export function parseUtc(value: string): Date | undefined {
  if (!value) return undefined
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value.replace(' ', 'T')}Z`
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
export const formatWhen = (value: string) => {
  const date = parseUtc(value)
  return date ? dateFormat.format(date) : ''
}
