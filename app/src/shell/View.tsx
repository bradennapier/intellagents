import './card.css'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { Link } from '@tanstack/react-router'
import { FilterXIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { useGlobalFilters } from '../data/client'
import { FilterBar } from './FilterBar'
import { usePhone } from './phone'
import { filterSummary } from './filters'
import { PAGE_TITLE_ATTR, usePageTitle } from './focus'

/** The old explorer's filter sentence under a page title ({@link filterSummary}). */
export function FilterSummary() {
  return <p className="filter-summary">{filterSummary(useGlobalFilters())}</p>
}

export interface ViewHeaderProps {
  title: string
  /** Shows the filter sentence under the title. Off for pages that ignore the global filters (a session, SQL, 404). */
  filters?: boolean
  /** Shows the filter controls under the title on a wide screen. The phone shows them in the top bar. */
  filterControls?: boolean
  /**
   * One sentence that explains the page. It leaves the screen in a narrow page column (`.view-intro` in `shell.css`): the title already names the page there. Screen readers still read it.
   * - Put a message that the reader must see (an error, a warning, a range note) in `children`, never here.
   */
  intro?: ReactNode
  children?: ReactNode
}

/**
 * The heading block of a view.
 * - Sets the document title ("Sessions · intelligents").
 * - The `h1` is the focus target after a route change (`shell/focus.ts`), as `#page-title` was in the old explorer.
 */
export function ViewHeader({ title, filters = true, filterControls = filters, intro, children }: ViewHeaderProps) {
  const phone = usePhone()
  usePageTitle(title)
  return (
    <header className="view-header">
      <h1 tabIndex={-1} {...{ [PAGE_TITLE_ATTR]: '' }}>
        {title}
      </h1>
      {filters ? <FilterSummary /> : null}
      {intro ? <p className="view-intro">{intro}</p> : null}
      {children}
      {filterControls && !phone ? <FilterBar /> : null}
    </header>
  )
}

/** The indeterminate spinner from the modern-web-guidance "spinner" guide: a native `<progress>`, so assistive technology announces it. */
export function Spinner({ label, className }: { label: string; className?: string }) {
  return <progress className={`spinner${className ? ` ${className}` : ''}`} aria-label={label} />
}

export function LoadingView({ label }: { label: string }) {
  return (
    <div className="view">
      <p className="flex items-center gap-3 text-text-3">
        <Spinner label={label} />
        {label}.
      </p>
    </div>
  )
}

export function RouteErrorView({ error }: ErrorComponentProps) {
  return (
    <div className="view">
      <ViewHeader title="This page did not load" filters={false}>
        <p role="alert">{error instanceof Error ? error.message : String(error)}</p>
        <p>Reload the page. If the error stays, check that the app server runs.</p>
      </ViewHeader>
    </div>
  )
}

/** The 404 page for any path without a route (the old "This page does not exist", `explorer/public/app.js:186`). The filters stay in the Home link. */
export function NotFoundView() {
  return (
    <div className="view">
      <ViewHeader title="Page not found" filters={false}>
        <p>
          This page does not exist. <Link to="/">Go to Home</Link>, or open a page from the menu.
        </p>
      </ViewHeader>
    </div>
  )
}

/** "Ignores: …" for a card whose saved query does not apply some active filters (`useSavedQuery().ignored`). Renders nothing when the list is empty. */
export function IgnoresNote({ filters }: { filters: readonly string[] }) {
  if (filters.length === 0) return null
  return (
    <p className="ignores">
      <FilterXIcon aria-hidden />
      Ignores: {filters.join(', ')}
    </p>
  )
}

/** A placeholder view for a lane that has not shipped yet. It names the milestone that fills it. */
export function StubView({
  title,
  milestone,
  filters = true,
  children,
}: {
  title: string
  milestone: string
  filters?: boolean
  children?: ReactNode
}) {
  return (
    <div className="view">
      <ViewHeader title={title} filters={filters}>
        <p>This view arrives in {milestone}. The shell, the filters and the data client are ready for it.</p>
      </ViewHeader>
      {children}
    </div>
  )
}
