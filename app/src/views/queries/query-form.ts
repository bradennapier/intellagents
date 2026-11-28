import { IDENTIFIER_KEYS, type IdentifierKey, type QueryInfo, type QueryParam } from '../../data/catalog'
import { QUERY_PARAM_PREFIX, type QueryParamKey, type QuerySearch } from './search'

/** The label of each identifier select (the old `ID_TEXT`, `explorer/public/pages.js:699`). */
export const IDENTIFIER_TEXT: Readonly<Record<IdentifierKey, string>> = {
  group: 'Group by',
  split: 'Split by',
  sort: 'Sort by',
  metric: 'Rank by',
}

/** The URL key of a saved query's own parameter: `p.<name>`. */
export const paramKey = (name: string): QueryParamKey => `${QUERY_PARAM_PREFIX}${name}`

/** The parameters the form shows: the query's own, not the ones the filter bar fills. */
export const ownParams = (query: QueryInfo): QueryParam[] => query.params.filter((param) => !param.filter)

/** The `<input>` type for a ClickHouse parameter type (the old runner's rule). */
export const InputType = {
  Number: 'number',
  Date: 'date',
  Text: 'text',
} as const
export type InputType = (typeof InputType)[keyof typeof InputType]

export const inputType = (type: string): InputType =>
  /Int|Float/.test(type) ? InputType.Number : type === 'Date' ? InputType.Date : InputType.Text

/**
 * The values a saved query runs with, from the URL (the old `extra`, `explorer/public/pages.js:695-698`).
 * - An identifier takes its URL value when the value is one of its options, else its default.
 * - An own parameter takes `p.<name>`, else its default, else `''`. `''` means "not sent": the filter value or the server default applies (`projectParams`).
 */
export function runValues(query: QueryInfo, search: Readonly<Partial<Record<string, string>>>): Record<string, string> {
  const values: Record<string, string> = {}
  for (const key of IDENTIFIER_KEYS) {
    const identifier = query[key]
    if (!identifier) continue
    const wanted = search[key]
    values[key] = wanted !== undefined && identifier.options.includes(wanted) ? wanted : identifier.default
  }
  for (const param of ownParams(query)) values[param.name] = search[paramKey(param.name)] ?? param.default ?? ''
  return values
}

/**
 * The URL change for a submitted form. `read(name)` returns a field's value by its `name`.
 * - A value equal to the default, or empty, clears its key, so the URL stays short and Back restores the default.
 * - Keys of other queries are not touched: the route drops them on a link to another query.
 */
export function searchPatch(query: QueryInfo, read: (name: string) => string): Partial<QuerySearch> {
  const patch: Partial<QuerySearch> = {}
  for (const key of IDENTIFIER_KEYS) {
    const identifier = query[key]
    if (!identifier) continue
    const value = read(key)
    patch[key] = value === '' || value === identifier.default ? undefined : value
  }
  for (const param of ownParams(query)) {
    const value = read(paramKey(param.name)).trim()
    patch[paramKey(param.name)] = value === '' || value === (param.default ?? '') ? undefined : value
  }
  return patch
}

/** Own parameters with no default and no value. The server refuses the run until each one has a value. */
export const missingRequired = (query: QueryInfo, values: Readonly<Record<string, string>>): QueryParam[] =>
  ownParams(query).filter((param) => param.default === null && !values[param.name])

/** True when applying `patch` leaves the URL as it is: the form then runs the query again instead. */
export const isSameSearch = (search: Readonly<Partial<Record<string, string>>>, patch: Partial<QuerySearch>): boolean =>
  Object.entries(patch).every(([key, value]) => (search[key] ?? undefined) === value)

/** How the form shows one own parameter. */
export const ParamControl = {
  /** A text, number or date input. */
  Field: 'field',
  /** A 0-or-1 value ("(1 = yes)", "1 = include …"): a checkbox. */
  Checkbox: 'checkbox',
  /** A bound where 0 means no limit, and the lower bound of the same pair: inside the closed "Limits" group. */
  Limit: 'limit',
} as const
export type ParamControl = (typeof ParamControl)[keyof typeof ParamControl]

const YES_NO = /\s*\(1 = yes\)\s*$|^1 = /
const NO_LIMIT = /,?\s*0 = no limit/

const isNoLimit = (param: QueryParam) => NO_LIMIT.test(param.label ?? '')

/** The control of a parameter. `all` is every own parameter of the query: a `min_x` is a limit when `max_x` is one. */
export function paramControl(param: QueryParam, all: readonly QueryParam[]): ParamControl {
  const text = param.label ?? ''
  if (YES_NO.test(text)) return ParamControl.Checkbox
  if (isNoLimit(param)) return ParamControl.Limit
  const pair = param.name.startsWith('min_')
    ? all.find((other) => other.name === `max_${param.name.slice(4)}`)
    : undefined
  return pair && isNoLimit(pair) ? ParamControl.Limit : ParamControl.Field
}

/**
 * The label of a parameter without the value notes that the control already shows: "(1 = yes)" on a checkbox, "0 = no limit" inside "Limits".
 * - "Duration below (seconds, 0 = no limit)" becomes "Duration below (seconds)". "1 = include the prompt" becomes "Include the prompt".
 */
export function paramLabel(param: QueryParam): string {
  const text = (param.label ?? param.name)
    .replace(YES_NO, '')
    .replace(NO_LIMIT, '')
    .replace(/\s*\(\s*\)/, '')
    .trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
