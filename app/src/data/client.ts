import { keepPreviousData, QueryClient, useQuery } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { useMemo } from 'react'
import { z } from 'zod'
import {
  browserTimeZone,
  effectiveFilters,
  type EffectiveFilters,
  FilterRange,
  type GlobalFilters,
  pickFilters,
  previousRange,
} from '../shell/filters'
import { ignoredFilters, type ParamValue, projectParams, type QueryInfo, queryInfoSchema } from './catalog'
import { displayTitle, TITLE_COLUMNS } from './format'

/**
 * Explorer routes that the data client calls. Each needs the verified Explorer session.
 *
 * <agent>
 * - In `vite serve`, `/api` is proxied to the stats server. It verifies the browser session.
 * - `/api/query` runs a saved query from `queries/*.sql` only. Ad-hoc SQL is `/api/sql`, which views do not use.
 * </agent>
 */
export const DataRoute = {
  Queries: `${import.meta.env.BASE_URL}api/queries`,
  Query: `${import.meta.env.BASE_URL}api/query`,
} as const

/** A non-2xx answer from the explorer. `message` is the server's `error` text when it sent one. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

const errorBodySchema = z.object({ error: z.string() })

/**
 * The statuses that a proxy sends when the Explorer server behind it does not answer: 502, 503 and 504.
 * - They say nothing about the query or the database. The server between the page and the database is not running, or it restarts (a deploy, or a preview server that stopped).
 * - Owner report, 2026-11-19: "POST /api/query answered 502." read as a database fault, and the page stayed failed after the server was back.
 */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504])

/**
 * How many times a failed read runs again before the page shows the error.
 */
export const RetryLimit = {
  /**
   * A gateway status ({@link GATEWAY_STATUSES}): 5 more runs, about 31 seconds with the default delays of TanStack Query (1, 2, 4, 8 and 16 seconds). A server restart then heals on the page with no reload.
   */
  Gateway: 5,
  /**
   * Any other server error, and a request that got no answer: 2 more runs.
   */
  Other: 2,
} as const

/**
 * The text of an {@link HttpError} for a gateway status. The body of such an answer comes from the proxy, so it is not shown.
 */
export const gatewayMessage = (status: number): string =>
  `The Explorer server did not answer (${status}). It is not running, or it restarts. The database can be fine. Load the page again in 1 minute.`

/**
 * True when a failed read must run again: never for a client error (below 500), up to {@link RetryLimit} for the rest.
 * - `count` is the number of failed runs before this one, from 0.
 */
export function shouldRetry(count: number, error: unknown): boolean {
  if (!(error instanceof HttpError)) return count < RetryLimit.Other
  if (error.status < 500) return false
  return count < (GATEWAY_STATUSES.has(error.status) ? RetryLimit.Gateway : RetryLimit.Other)
}

/** Fetches JSON and checks it with `schema`. Shared by the data client and the command palette. */
export async function fetchJson<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    if (GATEWAY_STATUSES.has(response.status)) throw new HttpError(response.status, gatewayMessage(response.status))
    let message = text.trim()
    try {
      message = errorBodySchema.parse(JSON.parse(text)).error
    } catch {
      /* The body is plain text. */
    }
    throw new HttpError(response.status, message || `${init?.method ?? 'GET'} ${path} answered ${response.status}.`)
  }
  return schema.parse(await response.json())
}

export const catalogSchema = z.object({ queries: z.array(queryInfoSchema) })

/** `POST /api/query` answer (`explorer/lib/app.mjs` `toResult`). */
export const queryResultSchema = z.object({
  columns: z.array(z.object({ name: z.string(), type: z.string() })),
  rows: z.array(z.record(z.string(), z.unknown())),
  /** The server cut the rows at `rowCap` (10,000). Paged queries are never cut. */
  truncated: z.boolean(),
  rowCap: z.number(),
  elapsedMs: z.number(),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  /** ClickHouse statistics. `null` when the server did not report them. */
  rowsRead: z.number().nullable().optional(),
  bytesRead: z.number().nullable().optional(),
  /**
   * The `@optional` tables of the query that the database does not have yet (`queries/README.md`). The result then has no rows.
   * - Set only when a table is missing, for example `idb.media` before `stack/sql/099-media.sql`.
   */
  missingTables: z.array(z.string()).optional(),
})
export type QueryResult = z.infer<typeof queryResultSchema>

