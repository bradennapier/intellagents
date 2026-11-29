import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRightIcon, MessageSquareTextIcon, SearchIcon } from 'lucide-react'
import { useId } from 'react'
import { setDockOpen, useDockOpen } from './agent-context'
import { openPalette } from './command/CommandPalette'
import { DOCK_ID } from './dock/Dock'
import { FilterBar } from './FilterBar'
import { useGlobalFilters } from '../data/client'
import { usePageName } from './focus'
import { usePhone } from './phone'
import { BrandMark } from './Rail'

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)

function PageTrail() {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const name = usePageName()
  const parent = path.startsWith('/session/') ? '/sessions' : path.startsWith('/query/') ? '/query' : '/'
  const label = parent === '/sessions' ? 'Sessions' : parent === '/query' ? 'Queries' : 'Explorer'
  return (
    <nav className="page-trail" aria-label="Page location">
      {path !== '/' && (
        <>
          <Link to={parent}>{label}</Link>
          <ChevronRightIcon aria-hidden />
        </>
      )}
      <span aria-current="page" title={name}>
        {name}
      </span>
    </nav>
  )
}

/**
 * Search the explorer from any page. Phone filters stay in this bar while desktop filters sit under the page title.
 * - The search button takes its name from its text and its key hint (`aria-labelledby`), so the name holds all of its visible text (WCAG 2.5.3, Lighthouse `label-content-name-mismatch`).
 * - `aria-labelledby` also reads hidden text: on a phone (`shell.css`, `width < 720px`) the button shows only its icon and keeps the same name.
 * - The space between the text and the `<kbd>` is load-bearing. Without it, axe (in Lighthouse) joins the two elements as "…pagesCtrl K", which no name contains. A space between flex items takes no room.
 */
export function TopBar({
  dockAvailable,
  filters,
  offNote = null,
}: {
  dockAvailable: boolean
  filters: boolean
  offNote?: string | null
}) {
  const dockOpen = useDockOpen()
  const phone = usePhone()
  const globalFilters = useGlobalFilters()
  const showNote = !filters && offNote && Object.values(globalFilters).some(Boolean)
  const searchTextId = useId()
  const searchKeyId = useId()
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <span className="topbar-brand">
          <BrandMark />
        </span>
        {!phone && <PageTrail />}
        {phone && filters ? <FilterBar /> : null}
        <button
          type="button"
          className="search-trigger"
          aria-haspopup="dialog"
          aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
          aria-labelledby={`${searchTextId} ${searchKeyId}`}
          onClick={openPalette}
        >
          <SearchIcon aria-hidden />
          <span id={searchTextId} className="search-trigger-text">
            Search sessions, transcripts and pages
          </span>{' '}
          <kbd id={searchKeyId} className="key">
            {isMac ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>
        {showNote ? <p className="filters-off">{offNote}</p> : null}
        {dockAvailable ? (
          <button
            type="button"
            className="topbar-ask"
            aria-expanded={dockOpen}
            aria-controls={DOCK_ID}
            onClick={() => setDockOpen(!dockOpen)}
          >
            <MessageSquareTextIcon aria-hidden />
            <span className="topbar-ask-text">Ask</span>
          </button>
        ) : null}
      </div>
    </header>
  )
}
