import { type ParamValue, type QueryInfo } from '../../data/catalog'
import { NO_PROJECT_VALUE, toNumber } from '../../data/format'
import { ProjectKey } from '../../../shared/contract'

/** The saved queries of the project page. */
export const ProjectQuery = {
  Totals: 'overview_totals',
  Daily: 'overview_daily',
  Sessions: 'sessions_list',
} as const

/** The first moment of the range of the project page: before any stored session. */
export const ALL_TIME_FROM = '2000-01-01T00:00:00.000Z'

/** How many of the newest sessions the page lists. */
export const SESSIONS_SHOWN = 10

/** How many of the newest AI calls the page lists for an owner. */
export const CALLS_SHOWN = 20

/** The filter parameters that the page always sends empty, so no default or URL value narrows a query. */
const OPEN_FILTERS: ReadonlySet<string> = new Set(['origin', 'host', 'harness', 'client', 'model', 'ticket', 'pr'])

/**
 * The params of one saved query for the project page: every parameter that the query declares, and nothing else.
 * - `project` is the project. `group` is `project` when the query has one.
 * - The range is all time: from {@link ALL_TIME_FROM} to the start of tomorrow (UTC), so the key stays the same all day.
 * - `tz` is the time zone of the browser, for the day buckets. Each other filter is `''` (all).
 * - A parameter that is not a filter keeps the default of the query.
 * <agent>The page never reads the URL filters. Do not add a filter input to this function.</agent>
 * @param query the catalog entry of the saved query.
 * @param project the project name, `''` for the sessions with no project.
 * @param now the current time, an input for tests.
 * @param tz the time zone of the browser.
 */
export function projectPageParams(
  query: QueryInfo,
  project: string,
  now: Date,
  tz: string,
): Record<string, ParamValue> {
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  const params: Record<string, ParamValue> = {}
  for (const { name } of query.params) {
    if (name === 'project') params[name] = project === ProjectKey.None ? NO_PROJECT_VALUE : project
    else if (name === 'from') params[name] = ALL_TIME_FROM
    else if (name === 'to') params[name] = tomorrow.toISOString()
    else if (name === 'tz') params[name] = tz
    else if (OPEN_FILTERS.has(name)) params[name] = ''
  }
  if (query.group) params.group = 'project'
  return params
}

/** The tiles of the page: `overview_totals` with `group = project` has one row. */
export interface ProjectTotals {
  sessions: number
  prompts: number
  toolCalls: number
  freshTokens: number
  /** ISO time of the first activity, or `''`. */
  firstTs: string
  /** ISO time of the last activity, or `''`. */
  lastTs: string
}

type Row = Readonly<Record<string, unknown>>

/** Reads the totals of the project from the rows of `overview_totals`. No row means no activity. */
export function projectTotals(rows: readonly Row[]): ProjectTotals {
  const sum = (key: string) => rows.reduce((total, row) => total + (toNumber(row[key]) ?? 0), 0)
  const times = (key: string) => rows.map((row) => String(row[key] ?? '')).filter((value) => value !== '')
  const sorted = (key: string) => times(key).sort()
  return {
    sessions: sum('sessions'),
    prompts: sum('prompts'),
    toolCalls: sum('tool_calls'),
    freshTokens: sum('fresh_tokens'),
    firstTs: sorted('first_ts')[0] ?? '',
    lastTs: sorted('last_ts').at(-1) ?? '',
  }
}