/** One QueryClient for the app. A minute of freshness matches the minute rounding of `from` and `to` in the keys. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: shouldRetry,
    },
  },
})

/** Query keys. Each key holds the projected params, so a filter change that a query ignores never refetches it. */
export const dataKeys = {
  catalog: ['catalog'] as const,
  /**
   * The key prefix of every run of one saved query, for all params and pages. Pass it to `cancelQueries`.
   */
  savedQuery: (name: string) => ['query', name] as const,
  query: (name: string, params: Readonly<Record<string, ParamValue>>, page: number) =>
    [...dataKeys.savedQuery(name), params, page] as const,
}

/** Every saved query by name. The list changes only when `queries/*.sql` changes, so it never goes stale in a tab. */
export function useQueryCatalog() {
  return useQuery({
    queryKey: dataKeys.catalog,
    queryFn: async () =>
      new Map((await fetchJson(DataRoute.Queries, catalogSchema)).queries.map((query) => [query.name, query])),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * Runs one saved query with already projected params.
 * Title columns (`title`, `label`) pass through {@link displayTitle}, as in the old `runQuery`: a first prompt that starts with markup reads as a title.
 */
export async function runSavedQuery(
  name: string,
  params: Readonly<Record<string, ParamValue>>,
  page = 0,
  signal?: AbortSignal,
): Promise<QueryResult> {
  const result = await fetchJson(DataRoute.Query, queryResultSchema, {
    method: 'POST',
    body: JSON.stringify({ name, params, page }),
    ...(signal ? { signal } : {}),
  })
  const titled = result.columns.filter((column) => TITLE_COLUMNS.has(column.name)).map((column) => column.name)
  if (titled.length === 0) return result
  const clean = (value: unknown) => (typeof value === 'string' ? displayTitle(value) : value)
  return {
    ...result,
    rows: result.rows.map((row) => ({
      ...row,
      ...Object.fromEntries(titled.map((column) => [column, clean(row[column])])),
    })),
  }
}

/** The global filters of the current URL. Reads the root search, so it works in every route and in the dock. */
export function useGlobalFilters(): GlobalFilters {
  const search = useRouterState({ select: (state) => state.location.search })
  return useMemo(() => pickFilters(search), [search])
}

/**
 * {@link effectiveFilters} for the current URL. The value changes at most once a minute while the URL stays the same.
 * Every view and the agent use it.
 */
export function useEffectiveFilters(): EffectiveFilters {
  const filters = useGlobalFilters()
  const minute = Math.floor(Date.now() / 60_000)
  return useMemo(() => effectiveFilters(filters, minute * 60_000, browserTimeZone()), [filters, minute])
}

export interface SavedQueryOptions {
  /** The query's own parameters and identifiers. They win over filter values. */
  params?: Readonly<Record<string, ParamValue | null | undefined>>
  /** Zero-based page of a paged query. */
  page?: number
  enabled?: boolean
  /** Overrides the client default for this query, in ms. For a slow query whose rows a Back must show at once (Search). */
  staleTime?: number
  /** Overrides the client default for this query, in ms. */
  gcTime?: number
  /** Default {@link QueryPeriod.Current}. */
  period?: QueryPeriod
}

/** Which time window a saved query runs over. */
export const QueryPeriod = {
  /** The filter range. The default. */
  Current: 'current',
  /** The period of the same length just before the filter range ({@link previousRange}). The query is off when the range has none ("All time"). */
  Previous: 'previous',
} as const
export type QueryPeriod = (typeof QueryPeriod)[keyof typeof QueryPeriod]

const isSetParam = (value: ParamValue | null | undefined) => value !== undefined && value !== null && value !== ''

/**
 * The params part of a query key.
 * - A rolling range (every range but "Custom") keys `from` and `to` on the range name and the period, not on bounds that move each minute. So a page that opens again after a minute finds its last result in the cache, shows it at once and refetches it because it is stale.
 * - A custom range keeps its fixed bounds. Bounds that the caller sets in `own` stay as they are.
 */
export function queryKeyParams(
  projected: Readonly<Record<string, ParamValue>>,
  range: FilterRange,
  period: QueryPeriod,
  own?: SavedQueryOptions['params'],
): Record<string, ParamValue> {
  const key: Record<string, ParamValue> = { ...projected }
  for (const bound of ['from', 'to'] as const) {
    const value = key[bound]
    if (value === undefined || isSetParam(own?.[bound])) continue
    if (range !== FilterRange.Custom) key[bound] = `${period}:${range}`
    else if (period !== QueryPeriod.Current) key[bound] = `${period}:${String(value)}`
  }
  return key
}

/** The params of one fetch: the filters at fetch time, moved to the previous period when asked. Null when that period does not exist. */
function fetchParams(
  query: QueryInfo,
  filters: GlobalFilters,
  period: QueryPeriod,
  own: SavedQueryOptions['params'],
): Record<string, ParamValue> | null {
  const now = effectiveFilters(filters, Date.now(), browserTimeZone())
  if (period === QueryPeriod.Current) return projectParams(query, now, own)
  const before = previousRange(now.from, now.to)
  return before ? projectParams(query, { ...now, ...before }, own) : null
}

/**
 * Runs a saved query with the global filters projected to the params it declares.
 * - `ignored` lists active filters the query does not apply. Show it on the card as "Ignores: …" ({@link ignoredFilters}).
 * - Session-scoped queries (`session`, `node` params) declare no filter params, so they ignore every filter. The session page says so once instead of a note per card.
 * - Pass a stable `params` object (a module constant or `useMemo`): it is a memo dependency.
 * - Keeps the previous rows while a new page or filter loads, so a table does not flash empty.
 * - The key holds the range name, not the moving bounds ({@link queryKeyParams}). The fetch computes `from` and `to` when it starts.
 *
 * <agent>
 * - Back to a page shows the cached rows at once: `isPlaceholderData` is false, and `isFetching` is true while a stale result refreshes. The router's `scrollRestoration` then finds the full page height.
 * - Never put `Date.now()` or the effective bounds in the key. The key then changes each minute, and each Back after a minute loads from empty (audit S04).
 * </agent>
 */
export function useSavedQuery(name: string, options: SavedQueryOptions = {}) {
  const catalog = useQueryCatalog()
  const raw = useGlobalFilters()
  const filters = useEffectiveFilters()
  const query: QueryInfo | undefined = catalog.data?.get(name)
  const page = options.page ?? 0
  const period = options.period ?? QueryPeriod.Current
  const comparable = period === QueryPeriod.Current || previousRange(filters.from, filters.to) !== null
  const projected = useMemo(
    () => (query ? projectParams(query, filters, options.params) : undefined),
    [query, filters, options.params],
  )
  const keyParams = useMemo(
    () => (projected ? queryKeyParams(projected, filters.range, period, options.params) : {}),
    [projected, filters.range, period, options.params],
  )
  const ignored = useMemo(() => (query ? ignoredFilters(query, filters) : []), [query, filters])
  const result = useQuery({
    queryKey: dataKeys.query(name, keyParams, page),
    queryFn: ({ signal }) => {
      const params = query ? fetchParams(query, raw, period, options.params) : null
      if (!params) throw new Error(`The ${name} query has no ${period} period for these filters.`)
      return runSavedQuery(name, params, page, signal)
    },
    enabled: projected !== undefined && comparable && (options.enabled ?? true),
    placeholderData: keepPreviousData,
    ...(options.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
    ...(options.gcTime !== undefined ? { gcTime: options.gcTime } : {}),
  })
  const missing = catalog.isSuccess && !query
  return { ...result, query, ignored, missing, catalogError: catalog.error }
}

/** One value of the filter bar with its part count in the time range, from `queries/filter_values.sql`. */
export interface FilterValue {
  value: string
  parts: number
}

const filterValueRowSchema = z.object({ dim: z.string(), value: z.string(), parts: z.coerce.number() })

/**
 * The values the filter bar offers, per dimension, for the current time range.
 * `filter_values` declares only `from` and `to`, so the other filters never narrow the lists.
 */
export function useFilterValues() {
  const result = useSavedQuery('filter_values')
  const byDimension = useMemo(() => {
    const map = new Map<string, FilterValue[]>()
    for (const raw of result.data?.rows ?? []) {
      const row = filterValueRowSchema.safeParse(raw)
      if (!row.success) continue
      const list = map.get(row.data.dim) ?? []
      list.push({ value: row.data.value, parts: row.data.parts })
      map.set(row.data.dim, list)
    }
    return map
  }, [result.data])
  return { ...result, byDimension }
}
