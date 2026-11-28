import { Link } from '@tanstack/react-router'
import { type ReactNode, useSyncExternalStore } from 'react'
import type { SearchSearch } from './search'

/** The Search page that opened a session, kept for the reader's "← Search results" link (the old `navState.listHash`, `explorer/public/core.js:98`). */
export interface SearchReturn {
  /** The `/session/$id` that the result opened. */
  sessionId: string
  /** The clicked match. On the way back, its row takes the focus, and the title of its session group takes the session-title morph. */
  partUid: string
  /** The Search page's own keys. The global filters come back through the root route's retained keys. */
  search: SearchSearch
  /** `scrollY` when the result was clicked. */
  scrollY: number
}

let entry: SearchReturn | null = null
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The Search page calls this on a plain click on a result. */
export function rememberSearchReturn(next: SearchReturn): void {
  entry = next
  for (const listener of listeners) listener()
}

export function useSearchReturn(): SearchReturn | null {
  return useSyncExternalStore(
    subscribe,
    () => entry,
    () => null,
  )
}

/** The same results on the screen: the text, the part type, the view, the page and the open session rows. */
const sameSearch = (a: SearchSearch, b: SearchSearch) =>
  a.q === b.q &&
  a.kind === b.kind &&
  a.group === b.group &&
  (a.page ?? 0) === (b.page ?? 0) &&
  (a.open ?? '') === (b.open ?? '')

/** True when the Search page shows the same results as the remembered one: the user came back from the session. */
export const isSearchReturn = (search: SearchSearch): boolean => entry !== null && sameSearch(entry.search, search)

/**
 * The scroll position to restore when the Search page shows the remembered results again: after the back link AND after the browser's Back.
 * - The router's own restore is not enough: when the cached rows are gone (after 10 minutes, or after a reload of the reader), the rows load after the first render and the router lands on a short page.
 * - The Search page calls this once per arrival, after its rows are drawn.
 */
export function takeScrollRestore(search: SearchSearch): number | null {
  return entry && sameSearch(entry.search, search) ? entry.scrollY : null
}

/**
 * "← Search results" for the reader (U2), or `fallback` when the session was not opened from Search.
 * - It links to the same Search URL. `resetScroll={false}` and the remembered `scrollY` ({@link takeScrollRestore}) put the page back where the user left it, as the old cached view did (`explorer/public/app.js:117-123`). The browser's Back takes the same path.
 *
 * <agent>
 * - U2: render `<SearchReturnLink sessionId={id} fallback={<Link to="/sessions">← Sessions</Link>} />` in the reader's crumbs. `sessionId` is the route's `$id`.
 * - The store is in memory only, as the old `navState` was: a reload of the reader shows the fallback.
 * </agent>
 */
export function SearchReturnLink({
  sessionId,
  fallback = null,
  className,
}: {
  sessionId: string
  fallback?: ReactNode
  className?: string
}) {
  const current = useSearchReturn()
  if (!current || current.sessionId !== sessionId) return <>{fallback}</>
  return (
    <Link to="/search" search={current.search} resetScroll={false} {...(className ? { className } : {})}>
      ← Search results
    </Link>
  )
}
