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
