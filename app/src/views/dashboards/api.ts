/**
 * @packageDocumentation
 * The browser side of the dashboard routes (`app/server/dashboards-rest.ts`): one client interface with an HTTP form and a demo form, and the React Query keys.
 * - Every read and write goes through {@link DashboardsApi}, so `?demo=1` runs the same pages on fixtures with no network call (`demo.ts`).
 */
import { z } from 'zod'
import { type Panel, panelSchema } from '../../../shared/contract'
import {
  type Dashboard,
  type DashboardList,
  dashboardListSchema,
  type DashboardPrefs,
  dashboardPrefsSchema,
  type DashboardSave,
  dashboardSchema,
  DASHBOARDS_PATH,
  type DashboardScope,
  type DashboardVersion,
  dashboardVersionSchema,
  type PinnedDashboard,
  pinnedDashboardSchema,
  type VariableValues,
  type WidgetResult,
  widgetResultSchema,
} from '../../../shared/dashboard'
import { accountHeaders } from '../../data/account'
import { apiPath } from '../../data/api-path'

/**
 * A failed dashboard request, with the HTTP status. A 409 means another save came first.
 */
export class DashboardHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/**
 * A conflict: another account or tab saved a newer version first.
 */
export const isConflict = (error: unknown): boolean => error instanceof DashboardHttpError && error.status === 409

/**
 * Every read and write of the dashboard pages.
 */
export interface DashboardsApi {
  list(): Promise<DashboardList>
  get(dashboardId: string, version?: number): Promise<Dashboard>
  versions(dashboardId: string): Promise<DashboardVersion[]>
  create(input: DashboardSave): Promise<Dashboard>
  save(dashboardId: string, input: DashboardSave): Promise<Dashboard>
  remove(dashboardId: string, baseVersion: number): Promise<Dashboard>
  restore(dashboardId: string, version: number, baseVersion: number): Promise<Dashboard>
  clone(dashboardId: string, input?: { title?: string; scope?: DashboardScope }): Promise<Dashboard>
  pins(): Promise<PinnedDashboard[]>
  setPin(dashboardId: string, pinned: boolean): Promise<PinnedDashboard[]>
  prefs(dashboardId: string): Promise<DashboardPrefs>
  savePrefs(dashboardId: string, prefs: DashboardPrefs): Promise<DashboardPrefs>
  /**
   * Runs the stored SQL of a widget. `version` runs the SQL of an older version.
   */
  runWidget(dashboardId: string, widgetId: string, variables: VariableValues, version?: number): Promise<WidgetResult>
  /**
   * Runs unsaved SQL: the editor preview.
   */
  runSql(sql: string, variables: VariableValues): Promise<WidgetResult>
  migrateLegacy(): Promise<{ dashboardId: string; title: string }[]>
  findLegacy(name: string): Promise<string | null>
  /**
   * The name-based panels of the first dashboard design (`GET /api/ai/panels`).
   */
  legacyPanels(): Promise<Panel[]>
  /**
   * Runs an older panel's SQL as the read-only user (`POST /api/sql`).
   */
  runLegacySql(sql: string): Promise<WidgetResult>
}

const errorBodySchema = z.object({ error: z.string() })

/**
 * The HTTP form of {@link DashboardsApi}. `account` adds the expected-account header, so a page that another tab signed out cannot write.
 */
export function createHttpDashboardsApi(account?: string): DashboardsApi {
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const response = await fetch(apiPath(path as `/api/${string}`), {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(account ? accountHeaders(account) : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let message = text.trim()
      try {
        message = errorBodySchema.parse(JSON.parse(text)).error
      } catch {
        /**
         * The body is plain text.
         */
      }
      throw new DashboardHttpError(response.status, message || `The request answered ${response.status}.`)
    }
    return schema.parse(await response.json())
  }
  const item = (id: string) => `${DASHBOARDS_PATH}/${encodeURIComponent(id)}`
  return {
    list: () => request(DASHBOARDS_PATH, dashboardListSchema),
    get: (id, version) => request(`${item(id)}${version ? `?version=${version}` : ''}`, dashboardSchema),
    versions: (id) => request(`${item(id)}/versions`, z.array(dashboardVersionSchema)),
    create: (input) => request(DASHBOARDS_PATH, dashboardSchema, { method: 'POST', body: input }),
    save: (id, input) => request(item(id), dashboardSchema, { method: 'PUT', body: input }),
    remove: (id, baseVersion) =>
      request(`${item(id)}?baseVersion=${baseVersion}`, dashboardSchema, { method: 'DELETE' }),
    restore: (id, version, baseVersion) =>
      request(`${item(id)}/restore`, dashboardSchema, { method: 'POST', body: { version, baseVersion } }),
    clone: (id, input = {}) => request(`${item(id)}/clone`, dashboardSchema, { method: 'POST', body: input }),
    pins: () => request(`${DASHBOARDS_PATH}/pins`, z.array(pinnedDashboardSchema)),
    setPin: (id, pinned) =>
      request(`${item(id)}/pin`, z.array(pinnedDashboardSchema), { method: 'PUT', body: { pinned } }),
    prefs: (id) => request(`${item(id)}/prefs`, dashboardPrefsSchema),
    savePrefs: (id, prefs) => request(`${item(id)}/prefs`, dashboardPrefsSchema, { method: 'PUT', body: prefs }),
    runWidget: (id, widgetId, variables, version) =>
      request(`${item(id)}/widgets/${encodeURIComponent(widgetId)}/result`, widgetResultSchema, {
        method: 'POST',
        body: { variables, ...(version ? { version } : {}) },
      }),
    runSql: (sql, variables) =>
      request(`${DASHBOARDS_PATH}/query`, widgetResultSchema, { method: 'POST', body: { sql, variables } }),
    migrateLegacy: async () =>
      (
        await request(
          `${DASHBOARDS_PATH}/legacy`,
          z.object({ created: z.array(z.object({ dashboardId: z.string(), title: z.string() })) }),
          { method: 'POST', body: {} },
        )
      ).created,
    findLegacy: async (name) =>
      (
        await request(
          `${DASHBOARDS_PATH}/legacy?name=${encodeURIComponent(name)}`,
          z.object({ dashboardId: z.string().nullable() }),
        )
      ).dashboardId,
    legacyPanels: () => request('/api/ai/panels', z.array(panelSchema)),
    runLegacySql: (sql) => request('/api/sql', widgetResultSchema, { method: 'POST', body: { sql } }),
  }
}

/**
 * The React Query keys of the dashboard pages. A demo key never shares a cache entry with a live key.
 * <agent>A write invalidates `all(demo)`: the list, the pins of the rail, the open dashboard and its history change together.</agent>
 */
export const dashboardKeys = {
  all: (demo: boolean) => ['dashboards', demo ? 'demo' : 'live'] as const,
  list: (demo: boolean) => [...dashboardKeys.all(demo), 'list'] as const,
  pins: (demo: boolean) => [...dashboardKeys.all(demo), 'pins'] as const,
  one: (demo: boolean, id: string, version?: number) =>
    [...dashboardKeys.all(demo), 'one', id, version ?? 'newest'] as const,
  versions: (demo: boolean, id: string) => [...dashboardKeys.all(demo), 'versions', id] as const,
  prefs: (demo: boolean, id: string) => [...dashboardKeys.all(demo), 'prefs', id] as const,
  /**
   * The results of one dashboard. A refresh invalidates this prefix.
   */
  results: (demo: boolean, id: string) => [...dashboardKeys.all(demo), 'results', id] as const,
  legacy: (demo: boolean) => [...dashboardKeys.all(demo), 'legacy'] as const,
}
