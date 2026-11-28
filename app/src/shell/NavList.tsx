import { Link, useRouterState } from '@tanstack/react-router'
import { useId } from 'react'
import { MessageSquareTextIcon, PinIcon } from 'lucide-react'
import { setDockOpen, useDockOpen } from './agent-context'
import { DOCK_ID } from './dock/Dock'
import { MAX_RAIL_PINS, usePinnedDashboards } from '../views/dashboards/pins'
import { NavGroup, navOwner, RAIL_ITEMS } from './nav'

/**
 * The rail "Ask" entry: opens and closes the docked chat panel next to the page, the same panel and the same toggle as the top bar "Ask" button (`TopBar.tsx`).
 * A button, not a link: it does not go to another page. `?ask=` (the expanded chat) stays for links and the palette's threads.
 */
function AskEntry({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const dockOpen = useDockOpen()
  return (
    <button
      type="button"
      className="nav-link rail-button rail-ask"
      aria-expanded={dockOpen}
      aria-controls={DOCK_ID}
      onClick={() => {
        onNavigate?.()
        setDockOpen(!dockOpen)
      }}
    >
      <MessageSquareTextIcon aria-hidden />
      <span>Ask</span>
    </button>
  )
}

const GROUPS = Object.values(NavGroup)

/**
 * The primary links of the rail in their sections ({@link NavGroup}), then the Ask entry. On a phone the tab bar (`TabBar.tsx`) replaces them.
 * - Each section is its own list, named by its label. The first section has no visible label: it follows the brand.
 * - `aria-current="page"` marks the page that owns the current path (`navOwner`). CSS gives it the accent wash, accent text and a flat accent bar (`.nav-cursor`, which slides between links in a view transition).
 * - The dashboards that the account pinned stand under "Dashboards", one quieter link for each (`views/dashboards/pins.ts`). The server keeps the pins per account.
 */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const labelId = useId()
  const pins = usePinnedDashboards()
  /** The rail page that owns the current path: `/session/$id` marks Sessions, `/query/$name` marks Queries. */
  const owner = useRouterState({ select: (state) => navOwner(state.location.pathname) })
  return (
    <>
      {GROUPS.map((group, index) => (
        <div key={group} className="nav-group">
          <p id={`${labelId}-${group}`} className="nav-group-label" {...(index === 0 ? { 'data-first': '' } : {})}>
            {group}
          </p>
          <ul className="nav-list" aria-labelledby={`${labelId}-${group}`}>
            {RAIL_ITEMS.filter((item) => item.group === group).map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className="nav-link"
                  aria-current={owner === item.to ? 'page' : undefined}
                  activeOptions={{ exact: item.to === '/', includeSearch: false }}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                >
                  <span className="nav-cursor" aria-hidden="true" />
                  <item.icon aria-hidden />
                  <span>{item.label}</span>
                </Link>
                {item.to === '/dashboards' && pins.length > 0 ? (
                  <ul className="nav-sublist" aria-label="Pinned dashboards">
                    {pins.slice(0, MAX_RAIL_PINS).map((pin) => (
                      <li key={pin.dashboardId}>
                        <Link
                          to="/dashboards/$dashboardId"
                          params={{ dashboardId: pin.dashboardId }}
                          className="nav-link nav-sublink"
                          activeOptions={{ includeSearch: false }}
                          {...(onNavigate ? { onClick: onNavigate } : {})}
                        >
                          <PinIcon aria-hidden />
                          <span title={pin.title}>{pin.title}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="nav-group nav-group-ask">
        <AskEntry onNavigate={onNavigate} />
      </div>
    </>
  )
}
