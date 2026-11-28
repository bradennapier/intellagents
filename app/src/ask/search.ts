import { isTrueParam } from '../search-params'

/** Search params of the old `/ask` URL, which redirects to `?ask=` (`src/router.tsx`). */
export interface AskSearch {
  /** `?demo=1`: fixtures instead of the server. No model call and no write leaves the tab. */
  demo?: true
  /** Remote id of the open thread. Absent: a new chat. */
  thread?: string
}

/** `demo` accepts every flag form, see {@link isTrueParam}. */
export function validateAskSearch(raw: Record<string, unknown>): AskSearch {
  const demo = isTrueParam(raw.demo)
  const thread = typeof raw.thread === 'string' && raw.thread.length > 0 ? raw.thread : undefined
  return { ...(demo ? { demo: true as const } : {}), ...(thread ? { thread } : {}) }
}
