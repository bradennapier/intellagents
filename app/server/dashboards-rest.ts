/**
 * @packageDocumentation
 * The dashboard routes under `/api/ai/dashboards` (spec `combined-explorer` WS5). Every route needs a signed-in account.
 *
 * | Route | Effect |
 * | --- | --- |
 * | `GET /` | The dashboards the account can see, and the older panel groups. |
 * | `POST /` | Creates a dashboard after every widget query runs. |
 * | `GET /pins` | The account's pinned dashboards for the rail. |
 * | `POST /query` | Runs one read query with variable values: the editor preview. |
 * | `POST /legacy` | Moves the older panel groups into shared dashboards. |
 * | `GET /legacy?name=` | The dashboard that took over an older panel group. |
 * | `GET /:id` | One dashboard. `?version=` reads an older version. |
 * | `PUT /:id` | Saves a new version. `baseVersion` guards against a lost change. |
 * | `DELETE /:id` | Deletes the dashboard (owner only). `?baseVersion=` as for PUT. |
 * | `GET /:id/versions` | The history. |
 * | `POST /:id/restore` | Makes an older version the newest. |
 * | `POST /:id/clone` | A private copy for the account. |
 * | `PUT /:id/pin` | Pins or unpins for the account. |
 * | `GET`/`PUT /:id/prefs` | The account's own variable values and open groups. |
 * | `POST /:id/widgets/:widgetId/result` | Runs the stored SQL of one widget with variable values. |
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  dashboardIdSchema,
  dashboardPrefsSchema,
  dashboardSaveSchema,
  DashboardScope,
  DASHBOARDS_PATH,
  findWidget,
  variableValuesSchema,
  widgetIdSchema,
  WidgetKind,
  widgetParams,
} from '../shared/dashboard'
import { accountId } from './account'
import { HttpMethod, HttpStatus } from './constants'
import { type Actor, checkWidgets, DashboardStore, runWidgetQuery } from './dashboards'
import { jsonResponse, RequestError } from './errors'
import type { AiStore } from './store'

/**
 * The display name of the signed-in account, which the explorer sets beside the ID (`explorer/lib/app.mjs`). Empty when the explorer gives none.
 */
export function accountName(req: IncomingMessage): string {
  const name = 'explorerAccountName' in req ? req.explorerAccountName : undefined
  return typeof name === 'string' ? name.trim().slice(0, 200) : ''
}

/**
 * The signed-in account as the author of a change.
 */
export const actorOf = (req: IncomingMessage): Actor => ({ id: accountId(req), name: accountName(req) })

const queryBodySchema = z.object({
  sql: z.string().trim().min(1).max(16_384),
  variables: variableValuesSchema.optional(),
})
const resultBodySchema = z.object({
  variables: variableValuesSchema.optional(),
  version: z.number().int().min(1).optional(),
})
const restoreBodySchema = z.object({
  version: z.number().int().min(1),
  baseVersion: z.number().int().min(1).optional(),
  note: z.string().trim().max(300).optional(),
})
const cloneBodySchema = z.object({
  title: z.string().trim().max(200).optional(),
  scope: z.enum(DashboardScope).optional(),
})
const pinBodySchema = z.object({ pinned: z.boolean() })

const itemPath = new RegExp(
  `^${DASHBOARDS_PATH}/([^/]+)(?:/(versions|restore|clone|pin|prefs|widgets/([^/]+)/result))?$`,
)

/**
 * A positive whole number from a query string value, or undefined.
 */
function positiveInt(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined
  const number = Number(value)
  return number >= 1 ? number : undefined
}

const methodError = (allowed: string) =>
  new RequestError(`Use ${allowed} for this dashboard route.`, HttpStatus.MethodNotAllowed)

/**
 * Handles a dashboard route. Returns false when `pathname` is not a dashboard route.
 */
