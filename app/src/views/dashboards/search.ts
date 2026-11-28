/**
 * @packageDocumentation
 * Search params of `/dashboards` and `/dashboards/$dashboardId`.
 * - Values arrive as strings (`src/search-params.ts`), so numbers use `z.coerce` and a flag accepts every form of {@link isTrueParam}.
 * - The variable keys follow Datadog: `tpl_var_<name>`, `from_ts`, `to_ts`, plus `time` for a preset. They never use a global filter key (`shell/filters.ts` `FILTER_KEYS`): the root route keeps those on every page, so a dashboard value would leak into other pages.
 */
import { z } from 'zod'
import { isTrueParam } from '../../search-params'
import {
  DashboardScope,
  type DashboardPrefs,
  type DashboardSpec,
  DEFAULT_TIME,
  TimePreset,
  VARIABLE_NAMES,
  type VariableName,
  type VariableValues,
  widgetIdSchema,
} from '../../../shared/dashboard'

/**
 * A flag param: true, or absent.
 */
const flag = z
  .unknown()
  .transform((value) => (isTrueParam(value) ? (true as const) : undefined))
  .optional()
const text = z.string().min(1).max(200).optional().catch(undefined)

/**
 * The sort order of the dashboard list.
 */
export const DashboardSort = {
  /**
   * The newest change first. The default.
   */
  Recent: 'recent',
  /**
   * By title, A to Z.
   */
  Title: 'title',
} as const
export type DashboardSort = (typeof DashboardSort)[keyof typeof DashboardSort]

/**
 * Whose dashboards the list shows.
 */
export const OwnerFilter = {
  /**
   * Dashboards that the reader owns.
   */
  Mine: 'mine',
  /**
   * Dashboards that other accounts own (all shared).
   */
  Others: 'others',
} as const
export type OwnerFilter = (typeof OwnerFilter)[keyof typeof OwnerFilter]

/**
 * Search params of `/dashboards`.
 */
export const dashboardsSearchSchema = z.object({
  /**
   * Text that the title or the description must contain.
   */
  q: text,
  scope: z.enum(DashboardScope).optional().catch(undefined),
  owner: z.enum(OwnerFilter).optional().catch(undefined),
  /**
   * Only the pinned dashboards.
   */
  pinned: flag,
  sort: z.enum(DashboardSort).optional().catch(undefined),
  /**
   * An older name-based panel group (`ai.panels`). Old links of the first dashboard design use it.
   * <agent>The page sends a name that a dashboard took over to that dashboard (`GET /api/ai/dashboards/legacy?name=`).</agent>
   */
  name: z.coerce.string().min(1).optional().catch(undefined),
  /**
   * `?demo=1`: fixtures in place of the server. The page makes no API call.
   */
  demo: flag,
})
export type DashboardsSearch = z.infer<typeof dashboardsSearchSchema>

/**
 * `tpl_var_<name>` for each variable.
 */
export const VARIABLE_KEYS = {
  project: 'tpl_var_project',
  model: 'tpl_var_model',
  harness: 'tpl_var_harness',
  host: 'tpl_var_host',
} as const satisfies Record<VariableName, `tpl_var_${VariableName}`>

/**
 * The URL value of a variable set to "all". An absent key means "the saved or default value".
 */
export const ALL_VALUES = '*'

/**
 * The auto-refresh intervals that a link can ask for, in seconds (`VariableBar.tsx` `REFRESH_CHOICES` labels each one).
 * - Another value, for example `?refresh=1`, turns auto-refresh off: a link cannot run every widget query each second while the control shows "Off".
 */
export const REFRESH_SECONDS: readonly number[] = [30, 60, 300, 900]

/**
 * Search params of `/dashboards/$dashboardId`.
 */
