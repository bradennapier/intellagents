import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRightIcon, MessageSquareTextIcon, SearchIcon } from 'lucide-react'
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

/** Search the explorer from any page. Phone filters stay in this bar while desktop filters sit under the page title. */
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
          aria-label="Search sessions, transcripts and pages"
          onClick={openPalette}
        >
          <SearchIcon aria-hidden />
          <span className="search-trigger-text">Search sessions, transcripts and pages</span>
          <kbd className="key">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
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
