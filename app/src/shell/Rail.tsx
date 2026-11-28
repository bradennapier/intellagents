import { AccountStatus } from './AccountStatus'
import { Link } from '@tanstack/react-router'
import { HistoryIcon } from 'lucide-react'
import { CLASSIC_HREF } from './nav'
import { NavList } from './NavList'

export function BrandMark() {
  return <span className="signal-mark" aria-hidden="true" />
}

/** The Classic link at the foot of the rail. On a phone the "More" sheet (`TabBar.tsx`) holds it. */
export function RailFooter() {
  return (
    <div className="rail-footer">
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
      <Link to="/" className="brand" aria-label="intelligents, Home">
        <BrandMark />
        <span className="brand-text">intelligents</span>
      </Link>
      <nav aria-label="Primary">
        <NavList />
      </nav>
      <RailFooter />
    </aside>
  )
}
