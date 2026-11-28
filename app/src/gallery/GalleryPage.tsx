import { getRouteApi, Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ContextGrowthCard } from './charts/ContextGrowthCard'
import { FlowCard } from './charts/FlowCard'
import { HeatmapCard } from './charts/HeatmapCard'
import { IdleGapCard } from './charts/IdleGapCard'
import { ModelMixCard } from './charts/ModelMixCard'
import { SessionCostCard } from './charts/SessionCostCard'
import { SessionSpreadCard } from './charts/SessionSpreadCard'
import { SubagentCard } from './charts/SubagentCard'
import { ShellFailuresCard } from './charts/ShellFailuresCard'
import { ToolMixCard } from './charts/ToolMixCard'
import type { GalleryData } from './data'
import { formatCompact, formatCount, formatPercent, sum } from './format'
import { FilterOrigin } from '../shell/filters'
import { PAGE_TITLE_ATTR, usePageTitle } from '../shell/focus'
import { Origin, type GallerySearchPatch } from './search'
import { ORIGIN_OPTIONS } from './charts/sessions'
import { Segmented } from './components/Segmented'

const galleryRoute = getRouteApi('/charts')
const SECTIONS = [
  { id: 'charts-usage', label: 'Usage and cache' },
  { id: 'charts-sessions', label: 'Sessions and agents' },
  { id: 'charts-tools', label: 'Tools' },
] as const

/**
 * Writes search params and keeps the scroll position.
 * - Returns the navigation promise, so a card can wait for it inside its own view transition.
 * - `viewTransition: false`: a toggle animates its card only, not the document.
 */
function useSearchSetter() {
  const navigate = useNavigate({ from: '/charts' })
  return useCallback(
    (patch: GallerySearchPatch & { origin?: FilterOrigin | undefined }) =>
      navigate({
        search: (previous) => ({ ...previous, ...patch }),
        hash: true,
        replace: true,
        resetScroll: false,
        viewTransition: false,
      }),
    [navigate],
  )
}

interface Stat {
  label: string
  value: string
  detail: string
  tone?: 'cache' | 'error'
}

/** Headline numbers above the charts. Each one names its own scope, because the exports differ in origin and window. */
function useSummary(data: GalleryData): Stat[] {
  return useMemo(() => {
    const interactive = data.trees.filter((tree) => tree.origin === Origin.interactive)
    const input = sum(data.idleGap.map((row) => row.input_total))
    const cached = sum(data.idleGap.map((row) => row.cache_read))
    const calls = sum(data.toolMix.map((row) => row.calls))
    const errors = sum(data.toolMix.map((row) => row.errors))
    return [
      {
        label: 'Requests',
        value: formatCompact(sum(data.trees.map((tree) => tree.requests))),
        detail: `in ${formatCount(data.trees.length)} session trees`,
      },
      {
        label: 'Interactive session trees',
        value: formatCount(interactive.length),
        detail: `${formatPercent(interactive.length / Math.max(1, data.trees.length))} of all trees`,
      },
      {
        label: 'Input read from cache',
        tone: 'cache',
        value: formatPercent(cached / Math.max(1, input)),
        detail: `${formatCompact(cached)} of ${formatCompact(input)} input tokens`,
      },
      {
        label: 'Tool calls that failed',
        ...(errors > 0 ? { tone: 'error' as const } : {}),
        value: formatPercent(errors / Math.max(1, calls)),
        detail: `${formatCount(errors)} of ${formatCompact(calls)} interactive calls`,
      },
    ]
  }, [data])
}

