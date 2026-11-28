import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { queryInfoSchema } from '../../data/catalog'
import { DataRoute, dataKeys, fetchJson } from '../../data/client'
import { ChartForm } from '../../shell/chart/chart-model'

const chartForms = Object.values(ChartForm) as [ChartForm, ...ChartForm[]]

/** A saved query's `@chart` hint, as `GET /api/queries` sends it (`explorer/lib/queries.mjs` `parseHeader`). */
const chartHintSchema = z.object({
  kind: z.enum(chartForms),
  x: z.array(z.string()),
  y: z.array(z.string()),
  series: z.string().nullable(),
})

/**
 * One saved query with the two fields that the shared catalog drops: the SQL text and the `@chart` hint.
 * Only the Queries pages need them, so this file keeps its own copy of the list.
 */
export const queryDetailSchema = queryInfoSchema.extend({
  sql: z.string(),
  /** A bad hint draws no chart instead of failing the whole list. */
  chart: chartHintSchema.nullable().catch(null),
})
export type QueryDetail = z.infer<typeof queryDetailSchema>

const detailsSchema = z.object({ queries: z.array(queryDetailSchema) })

/** Every saved query with its SQL text and chart hint, sorted by name (the server's order). */
export function useQueryDetails() {
  return useQuery({
    queryKey: [...dataKeys.catalog, 'details'],
    queryFn: async () => (await fetchJson(DataRoute.Queries, detailsSchema)).queries,
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * File names (without `.sql`) of the saved queries that the index lists first.
 * - Each value has a file in `queries/`. {@link QUERY_INDEX_ORDER} uses them.
 * - `details.test.ts` fails when a file is renamed.
 */
export const IndexQuery = {
  OverviewTotals: 'overview_totals',
  CompareCost: 'compare_cost',
  TopSessions: 'top_sessions',
  Tools: 'tools',
  ShellPrograms: 'shell_programs',
  OverviewDaily: 'overview_daily',
  CompareTokens: 'compare_tokens',
  CompareActivity: 'compare_activity',
  Subagents: 'subagents',
  Tickets: 'tickets',
  Prs: 'prs',
} as const
export type IndexQuery = (typeof IndexQuery)[keyof typeof IndexQuery]

/**
 * The queries that answer the same questions as Home, in the order that the Queries index and the side list show them.
 * - Every other visible query follows, by name.
 */
export const QUERY_INDEX_ORDER: readonly IndexQuery[] = [
  IndexQuery.OverviewTotals,
  IndexQuery.CompareCost,
  IndexQuery.TopSessions,
  IndexQuery.Tools,
  IndexQuery.ShellPrograms,
  IndexQuery.OverviewDaily,
  IndexQuery.CompareTokens,
  IndexQuery.CompareActivity,
  IndexQuery.Subagents,
  IndexQuery.Tickets,
  IndexQuery.Prs,
]

const LISTED: ReadonlySet<string> = new Set(QUERY_INDEX_ORDER)

/**
 * The visible queries in index order: the listed names first, then the rest by name.
 * - A hidden query never shows. A listed name with no query is skipped.
 * - The code-unit name order does not depend on the browser language.
 */
export function indexOrder<T extends { name: string; hidden: boolean }>(queries: readonly T[]): T[] {
  const visible = queries.filter((query) => !query.hidden)
  const listed = QUERY_INDEX_ORDER.flatMap((name) => visible.filter((query) => query.name === name))
  const rest = visible
    .filter((query) => !LISTED.has(query.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return [...listed, ...rest]
}
