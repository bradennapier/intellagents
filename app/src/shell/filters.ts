import { z } from 'zod'

/**
 * Time ranges of the filter bar. Values and day counts match the old explorer's `RANGES` (`explorer/public/core.js`).
 */
export const FilterRange = {
  /** The last 24 hours. */
  Day: '24h',
  /** The last 7 days. */
  Week: '7d',
  /** The last 30 days. The default when `range` is absent, as in the old explorer and the server. */
  Month: '30d',
  /** The last 90 days. */
  Quarter: '90d',
  /** The last 365 days. */
  Year: '365d',
  /** No lower time bound (`from` = epoch 0). */
  All: 'all',
  /** `from` and `to` come from the URL. A missing or bad value falls back to the default bound. */
  Custom: 'custom',
} as const
export type FilterRange = (typeof FilterRange)[keyof typeof FilterRange]

/** Days back from now for each fixed range. `all` and `custom` have none. */
const RANGE_DAYS: Readonly<Partial<Record<FilterRange, number>>> = {
  [FilterRange.Day]: 1,
  [FilterRange.Week]: 7,
  [FilterRange.Month]: 30,
  [FilterRange.Quarter]: 90,
  [FilterRange.Year]: 365,
}

export const DEFAULT_RANGE: FilterRange = FilterRange.Month

/**
 * The `origin` filter as the URL holds it. Absent means {@link FilterOrigin.Interactive}.
 * @see {@link SavedQueryOrigin} for the value that the saved queries receive.
 */
export const FilterOrigin = {
  /** Sessions that a person started and typed into. The default. */
  Interactive: 'interactive',
  /** Sessions that a script, hook or scheduler started (SDK and exec clients). */
  Automated: 'automated',
  /** Both origins. The saved queries receive `''` for it. */
  All: 'all',
} as const
export type FilterOrigin = (typeof FilterOrigin)[keyof typeof FilterOrigin]

/** The `origin` value that a saved query receives. `''` means all origins (`explorer/lib/queries.mjs` `FILTER_DEFAULTS`). */
export const SavedQueryOrigin = {
  Interactive: 'interactive',
  Automated: 'automated',
  All: '',
} as const
export type SavedQueryOrigin = (typeof SavedQueryOrigin)[keyof typeof SavedQueryOrigin]

/**
 * The global filter keys in the URL, in the old explorer's order (`FILTER_KEYS`, `explorer/public/core.js:51`).
 * - The root route retains these keys on every navigation (`retainSearchParams` in `src/router.tsx`).
 * - A `<Link>` must never set one of these keys unless it means to change the filter: an explicit value replaces the retained one.
 */
export const FILTER_KEYS = [
  'range',
  'from',
  'to',
  'origin',
  'project',
  'host',
  'harness',
  'client',
  'model',
  'ticket',
  'pr',
] as const
export type FilterKey = (typeof FILTER_KEYS)[number]

/** A change to some filter keys. `undefined` or `''` clears a key. */
export type FilterPatch = Partial<Record<FilterKey, string | undefined>>

/**
 * The next search object after a filter change.
 * - A cleared key stays in the object with the value `undefined`. It is NOT deleted: the root route's `retainSearchParams` copies back every filter key that is missing from the next search, so a deleted key would return. `stringifySearch` drops `undefined`, so the URL loses the key.
 * - Non-filter keys pass through unchanged.
 */
export function applyFilterPatch(
  previous: Readonly<Record<string, unknown>>,
  patch: FilterPatch,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...previous }
  for (const [key, value] of Object.entries(patch)) next[key] = value === '' ? undefined : value
  return next
}

/** Filter dimensions with values from the `filter_values` saved query. */
export const DIMENSION_KEYS = ['project', 'host', 'harness', 'client', 'model', 'ticket', 'pr'] as const
export type DimensionKey = (typeof DIMENSION_KEYS)[number]

const text = z.string().trim().min(1).max(500).optional().catch(undefined)

/**
 * Zod schema of the global filter search params. Every key is optional, and a bad value is dropped, never an error page.
 * The search codec (`src/search-params.ts`) gives every value as a string.
 */
export const globalFilterSchema = z.object({
  range: z
    .enum(Object.values(FilterRange) as [FilterRange, ...FilterRange[]])
    .optional()
    .catch(undefined),
  from: text,
  to: text,
  origin: z
    .enum(Object.values(FilterOrigin) as [FilterOrigin, ...FilterOrigin[]])
    .optional()
    .catch(undefined),
  project: text,
  host: text,
  harness: text,
  client: text,
  model: text,
  ticket: text,
  pr: text,
})
export type GlobalFilters = z.infer<typeof globalFilterSchema>