export async function handleDashboards(
  req: IncomingMessage,
  res: ServerResponse,
  context: { pathname: string; method: string; body: unknown },
  ai: AiStore,
): Promise<boolean> {
  const { pathname, method, body } = context
  if (pathname !== DASHBOARDS_PATH && !pathname.startsWith(`${DASHBOARDS_PATH}/`)) return false
  const store = new DashboardStore(ai)
  const search = new URL(req.url ?? pathname, 'http://localhost').searchParams
  const actor = actorOf(req)

  if (pathname === DASHBOARDS_PATH) {
    if (method === HttpMethod.Get) {
      jsonResponse(res, await store.list(actor.id))
      return true
    }
    if (method === HttpMethod.Post) {
      const input = dashboardSaveSchema.parse(body)
      await checkWidgets(ai, input.spec, null)
      jsonResponse(
        res,
        await store.create(actor, {
          spec: input.spec,
          scope: input.scope,
          note: input.note || 'Created the dashboard.',
        }),
        HttpStatus.Created,
      )
      return true
    }
    throw methodError('GET or POST')
  }
  if (pathname === `${DASHBOARDS_PATH}/pins`) {
    if (method !== HttpMethod.Get) throw methodError('GET')
    jsonResponse(res, await store.pins(actor.id))
    return true
  }
  if (pathname === `${DASHBOARDS_PATH}/query`) {
    if (method !== HttpMethod.Post) throw methodError('POST')
    const { sql, variables } = queryBodySchema.parse(body)
    jsonResponse(res, await runWidgetQuery(ai, sql, widgetParams(variables ?? {})))
    return true
  }
  if (pathname === `${DASHBOARDS_PATH}/legacy`) {
    if (method === HttpMethod.Get) {
      const name = search.get('name') ?? ''
      jsonResponse(res, { dashboardId: name ? await store.findLegacy(actor.id, name) : null })
      return true
    }
    if (method === HttpMethod.Post) {
      const created = await store.migrateLegacy(actor)
      jsonResponse(res, {
        created: created.map((dashboard) => ({ dashboardId: dashboard.dashboardId, title: dashboard.spec.title })),
      })
      return true
    }
    throw methodError('GET or POST')
  }

  const match = itemPath.exec(pathname)
  const id = dashboardIdSchema.safeParse(match?.[1])
  if (!match || !id.success) throw new RequestError('No dashboard has this ID.', HttpStatus.NotFound)
  const dashboardId = id.data
  const part = match[2]

  if (part === undefined) {
    if (method === HttpMethod.Get) {
      jsonResponse(res, await store.get(actor.id, dashboardId, positiveInt(search.get('version'))))
      return true
    }
    if (method === HttpMethod.Put) {
      const input = dashboardSaveSchema.parse(body)
      const before = await store.get(actor.id, dashboardId)
      await checkWidgets(ai, input.spec, before.spec)
      jsonResponse(
        res,
        await store.save(actor, dashboardId, {
          spec: input.spec,
          scope: input.scope,
          note: input.note || 'Changed the dashboard.',
          baseVersion: input.baseVersion,
        }),
      )
      return true
    }
    if (method === HttpMethod.Delete) {
      jsonResponse(res, await store.remove(actor, dashboardId, { baseVersion: positiveInt(search.get('baseVersion')) }))
      return true
    }
    throw methodError('GET, PUT or DELETE')
  }
  if (part === 'versions') {
    if (method !== HttpMethod.Get) throw methodError('GET')
    jsonResponse(res, await store.versions(actor.id, dashboardId))
    return true
  }
  if (part === 'restore') {
    if (method !== HttpMethod.Post) throw methodError('POST')
    jsonResponse(res, await store.restore(actor, dashboardId, restoreBodySchema.parse(body)))
    return true
  }
  if (part === 'clone') {
    if (method !== HttpMethod.Post) throw methodError('POST')
    jsonResponse(res, await store.clone(actor, dashboardId, cloneBodySchema.parse(body ?? {})), HttpStatus.Created)
    return true
  }
  if (part === 'pin') {
    if (method !== HttpMethod.Put) throw methodError('PUT')
    await store.setPin(actor.id, dashboardId, pinBodySchema.parse(body).pinned)
    jsonResponse(res, await store.pins(actor.id))
    return true
  }
  if (part === 'prefs') {
    if (method === HttpMethod.Get) {
      jsonResponse(res, await store.prefs(actor.id, dashboardId))
      return true
    }
    if (method === HttpMethod.Put) {
      jsonResponse(res, await store.savePrefs(actor.id, dashboardId, dashboardPrefsSchema.parse(body)))
      return true
    }
    throw methodError('GET or PUT')
  }
  if (method !== HttpMethod.Post) throw methodError('POST')
  const widgetId = widgetIdSchema.safeParse(match[3])
  const { variables, version } = resultBodySchema.parse(body ?? {})
  const dashboard = await store.get(actor.id, dashboardId, version)
  const widget = widgetId.success ? findWidget(dashboard.spec, widgetId.data) : undefined
  if (!widget || widget.kind === WidgetKind.Note)
    throw new RequestError('This dashboard has no query widget with this ID.', HttpStatus.NotFound)
  jsonResponse(res, await runWidgetQuery(ai, widget.sql, widgetParams(variables ?? dashboard.spec.defaults ?? {})))
  return true
}
