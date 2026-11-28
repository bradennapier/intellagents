import { useRouterState } from '@tanstack/react-router'
import { type RefObject, useEffect, useRef, useSyncExternalStore } from 'react'
import { routeTitle, stripBase } from './nav'

/** The visible app name, the last part of every document title. */
export const APP_NAME = 'intelligents'

function subscribeTitle(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => observer.disconnect()
}

const TITLE_SUFFIX = ` · ${APP_NAME}`

/** The current page title without the app name. Session and query pages supply their own titles. */
export function usePageName(): string {
  const title = useSyncExternalStore(
    subscribeTitle,
    () => document.title,
    () => '',
  )
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const name = title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : title
  return name.trim() || routeTitle(stripBase(pathname))
}

/** Marks a view's `h1` as the focus target after a route change. `ViewHeader` sets it. */
export const PAGE_TITLE_ATTR = 'data-page-title'

/**
 * Marks the element that takes focus back when the user returns from the session with this id.
 * Put it on the title link of a session row: `<a {...returnFocusProps(row.session_id)}>`.
 */
export const RETURN_FOCUS_ATTR = 'data-return-focus'
export const returnFocusProps = (sessionId: string) => ({ [RETURN_FOCUS_ATTR]: sessionId })

/** Sets the document title, "Sessions · intelligents", while the view is on screen. */
export function usePageTitle(title: string | undefined): void {
  useEffect(() => {
    if (title) document.title = `${title} · ${APP_NAME}`
  }, [title])
}

const sessionIdOf = (pathname: string): string | null => {
  const match = /^\/session\/([^/]+)/.exec(stripBase(pathname))
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

/**
 * Moves focus after a route change, as the old explorer did (`routeFocus`, `explorer/public/app.js:165`):
 * 1. Back from a session: the row of that session ({@link RETURN_FOCUS_ATTR}), without scrolling, so restored scroll stays.
 * 2. Else the view's `h1` ({@link PAGE_TITLE_ATTR}), else the main region.
 * - Skipped on the first render, and while focus is inside `skipInside` (the dock): a link clicked in the agent panel keeps focus there (U4).
 * - A search-param change (a filter) is not a route change: focus stays.
 * - Pass the RESOLVED pathname (`state.resolvedLocation`): `state.location` changes before the new view mounts, and focus on the old view's `h1` was lost to `<body>` when it unmounted.
 */
export function useRouteFocus(pathname: string, main: RefObject<HTMLElement | null>, skipInside: string): void {
  const previous = useRef<string | null>(null)
  useEffect(() => {
    const from = previous.current
    previous.current = pathname
    if (from === null || from === pathname) return
    if (document.activeElement?.closest(skipInside)) return
    const root = main.current
    if (!root) return
    const back = sessionIdOf(from)
    const row = back ? root.querySelector<HTMLElement>(`[${RETURN_FOCUS_ATTR}="${CSS.escape(back)}"]`) : null
    const target = row ?? root.querySelector<HTMLElement>(`[${PAGE_TITLE_ATTR}]`) ?? root
    target.focus({ preventScroll: true })
  }, [pathname, main, skipInside])
}

/** The skip link's action: focus the view's `h1`, else the main region (the old skip button, `explorer/public/app.js:229`). */
export function skipToContent(main: HTMLElement | null): void {
  const target = main?.querySelector<HTMLElement>(`[${PAGE_TITLE_ATTR}]`) ?? main
  target?.focus()
}