/**
 * The filters with the server defaults applied, as every view, query and the agent receives them.
 * Each field name equals the saved-query parameter it feeds (`explorer/lib/queries.mjs` `FILTER_DEFAULTS`).
 */
export interface EffectiveFilters {
  /** The range the user picked, or {@link DEFAULT_RANGE}. Not a query parameter. */
  range: FilterRange
  /** Start of the time window, UTC ISO, rounded down to the minute so query keys stay stable for a minute. */
  from: string
  /** End of the time window, UTC ISO, rounded down to the minute. Default: now plus 60 s, as on the server. */
  to: string
  /** IANA time zone of the browser, for day and week buckets. */
  tz: string
  origin: SavedQueryOrigin
  /** `''` means all. `(none)` means sessions without a project. */
  project: string
  host: string
  harness: string
  client: string
  model: string
  ticket: string
  pr: string
}

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

const floorToMinute = (ms: number) => Math.floor(ms / MINUTE_MS) * MINUTE_MS
const iso = (ms: number) => new Date(floorToMinute(ms)).toISOString()

function parseTime(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : ms
}

const SAVED_ORIGIN: Readonly<Record<FilterOrigin, SavedQueryOrigin>> = {
  [FilterOrigin.Interactive]: SavedQueryOrigin.Interactive,
  [FilterOrigin.Automated]: SavedQueryOrigin.Automated,
  [FilterOrigin.All]: SavedQueryOrigin.All,
}

/** The browser time zone, as the old explorer sends it (`core.js` `filterParams`). */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/**
 * Turns the URL filters into the values that the saved queries take.
 * - `range` becomes `from` and `to`, with the server defaults (`from` = 30 days ago, `to` = now + 60 s).
 * - `custom` reads `from` and `to` from the URL. A missing or bad bound keeps its default.
 * - `origin` absent becomes `interactive`. `all` becomes `''`.
 * - `now` and `tz` are inputs, so tests and query keys are deterministic.
 */
export function effectiveFilters(
  filters: GlobalFilters,
  now: number = Date.now(),
  tz: string = browserTimeZone(),
): EffectiveFilters {
  const range = filters.range ?? DEFAULT_RANGE
  let from = now - 30 * DAY_MS
  let to = now + MINUTE_MS
  const days = RANGE_DAYS[range]
  if (days !== undefined) from = now - days * DAY_MS
  else if (range === FilterRange.All) from = 0
  else if (range === FilterRange.Custom) {
    from = parseTime(filters.from) ?? from
    to = parseTime(filters.to) ?? to
  }
  return {
    range,
    from: iso(Math.max(0, from)),
    to: iso(Math.max(0, to)),
    tz,
    origin: SAVED_ORIGIN[filters.origin ?? FilterOrigin.Interactive],
    project: filters.project ?? '',
    host: filters.host ?? '',
    harness: filters.harness ?? '',
    client: filters.client ?? '',
    model: filters.model ?? '',
    ticket: filters.ticket ?? '',
    pr: filters.pr ?? '',
  }
}

const RANGE_SHORT: Readonly<Record<FilterRange, string>> = {
  [FilterRange.Day]: '24 h',
  [FilterRange.Week]: '7 d',
  [FilterRange.Month]: '30 d',
  [FilterRange.Quarter]: '90 d',
  [FilterRange.Year]: '1 y',
  [FilterRange.All]: 'All time',
  [FilterRange.Custom]: 'Custom',
}

/**
 * The one-line value summary in the "Filters" button when the bar has no room for inline filters (audit S15): "30 d, Interactive, All projects".
 * - Other active dimensions add "+N".
 * @param projectText the display name of the project filter value (`projectName` in `data/format.ts`).
 */
export function filterButtonSummary(filters: GlobalFilters, projectText: (value: string) => string): string {
  const parts = [
    RANGE_SHORT[filters.range ?? DEFAULT_RANGE],
    ORIGIN_LABELS[filters.origin ?? FilterOrigin.Interactive],
    filters.project ? projectText(filters.project) : 'All projects',
  ]
  const others = DIMENSION_KEYS.filter((key) => key !== 'project' && filters[key]).length
  if (others) parts.push(`+${others}`)
  return parts.join(', ')
}

/** Ranges of this length or longer have no previous period: the old Trends page's limit. */
export const MAX_COMPARE_MS = 400 * DAY_MS

