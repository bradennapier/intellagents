import { getRouteApi, Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ViewHeader } from '../shell/View'
import { type QueryQueue, QueryQueueProvider, useFilterQueue } from '../views/home/query-queue'
import { ContextGrowthCard } from './charts/ContextGrowthCard'
import { FlowCard } from './charts/FlowCard'
import { HeatmapCard } from './charts/HeatmapCard'
import { IdleGapCard } from './charts/IdleGapCard'
import { ModelMixCard } from './charts/ModelMixCard'
import { SessionCostCard } from './charts/SessionCostCard'
import { SessionSpreadCard } from './charts/SessionSpreadCard'
import { ShellFailuresCard } from './charts/ShellFailuresCard'
import { SubagentCard } from './charts/SubagentCard'
import { ToolMixCard } from './charts/ToolMixCard'
import { CardSpan } from './components/ChartCard'
import { LiveChart } from './components/LiveChart'
import { CHART_QUERIES, CHART_QUERY_LIMIT, ChartQuery, chartRows, SHAPES, useChartRows } from './data'
import { formatCompact, formatCount, formatPercent, sum } from './format'
import { type GallerySearchPatch, Origin } from './search'
import { shellFailuresOf } from './shellFailuresData'

const galleryRoute = getRouteApi('/charts')
const SECTIONS = [
  { id: 'charts-usage', label: 'Usage and cache' },
  { id: 'charts-sessions', label: 'Sessions and agents' },
  { id: 'charts-tools', label: 'Tools' },
] as const

/**
 * Writes chart search params and keeps the scroll position.
 * - Returns the navigation promise, so a card can wait for it inside its own view transition.
 * - `viewTransition: false`: a toggle animates its card only, not the document.
 */
