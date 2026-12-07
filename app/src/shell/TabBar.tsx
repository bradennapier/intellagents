import { AccountStatus } from './AccountStatus'
import { Link, useRouterState } from '@tanstack/react-router'
import { EllipsisIcon, HistoryIcon, MessageSquareTextIcon } from 'lucide-react'
import { setDockOpen, useDockOpen } from './agent-context'
import { DOCK_ID } from './dock/Dock'
import { CLASSIC_HREF, MORE_ITEMS, NAV_ITEMS, navOwner, TAB_PATHS } from './nav'
import { closeSheet, openSheet } from './sheet/Sheet'
import { UpdateMoreRow } from './update/UpdateButton'

/**
 * Link activity on the exact path only. {@link navOwner} sets `aria-current` for the pages under a tab (`/session/$id` under Sessions).
 * - Without it, TanStack marks `/` active on every page.
 */
const EXACT = { exact: true, includeSearch: false } as const

/**
 * The "More" sheet: the update row (owner only), the account, the pages that have no tab, then the Classic app.
 * - A page row tap goes to the page, and the path change closes the sheet. The update row opens the update details as the next sheet level.
 */
function MoreList() {
  const owner = useRouterState({ select: (state) => navOwner(state.location.pathname) })
  return (
    <nav aria-label="More pages">
      <ul className="sheet-list">
        <UpdateMoreRow />
        <li className="sheet-row">
          <AccountStatus />
        </li>
        {MORE_ITEMS.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              className="sheet-row"
              activeOptions={EXACT}
              aria-current={owner === item.to ? 'page' : undefined}
              onClick={owner === item.to ? closeSheet : undefined}
            >
              <item.icon aria-hidden />
              <span>{item.label}</span>
            </Link>
          </li>
        ))}
        <li>
          <a className="sheet-row" href={CLASSIC_HREF}>
            <HistoryIcon aria-hidden />
            <span>Classic app</span>
          </a>
        </li>
      </ul>
    </nav>
  )
}

/**
 * The phone tab bar (mobile/MOBILE.md "Shell" item 2): Home, Sessions, Search, Ask and More, fixed at the bottom edge with the safe area below.
 * - The current page has `aria-current="page"`: a flat accent bar over the tab and the accent label, not color alone. A page in "More" marks "More".
 * - "Ask" opens the dock, which is a full-height sheet on a phone (`dock/Dock.tsx`, `DockMode.Sheet`). "More" opens the shared sheet.
 * - CSS shows it only under 720 px (`shell.css` "Tab bar"). `--tabbar-h` in `ui.css` is its height; the main area pads its end by it.
 */
export function TabBar() {
  const owner = useRouterState({ select: (state) => navOwner(state.location.pathname) })
  const dockOpen = useDockOpen()
  const inMore = !(TAB_PATHS as readonly string[]).includes(owner)
  return (
    <nav className="tabbar" aria-label="Tabs">
      <ul className="tabbar-list">
        {TAB_PATHS.map((path) => {
          const item = NAV_ITEMS.find((entry) => entry.to === path)
          if (!item) return null
          return (
            <li key={path}>
              <Link to={path} className="tab" aria-current={owner === path ? 'page' : undefined} activeOptions={EXACT}>
                <item.icon aria-hidden />
                <span>{item.label}</span>
              </Link>
            </li>
          )
        })}
        <li>
          <button
            type="button"
            className="tab"
            aria-expanded={dockOpen}
            aria-controls={DOCK_ID}
            onClick={() => setDockOpen(!dockOpen)}
          >
            <MessageSquareTextIcon aria-hidden />
            <span>Ask</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            className="tab"
            aria-haspopup="dialog"
            data-current={inMore ? '' : undefined}
            onClick={() => openSheet({ title: 'More', content: <MoreList /> })}
          >
            <EllipsisIcon aria-hidden />
            <span>More</span>
          </button>
        </li>
      </ul>
    </nav>
  )
}