/**
 * The period of the same length just before `from`–`to`, or null when the range does not compare.
 * - Null for "All time" (`from` is epoch 0), an empty or bad range, or {@link MAX_COMPARE_MS} or more.
 * - Both bounds are UTC ISO. The previous `to` equals the current `from`.
 * - Home and Trends (`previousPeriod` in `views/trends/trends-model.ts`) use this one rule.
 */
export function previousRange(from: string, to: string): { from: string; to: string } | null {
  const start = Date.parse(from)
  const length = Date.parse(to) - start
  if (!(start > 0) || !(length > 0) || length >= MAX_COMPARE_MS) return null
  return { from: new Date(Math.max(0, start - length)).toISOString(), to: new Date(start).toISOString() }
}

/**
 * "previous 30 days" for the Home totals: the previous period of the same length as the range, or null when {@link previousRange} gives none.
 * A custom range says "previous period", because its length has no name.
 */
export function previousRangeText(range: FilterRange): string | null {
  if (range === FilterRange.All) return null
  if (range === FilterRange.Custom) return 'previous period'
  return range === FilterRange.Day
    ? 'previous 24 hours'
    : range === FilterRange.Year
      ? 'previous year'
      : `previous ${RANGE_DAYS[range] ?? 30} days`
}

/** Picks the global filter keys out of a full search object, for example a route's merged search. */
export function pickFilters(search: Readonly<Record<string, unknown>>): GlobalFilters {
  return globalFilterSchema.parse(Object.fromEntries(FILTER_KEYS.map((key) => [key, search[key]])))
}

/** Labels of the time ranges, for the filter bar and the one-line filter summary. */
export const RANGE_LABELS: Readonly<Record<FilterRange, string>> = {
  [FilterRange.Day]: 'Last 24 hours',
  [FilterRange.Week]: 'Last 7 days',
  [FilterRange.Month]: 'Last 30 days',
  [FilterRange.Quarter]: 'Last 90 days',
  [FilterRange.Year]: 'Last year',
  [FilterRange.All]: 'All time',
  [FilterRange.Custom]: 'Custom range',
}

export const ORIGIN_LABELS: Readonly<Record<FilterOrigin, string>> = {
  [FilterOrigin.Interactive]: 'Interactive',
  [FilterOrigin.Automated]: 'Automated',
  [FilterOrigin.All]: 'All origins',
}

export const DIMENSION_LABELS: Readonly<Record<DimensionKey, string>> = {
  project: 'Project',
  host: 'Host',
  harness: 'Harness',
  client: 'Client',
  model: 'Model',
  ticket: 'Ticket',
  pr: 'PR',
}

/**
 * One line that names the active filters, for example "Last 30 days, interactive sessions, project storefront".
 * The dock and the command palette show it. U4 sends the same facts to the agent.
 */
export function describeFilters(filters: GlobalFilters): string {
  const parts: string[] = [RANGE_LABELS[filters.range ?? DEFAULT_RANGE]]
  const origin = filters.origin ?? FilterOrigin.Interactive
  parts.push(origin === FilterOrigin.All ? 'all sessions' : `${ORIGIN_LABELS[origin].toLowerCase()} sessions`)
  for (const key of DIMENSION_KEYS) {
    const value = filters[key]
    if (value) parts.push(`${DIMENSION_LABELS[key].toLowerCase()} ${value}`)
  }
  return parts.join(', ')
}

const ORIGIN_SUMMARY: Readonly<Record<FilterOrigin, string>> = {
  [FilterOrigin.Interactive]: 'interactive sessions only',
  [FilterOrigin.Automated]: 'automated sessions only',
  [FilterOrigin.All]: 'all sessions',
}

/**
 * The filter sentence under each page title, as the old explorer writes it (`filterDescription` and `originText`, `explorer/public/pages.js:18-25,152`).
 * Example: "Last 30 days, Project storefront, interactive sessions only."
 * - A custom range shows its raw bounds: "2026-11-01T00:00 to now".
 * - No project filter adds "all projects".
 */
export function filterSummary(filters: GlobalFilters): string {
  const range = filters.range ?? DEFAULT_RANGE
  const parts = [
    range === FilterRange.Custom ? `${filters.from || '…'} to ${filters.to || 'now'}` : RANGE_LABELS[range],
  ]
  for (const key of DIMENSION_KEYS) {
    const value = filters[key]
    if (value) parts.push(`${DIMENSION_LABELS[key]} ${value}`)
  }
  if (!filters.project) parts.push('all projects')
  parts.push(ORIGIN_SUMMARY[filters.origin ?? FilterOrigin.Interactive])
  return `${parts.join(', ')}.`
}