export const dashboardSearchSchema = z.object({
  time: z.enum(TimePreset).optional().catch(undefined),
  /**
   * A custom range start, in epoch milliseconds. Needs `to_ts`.
   */
  from_ts: z.coerce.number().int().nonnegative().optional().catch(undefined),
  to_ts: z.coerce.number().int().nonnegative().optional().catch(undefined),
  tpl_var_project: text,
  tpl_var_model: text,
  tpl_var_harness: text,
  tpl_var_host: text,
  /**
   * Auto-refresh every this many seconds, one of {@link REFRESH_SECONDS}. Absent or another value: off.
   */
  refresh: z.coerce
    .number()
    .int()
    .refine((seconds) => REFRESH_SECONDS.includes(seconds))
    .optional()
    .catch(undefined),
  /**
   * An older version, read only, with a banner.
   */
  version: z.coerce.number().int().min(1).optional().catch(undefined),
  /**
   * Open in edit mode.
   */
  edit: flag,
  /**
   * The widget in the full-screen dialog.
   */
  widget: widgetIdSchema.optional().catch(undefined),
  demo: flag,
})
export type DashboardSearch = z.infer<typeof dashboardSearchSchema>

/**
 * The variable values of the page. Each value comes from the first source that has it: the URL, the reader's saved values, the dashboard defaults.
 * - `*` in the URL means "all" and wins over a saved or default value.
 */
export function resolveVariables(
  search: DashboardSearch,
  prefs: DashboardPrefs | undefined,
  spec: DashboardSpec | undefined,
): VariableValues {
  const saved = prefs?.variables ?? {}
  const defaults = spec?.defaults ?? {}
  const values: VariableValues = {}
  if (search.from_ts !== undefined && search.to_ts !== undefined && search.from_ts < search.to_ts) {
    values.fromTs = search.from_ts
    values.toTs = search.to_ts
  } else {
    values.time = search.time ?? saved.time ?? defaults.time ?? DEFAULT_TIME
  }
  for (const name of VARIABLE_NAMES) {
    const fromUrl = search[VARIABLE_KEYS[name]]
    const value =
      fromUrl !== undefined ? (fromUrl === ALL_VALUES ? undefined : fromUrl) : (saved[name] ?? defaults[name])
    if (value) values[name] = value
  }
  return values
}

/**
 * The search params that set variable `name` to `value` (`''` is all).
 */
export const variableSearch = (name: VariableName, value: string) => ({
  [VARIABLE_KEYS[name]]: value === '' ? ALL_VALUES : value,
})

/**
 * The search params of a link that reproduces the view for any reader: every resolved value is explicit.
 * - A key that the link leaves out falls back to the recipient's own saved values (`resolveVariables`), so the time and all four variables are always written. A variable set to "all" is {@link ALL_VALUES}.
 * - `widgetParams` reads all four variables, also the ones that the bar does not offer, so the link writes all four.
 * - Keeps `refresh`, `version` and `demo`. Leaves out `edit` and `widget`.
 */
export function shareSearch(values: VariableValues, search: DashboardSearch): DashboardSearch {
  const time =
    values.fromTs !== undefined && values.toTs !== undefined
      ? { from_ts: values.fromTs, to_ts: values.toTs }
      : { time: values.time ?? DEFAULT_TIME }
  const variables = Object.fromEntries(VARIABLE_NAMES.map((name) => [VARIABLE_KEYS[name], values[name] || ALL_VALUES]))
  return {
    ...time,
    ...variables,
    ...(search.refresh ? { refresh: search.refresh } : {}),
    ...(search.version !== undefined ? { version: search.version } : {}),
    ...(search.demo ? { demo: true as const } : {}),
  }
}

/**
 * The values to save for the reader: what the variable bar shows now. A custom range saves no time.
 */
export function prefsVariables(values: VariableValues): NonNullable<DashboardPrefs['variables']> {
  return {
    ...(values.time ? { time: values.time } : {}),
    ...Object.fromEntries(VARIABLE_NAMES.flatMap((name) => (values[name] ? [[name, values[name]]] : []))),
  }
}