export function GalleryPage() {
  usePageTitle('Charts')
  const data = galleryRoute.useLoaderData()
  const search = galleryRoute.useSearch()
  /** The global origin filter: absent means interactive. The gallery's `Origin` uses the same strings. */
  const origin: Origin = search.origin ?? Origin.interactive
  const setSearch = useSearchSetter()
  /** Writes the global filter; the default (interactive) leaves the URL. */
  const setOrigin = (next: Origin) => setSearch({ origin: next === Origin.interactive ? undefined : next })
  const summary = useSummary(data)
  const hash = useRouterState({ select: (state) => state.location.hash })
  const indexRef = useRef<HTMLElement>(null)
  const [visibleSection, setVisibleSection] = useState<string | null>(null)
  /**
   * Scrollspy (modern-web-guidance "scrollspy"): CSS marks the link of the section on screen with `:target-current` (`scroll-target-group` on the index).
   * Screen readers get the same state through `aria-current`, synced when a scroll ends.
   */
  useEffect(() => {
    const sync = () =>
      setVisibleSection(
        indexRef.current?.querySelector('a:target-current')?.getAttribute('href')?.split('#')[1] ?? null,
      )
    sync()
    document.addEventListener('scrollend', sync)
    return () => document.removeEventListener('scrollend', sync)
  }, [])
  const selectedSection = visibleSection ?? SECTIONS.find(({ id }) => id === hash)?.id ?? SECTIONS[0].id

  if (data.missing.length > 0 || !data.shellFailures)
    return (
      <div className="page analytics">
        <header className="page-header gallery-header">
          <div>
            <h1 tabIndex={-1} {...{ [PAGE_TITLE_ATTR]: '' }}>
              Charts
            </h1>
            <p className="view-intro">The charts show exported query results from the last 90 days.</p>
          </div>
        </header>
        <section className="gallery-section" aria-labelledby="charts-empty-title">
          <h2 id="charts-empty-title">No chart data yet</h2>
          <p className="chart-empty">
            Export the query results to <code>app/src/gallery/data/</code>, then build the app again. Missing files:{' '}
            {data.missing.join(', ')}.
          </p>
        </section>
      </div>
    )
  const shellFailures = data.shellFailures

  return (
    <div className="page analytics">
      <header className="page-header gallery-header">
        <div>
          <h1 tabIndex={-1} {...{ [PAGE_TITLE_ATTR]: '' }}>
            Charts
          </h1>
          <p className="view-intro">
            90 days of exported data, in the time zone of the export. Origin applies to session cost and spread.
          </p>
        </div>
        <Segmented legend="Session origin" options={ORIGIN_OPTIONS} value={origin} onChange={setOrigin} />
      </header>
      <div className="sticky-bar gallery-index-bar" data-level="1">
        <nav ref={indexRef} className="gallery-index sticky-bar-surface" aria-label="Chart sections">
          {SECTIONS.map(({ id, label }) => (
            <Link
              key={id}
              from="/charts"
              to="/charts"
              search={(previous) => previous}
              hash={id}
              activeOptions={{ includeHash: true }}
              resetScroll={false}
              viewTransition={false}
              aria-current={selectedSection === id ? 'location' : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
      <dl className="summary" aria-label="Summary">
        {summary.map((stat) => (
          <div key={stat.label}>
            <dt className="stat-label">{stat.label}</dt>
            <dd className="stat-value" data-tone={stat.tone}>
              {stat.value}
            </dd>
            <dd className="stat-detail">{stat.detail}</dd>
          </div>
        ))}
      </dl>

      <section id="charts-usage" className="gallery-section" aria-labelledby="charts-usage-title" tabIndex={-1}>
        <div className="sticky-bar gallery-section-head" data-level="2">
          <h2 id="charts-usage-title" className="sticky-bar-surface">
            Usage and cache
          </h2>
        </div>
        <div className="gallery">
          <IdleGapCard rows={data.idleGap} />
          <ModelMixCard rows={data.modelMix} metric={search.models} onMetric={(models) => setSearch({ models })} />
          <HeatmapCard rows={data.heatmap} metric={search.heat} onMetric={(heat) => setSearch({ heat })} />
        </div>
      </section>
      <section id="charts-sessions" className="gallery-section" aria-labelledby="charts-sessions-title" tabIndex={-1}>
        <div className="sticky-bar gallery-section-head" data-level="2">
          <h2 id="charts-sessions-title" className="sticky-bar-surface">
            Sessions and agents
          </h2>
        </div>
        <div className="gallery">
          <SessionCostCard trees={data.trees} origin={origin} />
          <SessionSpreadCard trees={data.trees} origin={origin} />
          <ContextGrowthCard rows={data.contextGrowth} trees={data.trees} />
          <SubagentCard rows={data.subagentTree} treeId={search.tree} onTree={(tree) => setSearch({ tree })} />
        </div>
      </section>
      <section id="charts-tools" className="gallery-section" aria-labelledby="charts-tools-title" tabIndex={-1}>
        <div className="sticky-bar gallery-section-head" data-level="2">
          <h2 id="charts-tools-title" className="sticky-bar-surface">
            Tools
          </h2>
        </div>
        <div className="gallery">
          <ToolMixCard rows={data.toolMix} view={search.tools} onView={(tools) => setSearch({ tools })} />
          <FlowCard rows={data.flow} />
          <ShellFailuresCard data={shellFailures} search={search} onSearch={setSearch} />
        </div>
      </section>
    </div>
  )
}