function useSearchSetter() {
  const navigate = useNavigate({ from: '/charts' })
  return useCallback(
    (patch: GallerySearchPatch) =>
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

/**
 * Every chart query of the page, behind one gate ({@link CHART_QUERY_LIMIT} at one time, in {@link CHART_QUERIES} order).
 * - Each slot keeps its user here, outside the error boundary of each chart, so a failed chart never blocks the slots after it.
 */
function useChartData() {
  return {
    idleGap: useChartRows(ChartQuery.IdleGap, SHAPES.idleGap),
    modelMix: useChartRows(ChartQuery.ModelMix, SHAPES.modelMix),
    heatmap: useChartRows(ChartQuery.Heatmap, SHAPES.heatmap),
    toolMix: useChartRows(ChartQuery.ToolMix, SHAPES.toolMix),
    flow: useChartRows(ChartQuery.Flow, SHAPES.flow),
    trees: useChartRows(ChartQuery.Trees, SHAPES.trees),
    contextGrowth: useChartRows(ChartQuery.ContextGrowth, SHAPES.contextGrowth),
    subagentTree: useChartRows(ChartQuery.SubagentTree, SHAPES.subagentTree),
    shellFailures: useChartRows(ChartQuery.ShellFailures, {}),
  }
}
type PageData = ReturnType<typeof useChartData>

const LOADING = '…'
/** A tile whose query failed. The chart card of that query shows the error. */
const FAILED = '—'

/** Headline numbers above the charts, from in-range rows. A tile shows "…" until its query loads. */
function useSummary(data: PageData): Stat[] {
  const modelMix = data.modelMix.state.data
  const idleGap = data.idleGap.state.data
  const trees = data.trees.state.data
  const toolMix = data.toolMix.state.data
  const failed = {
    modelMix: Boolean(data.modelMix.state.error),
    idleGap: Boolean(data.idleGap.state.error),
    trees: Boolean(data.trees.state.error),
    toolMix: Boolean(data.toolMix.state.error),
  }
  const waiting = (key: keyof typeof failed) => (failed[key] ? FAILED : LOADING)
  return useMemo(() => {
    const value = (rows: readonly Readonly<Record<string, unknown>>[] | undefined, key: string) =>
      sum(
        (rows ?? []).map((row) => {
          const cell = row[key]
          return typeof cell === 'number' ? cell : 0
        }),
      )
    const requests = value(modelMix?.rows, 'requests')
    const input = value(idleGap?.rows, 'input_total')
    const cached = value(idleGap?.rows, 'cache_read')
    const calls = value(toolMix?.rows, 'calls')
    const errors = value(toolMix?.rows, 'errors')
    const treeCount = trees ? `${formatCount(trees.rows.length)}${trees.truncated ? '+' : ''}` : waiting('trees')
    const withSubagents = trees
      ? trees.rows.filter((row) => {
          const subagents = row.subagents
          return typeof subagents === 'number' && subagents > 0
        }).length
      : 0
    return [
      {
        label: 'Requests',
        value: modelMix ? formatCompact(requests) : waiting('modelMix'),
        detail: 'model requests in the range',
      },
      {
        label: 'Session trees',
        value: treeCount,
        detail: trees
          ? `${formatPercent(withSubagents / Math.max(1, trees.rows.length))} with subagents`
          : 'active in the range',
      },
      {
        label: 'Input read from cache',
        tone: 'cache',
        value: idleGap ? formatPercent(cached / Math.max(1, input)) : waiting('idleGap'),
        detail: idleGap ? `${formatCompact(cached)} of ${formatCompact(input)} input tokens` : 'after an idle time',
      },
      {
        label: 'Tool calls that failed',
        ...(errors > 0 ? { tone: 'error' as const } : {}),
        value: toolMix ? formatPercent(errors / Math.max(1, calls)) : waiting('toolMix'),
        detail: toolMix ? `${formatCount(errors)} of ${formatCompact(calls)} tool calls` : 'Claude Code marks errors',
      },
    ]
  }, [modelMix, idleGap, trees, toolMix, failed.modelMix, failed.idleGap, failed.trees, failed.toolMix])
}

/**
 * The Charts page: 9 charts of live saved queries (`queries/chart_*.sql`, `shell_failures.sql`) with the global filters.
 * - The filter bar and its Origin control are the page controls. The chart toggles are typed search params (`search.ts`).
 * - Every query runs behind the {@link QueryQueue} of the current filters (`useFilterQueue`). Each chart has its own loading, error and empty state ({@link LiveChart}).
 */
export function GalleryPage() {
  const queue = useFilterQueue(CHART_QUERIES, CHART_QUERY_LIMIT)
  return (
    <QueryQueueProvider value={queue}>
      <GalleryContent />
    </QueryQueueProvider>
  )
}

function GalleryContent() {
  const search = galleryRoute.useSearch()
  /** The global origin filter: absent means interactive. The gallery's `Origin` uses the same strings. */
  const origin: Origin = search.origin ?? Origin.interactive
  const setSearch = useSearchSetter()
  const data = useChartData()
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

  return (
    <div className="page analytics">
      <ViewHeader title="Charts" intro="Usage, sessions and tools in the filter range, in your time zone." />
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
          <LiveChart title="Cache reads by idle time" span={CardSpan.full} data={[data.idleGap]}>
            {() => <IdleGapCard rows={chartRows(data.idleGap) ?? []} />}
          </LiveChart>
          <LiveChart title="Model share per week" span={CardSpan.half} data={[data.modelMix]}>
            {() => (
              <ModelMixCard
                rows={chartRows(data.modelMix) ?? []}
                metric={search.models}
                onMetric={(models) => setSearch({ models })}
              />
            )}
          </LiveChart>
          <LiveChart title="Activity by weekday and hour" span={CardSpan.half} data={[data.heatmap]}>
            {() => (
              <HeatmapCard
                rows={chartRows(data.heatmap) ?? []}
                metric={search.heat}
                onMetric={(heat) => setSearch({ heat })}
              />
            )}
          </LiveChart>
        </div>
      </section>
      <section id="charts-sessions" className="gallery-section" aria-labelledby="charts-sessions-title" tabIndex={-1}>
        <div className="sticky-bar gallery-section-head" data-level="2">
          <h2 id="charts-sessions-title" className="sticky-bar-surface">
            Sessions and agents
          </h2>
        </div>
        <div className="gallery">
          <LiveChart title="Requests and average context per session tree" span={CardSpan.half} data={[data.trees]}>
            {() => <SessionCostCard trees={chartRows(data.trees) ?? []} origin={origin} />}
          </LiveChart>
          <LiveChart title="Cache reads per session tree, by project" span={CardSpan.half} data={[data.trees]}>
            {() => <SessionSpreadCard trees={chartRows(data.trees) ?? []} origin={origin} />}
          </LiveChart>
          <LiveChart
            title="Context growth in the 10 largest sessions"
            span={CardSpan.full}
            data={[data.contextGrowth, data.trees]}
          >
            {() => <ContextGrowthCard rows={chartRows(data.contextGrowth) ?? []} trees={chartRows(data.trees) ?? []} />}
          </LiveChart>
          <LiveChart
            title="Subagent share of the largest session trees"
            span={CardSpan.full}
            data={[data.subagentTree]}
          >
            {() => (
              <SubagentCard
                rows={chartRows(data.subagentTree) ?? []}
                treeId={search.tree}
                onTree={(tree) => setSearch({ tree })}
              />
            )}
          </LiveChart>
        </div>
      </section>
      <section id="charts-tools" className="gallery-section" aria-labelledby="charts-tools-title" tabIndex={-1}>
        <div className="sticky-bar gallery-section-head" data-level="2">
          <h2 id="charts-tools-title" className="sticky-bar-surface">
            Tools
          </h2>
        </div>
        <div className="gallery">
          <LiveChart title="Tool calls per tool group per week" span={CardSpan.full} data={[data.toolMix]}>
            {() => (
              <ToolMixCard
                rows={chartRows(data.toolMix) ?? []}
                view={search.tools}
                onView={(tools) => setSearch({ tools })}
              />
            )}
          </LiveChart>
          <LiveChart title="Tool calls by project, model and tool group" span={CardSpan.full} data={[data.flow]}>
            {() => <FlowCard rows={chartRows(data.flow) ?? []} />}
          </LiveChart>
          <LiveChart title="Shell command failures by cause" span={CardSpan.full} data={[data.shellFailures]}>
            {() => (
              <ShellFailuresCard
                data={shellFailuresOf(data.shellFailures.state.data?.rows ?? [])}
                search={search}
                onSearch={setSearch}
              />
            )}
          </LiveChart>
        </div>
      </section>
    </div>
  )
}
