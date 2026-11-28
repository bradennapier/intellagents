import { useNavigate } from '@tanstack/react-router'
import { type MouseEvent, useCallback } from 'react'
import { setDockOpen } from '../agent-context'
import { withAsk } from '../root-search'
import { DOCK_SHEET_MAX_VIEWPORT } from './dock-state'
import { InternalLinkKind, matchInternalLink } from './link-matcher'

/**
 * Returns a click handler for links in agent answers and Saved notes. It returns `true` when it handled the click.
 * - An internal page link navigates through the router. The root keeps the filters (`retainSearchParams`), and the dock stays open. `ask` is not retained, so an expanded dock docks.
 * - An Ask link sets `?ask=<thread>` on the current page: the thread opens expanded there.
 * - Under 900 px the dock is a full-screen sheet over the page, so a page link closes it to show the page.
 * - A modified click (new tab, new window) and every other link keep the browser default.
 * @see {@link matchInternalLink} for what counts as internal.
 */
export function useFollowLink(): (event: MouseEvent<HTMLAnchorElement>, href: string) => boolean {
  const navigate = useNavigate()
  return useCallback(
    (event, href) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return false
      const link = matchInternalLink(href, window.location.href)
      if (!link) return false
      event.preventDefault()
      if (link.kind === InternalLinkKind.Ask) {
        void navigate({ to: '.', search: (previous) => withAsk(previous, link.thread) as never, resetScroll: false })
        return true
      }
      void navigate({ to: link.pathname as never, search: link.search as never })
      if (window.innerWidth < DOCK_SHEET_MAX_VIEWPORT) setDockOpen(false)
      return true
    },
    [navigate],
  )
}
