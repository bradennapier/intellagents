import { AccountStatus } from './AccountStatus'
import { Link } from '@tanstack/react-router'
import { HistoryIcon } from 'lucide-react'
import { CLASSIC_HREF } from './nav'
import { NavList } from './NavList'
import { UpdateRailButton } from './update/UpdateButton'
import { UpdateDialogHost } from './update/UpdateDialog'

export function BrandMark() {
  return <span className="signal-mark" aria-hidden="true" />
}

/** The foot of the rail: the update button (owner only), the account and the Classic link. On a phone the "More" sheet (`TabBar.tsx`) holds them. */
export function RailFooter() {
  return (
    <div className="rail-footer">
      <UpdateRailButton />
      <UpdateDialogHost />
      <AccountStatus />
      <a className="nav-link" href={CLASSIC_HREF}>
        <HistoryIcon aria-hidden />
        <span>Classic app</span>
      </a>
    </div>
  )
}

/** The left rail on screens 720 px and wider: brand, primary navigation, and the footer links. Narrower screens use the tab bar (`TabBar.tsx`). */
export function Rail() {
  return (
    <aside className="rail" aria-label="Sidebar">
      <Link to="/" className="brand" aria-label="intellagents, Home">
        <BrandMark />
        <span className="brand-text">intellagents</span>
      </Link>
      <nav aria-label="Primary">
        <NavList />
      </nav>
      <RailFooter />
    </aside>
  )
}
