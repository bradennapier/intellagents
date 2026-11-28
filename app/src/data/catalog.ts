import { z } from 'zod'
import { type EffectiveFilters, FilterRange, SavedQueryOrigin } from '../shell/filters'

/** One declared parameter of a saved query, as `GET /api/queries` lists it (`explorer/lib/queries.mjs` `describeQuery`). */
export const queryParamSchema = z.object({
  name: z.string(),
  type: z.string(),
  label: z.string().nullable(),
  default: z.string().nullable(),
  /** True when the server fills this parameter from the filter bar defaults (`FILTER_DEFAULTS`). */
  filter: z.boolean(),
})
export type QueryParam = z.infer<typeof queryParamSchema>

const identifierSchema = z.object({ options: z.array(z.string()), default: z.string() }).nullable()

/** One saved query (`queries/*.sql`) as `GET /api/queries` describes it. The SQL text is left out: no view needs it. */
export const queryInfoSchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  params: z.array(queryParamSchema),
  group: identifierSchema,
  split: identifierSchema,
  sort: identifierSchema,
  metric: identifierSchema,
  /** Rows per page when the query is paged, else 0. */
  paged: z.number(),
  hidden: z.boolean(),
  error: z.string().nullable(),
})
export type QueryInfo = z.infer<typeof queryInfoSchema>

/** The identifier choices a saved query can take (`IDENTIFIER_PARAMS` in `explorer/lib/queries.mjs`). */
export const IDENTIFIER_KEYS = ['group', 'split', 'sort', 'metric'] as const
export type IdentifierKey = (typeof IDENTIFIER_KEYS)[number]

/** Parameters that feed from {@link EffectiveFilters}. `range` is not one: it only shapes `from` and `to`. */
const FILTER_PARAM_KEYS = [
  'from',
  'to',
  'tz',
  'origin',
  'project',
  'host',
  'harness',
  'client',
  'model',
  'ticket',
  'pr',
] as const
type FilterParamKey = (typeof FILTER_PARAM_KEYS)[number]
const isFilterParam = (name: string): name is FilterParamKey => (FILTER_PARAM_KEYS as readonly string[]).includes(name)

export type ParamValue = string | number | boolean
export type QueryParams = Readonly<Record<string, ParamValue>>

const isSet = (value: ParamValue | null | undefined): value is ParamValue =>
  value !== undefined && value !== null && value !== ''

/**
 * Builds the `params` object of `POST /api/query` for one saved query.
 * - Sends only what the query declares: the server refuses undeclared parameters (`explorer/lib/queries.mjs:345`).
 * - A value in `extra` wins over the filter value. Filter parameters take {@link EffectiveFilters}.
 * - In `extra`, `''`, `null` and `undefined` mean "not set", so the filter value applies, as in the old explorer's `runQuery` (`explorer/public/core.js:166`). A form field left empty therefore keeps the filter. To query ALL values of a filter parameter, override it in `filters` instead: `projectParams(q, { ...filters, origin: '' })`.
 * - Identifiers (`group`, `split`, `sort`, `metric`) pass only when the query has them.
 * - Mirrors the old explorer's `runQuery` (`explorer/public/core.js`).
 */
export function projectParams(
  query: QueryInfo,
  filters: EffectiveFilters,
  extra: Readonly<Record<string, ParamValue | null | undefined>> = {},
): Record<string, ParamValue> {
  const params: Record<string, ParamValue> = {}
  for (const param of query.params) {
    const own = extra[param.name]
    if (isSet(own)) params[param.name] = own
    else if (param.filter && isFilterParam(param.name)) params[param.name] = filters[param.name]
  }
  for (const key of IDENTIFIER_KEYS) {
    const value = extra[key]
    if (query[key] && isSet(value)) params[key] = value
  }
  return params
}

/** User-facing filters, each with the query parameters that apply it. Time needs both `from` and `to`. */
const FILTER_COVERAGE = [
  { label: 'time range', params: ['from', 'to'] },
  { label: 'origin', params: ['origin'] },
  { label: 'project', params: ['project'] },
  { label: 'host', params: ['host'] },
  { label: 'harness', params: ['harness'] },
  { label: 'client', params: ['client'] },
  { label: 'model', params: ['model'] },
  { label: 'ticket', params: ['ticket'] },
  { label: 'PR', params: ['pr'] },
] as const

function isRestricting(label: (typeof FILTER_COVERAGE)[number]['label'], filters: EffectiveFilters): boolean {
  switch (label) {
    case 'time range':
      return filters.range !== FilterRange.All
    case 'origin':
      return filters.origin !== SavedQueryOrigin.All
    case 'PR':
      return filters.pr !== ''
    default:
      return filters[label] !== ''
  }
}

/**
 * The active filters that a query does not apply, for the "Ignores: …" note on a card.
 * - A filter counts only while it restricts something: "All time" and "All sessions" are never ignored.
 * - Session-scoped queries (`session`, `node`) ignore every filter by design; their page says so instead.
 */
export function ignoredFilters(query: QueryInfo, filters: EffectiveFilters): string[] {
  const declared = new Set(query.params.map((param) => param.name))
  return FILTER_COVERAGE.filter(
    (entry) => isRestricting(entry.label, filters) && !entry.params.every((name) => declared.has(name)),
  ).map((entry) => entry.label)
}
