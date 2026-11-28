import { isTrueParam } from '../search-params'
import { SavedTab } from '../../shared/contract'

export { SavedTab }

/**
 * Tab order on the page. The tab transition reads it to pick the slide direction.
 * - `SavedTab.Dashboards` is not a tab of this page: dashboards have their own page (`/dashboards`), and `/saved?tab=dashboards` redirects there (`router.tsx`).
 */
export const SAVED_TABS: readonly SavedTab[] = [SavedTab.Notes, SavedTab.Tags]

/** Search params of `/saved`. */
export interface SavedSearch {
  /** Absent: {@link SavedTab.Notes}. */
  tab?: SavedTab
  /** `?demo=1`: fixtures instead of the server. The page makes no API call. */
  demo?: true
  /** The open tag on the Tags tab. */
  tag?: string
  /** The selected dashboard on the Dashboards tab. */
  dashboard?: string
  /** Text in the tag search box on the Tags tab. It filters the cloud by case-insensitive substring. */
  tq?: string
}

const isTab = (value: unknown): value is SavedTab => SAVED_TABS.some((tab) => tab === value)

/** `demo` accepts every flag form ({@link isTrueParam}). A numeric `tq` turns back into text. */
export function validateSavedSearch(raw: Record<string, unknown>): SavedSearch {
  const demo = isTrueParam(raw.demo)
  const tab = isTab(raw.tab) && raw.tab !== SavedTab.Notes ? raw.tab : undefined
  const tag = typeof raw.tag === 'string' && raw.tag.length > 0 ? raw.tag : undefined
  const dashboard = typeof raw.dashboard === 'string' && raw.dashboard.length > 0 ? raw.dashboard : undefined
  const tq =
    typeof raw.tq === 'string' && raw.tq.length > 0 ? raw.tq : typeof raw.tq === 'number' ? String(raw.tq) : undefined
  return {
    ...(tab ? { tab } : {}),
    ...(demo ? { demo: true as const } : {}),
    ...(tag ? { tag } : {}),
    ...(dashboard ? { dashboard } : {}),
    ...(tq ? { tq } : {}),
  }
}
