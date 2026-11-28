import { CHAT_CONTEXT_MAX, type ChatContext, type ChatFilters, type ChatRequest } from '../../../shared/contract'
import type { AgentContext, AgentFocus } from '../agent-context'
import { type EffectiveFilters, FILTER_KEYS } from '../filters'
import { ShareKey, type ShareState } from './dock-store'

/** Search keys that never reach the agent: the dock's own thread key and the demo flag. */
const PRIVATE_KEYS: ReadonlySet<string> = new Set(['ask', 'demo'])

/** URL filter keys. */
const FILTER_URL_KEYS: ReadonlySet<string> = new Set(FILTER_KEYS)

const TITLE_MAX = 300
/** The contract limits (`chatContextSchema.route`, `filterValue` in `shared/contract.ts`). A longer value would fail validation, and every send on that page would get a 400. */
const ROUTE_MAX = 4000
const FILTER_VALUE_MAX = 500
const SUMMARY_MAX = 2000

/**
 * The page path and search without the private keys.
 * @param dropFilters also removes every global filter key, for the filters chip off.
 */
export function cleanRoute(route: string, dropFilters: boolean): string {
  const index = route.indexOf('?')
  const path = index === -1 ? route : route.slice(0, index)
  const params = new URLSearchParams(index === -1 ? '' : route.slice(index + 1))
  for (const key of [...params.keys()])
    if (PRIVATE_KEYS.has(key) || (dropFilters && FILTER_URL_KEYS.has(key))) params.delete(key)
  const search = params.toString()
  return search ? `${path}?${search}` : path
}

/**
 * The focus as the request carries it.
 * - Filters off: only the kind, title and query name. The summary and the params come from rows the hidden filters selected (for example a project name in a session row), so they would leak the filters.
 */
function cleanFocus(focus: AgentFocus, dropFilters: boolean): NonNullable<ChatContext['focus']> {
  if (dropFilters)
    return {
      kind: focus.kind,
      title: focus.title.slice(0, TITLE_MAX),
      ...(focus.queryName ? { queryName: focus.queryName } : {}),
    }
  const params = focus.params
  return {
    kind: focus.kind,
    title: focus.title.slice(0, TITLE_MAX),
    ...(focus.queryName ? { queryName: focus.queryName } : {}),
    ...(params && Object.keys(params).length > 0 ? { params } : {}),
    ...(focus.summary ? { summary: focus.summary.slice(0, SUMMARY_MAX) } : {}),
  }
}

/** Drops `focus.summary`, then `focus.params`, until the context fits {@link CHAT_CONTEXT_MAX}. */
function fit(context: ChatContext): ChatContext {
  const size = (value: ChatContext) => new TextEncoder().encode(JSON.stringify(value)).length
  if (size(context) <= CHAT_CONTEXT_MAX || !context.focus) return context
  const { summary: _summary, ...withoutSummary } = context.focus
  const smaller = { ...context, focus: withoutSummary }
  if (size(smaller) <= CHAT_CONTEXT_MAX) return smaller
  const { params: _params, ...withoutParams } = withoutSummary
  return { ...context, focus: withoutParams }
}

export interface ChatContextInput {
  filters: EffectiveFilters
  context: AgentContext
  share: ShareState
}

/**
 * The `filters` and `context` fields of one chat request, after the share toggles.
 * - Filters off: no `filters`, and no filter key in `context.route` or `focus.params`. Without the strip, hidden filters would still reach the model through the route.
 * - Page off: no `context` at all (route, session, part and focus).
 * @see [unified-explorer spec, U4 "Share toggles"](../../../../docs/specs/unified-explorer/04-SPEC.md)
 */
export function buildChatContext({
  filters,
  context,
  share,
}: ChatContextInput): Pick<ChatRequest, 'filters' | 'context'> {
  const dropFilters = !share[ShareKey.Filters]
  const request: Pick<ChatRequest, 'filters' | 'context'> = {}
  if (!dropFilters)
    request.filters = Object.fromEntries(
      Object.entries(filters).map(([key, value]) => [
        key,
        typeof value === 'string' ? value.slice(0, FILTER_VALUE_MAX) : value,
      ]),
    ) as ChatFilters
  if (share[ShareKey.Page]) {
    request.context = fit({
      route: cleanRoute(context.route, dropFilters).slice(0, ROUTE_MAX),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      ...(context.partUid ? { partUid: context.partUid } : {}),
      ...(context.focus ? { focus: cleanFocus(context.focus, dropFilters) } : {}),
    })
  }
  return request
}
