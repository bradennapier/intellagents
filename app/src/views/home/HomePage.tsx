import './home.css'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowRightIcon } from 'lucide-react'
import { type MouseEvent, useMemo, useState } from 'react'
import { QueryPeriod, useGlobalFilters } from '../../data/client'
import { formatNumber, projectName, toNumber } from '../../data/format'
import { Dimension, Metric } from '../../data/metrics'
import { useCardTransition } from '../../gallery/components/useCardTransition'
import { AgentFocusKind } from '../../shell/agent-context'
import { Card } from '../../shell/Card'
import type { ChartPick } from '../../shell/chart/QueryChart'
import { QueryChart } from '../../shell/chart/QueryChart'
import { ChartForm } from '../../shell/chart/chart-model'
import { useExplain } from '../../shell/explain/explain'
import {
  applyFilterPatch,
  DEFAULT_RANGE,
  FilterOrigin,
  FilterRange,
  filterSummary,
  previousRangeText,
} from '../../shell/filters'
import { armSharedElement, SharedElement } from '../../shell/motion'
import { ResultTable } from '../../shell/table/ResultTable'
import { TermName, Tip } from '../../shell/tip/Tip'
import { IgnoresNote, ViewHeader } from '../../shell/View'
import { chartCardId } from '../compare/search'
import { SessionResultList } from '../sessions/SessionResult'
import { AskAboutButton } from './AskAboutButton'
import { Block, QueryBody, TableBlocks, TableTwin, TWIN_LINE } from './HomeParts'
import {
  type CostTotals,
  hiddenSessions,
  homeTotals,
  type TotalCell,
  totalCells,
  topRows,
  totalsSummary,
} from './home-model'
import { HomeSlot, QueryQueue, QueryQueueProvider, useQueuedQuery } from './query-queue'
import {
  AgentsCard,
  CacheCard,
  MetricControls,
  ModelsCard,
  ProjectsCard,
  UsagePerDayCard,
  WhenYouWorkCard,
} from './UsageCards'
import { effectiveChoice, type HomeChoice, type HomeMetric, type HomeSplit } from './usage-model'

const homeRoute = getRouteApi('/')

/** The saved queries behind Home (`queries/*.sql`) that this file reads. The usage cards read `home_usage` and `home_cost` (`UsageQuery`). */
const HomeQuery = {
  Totals: 'overview_totals',
  /** The cost total of the strip, and whether the page offers cost. */
  Cost: 'compare_cost',
  Origins: 'session_origins',
  Tools: 'tools',
  Sessions: 'sessions_list',
} as const

/**
 * Shared-element ids of the Home chart cards that link to another view (spec "Motion rule": a chart card morphs into its Compare or Trends view).
 * Home arms the id on the clicked card only, just before the navigation ({@link morphTo}). The destination names its card with the same id.
 */
const ChartCardId = {
  /** "Compare tools": the Compare card for tool calls by tool ({@link chartCardId}, U7a). */
  CompareTools: chartCardId(Metric.ToolCalls, Dimension.Tool),
} as const
type ChartCardId = (typeof ChartCardId)[keyof typeof ChartCardId]

const TOTALS_PARAMS = { group: Dimension.Harness } as const
const COST_PARAMS = { group: Dimension.Harness, split: 'none', metric: Metric.CostUsd, top: 0 } as const
const TOOLS_PARAMS = { group: Dimension.Tool } as const

const TOOLS_HINT = { kind: ChartForm.HBar, x: ['key'], y: ['calls', 'errors', 'error_rate', 'median_ms'] } as const

const RECENT_ROWS = 5

/** The value of a picked bar: the raw cell, not the axis label, which is cut at 60 characters and shows `(none)` for an empty key. */
const pickedValue = (pick: ChartPick, column: string): string => {
  const raw = pick.rows[0]?.[column]
  return raw === null || raw === undefined ? '' : String(raw)
}

const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** Arms the chart-card morph on the card around the link, for a plain click only: a new tab does not navigate this page. */
const morphTo = (target: ChartCardId) => (event: MouseEvent<HTMLAnchorElement>) => {
  if (plainClick(event)) armSharedElement(SharedElement.ChartCard, target, event.currentTarget.closest('article'))
}

/** "The Origin filter hides N automated sessions in this time range. Show all sessions" (the old origin note, `explorer/public/pages.js:76-85`). */
function OriginNote() {
  const origin = useGlobalFilters().origin ?? FilterOrigin.Interactive
  const result = useQueuedQuery(HomeSlot.Origins, HomeQuery.Origins, { enabled: origin !== FilterOrigin.All })
  const hidden = useMemo(() => (result.data ? hiddenSessions(result.data.rows, origin) : null), [result.data, origin])
  if (!hidden) return null
  return (
    <p className="home-origin-note">
      <span>
        The Origin filter hides {formatNumber(hidden.count)} {hidden.hidden} sessions
        {hidden.kinds ? ` (${hidden.kinds})` : ''} in this time range.
      </span>{' '}
      <Tip term="origin" />{' '}
      <Link to="/" search={(previous) => applyFilterPatch(previous, { origin: FilterOrigin.All }) as never}>
        Show all origins
      </Link>
    </p>
  )
}

/** The strip of totals: one bordered row, one cell per number. While it loads, the cells keep their labels and their height. */
function TotalsStrip({ cells, loading = false }: { cells: readonly TotalCell[]; loading?: boolean }) {
  return (
    <dl className="home-strip">
      {cells.map((cell) => (
        <div key={cell.label} className="home-strip-cell">
          <dt>{cell.term ? <TermName term={cell.term}>{cell.label}</TermName> : cell.label}</dt>
          <dd className="home-strip-value" {...(loading ? {} : { title: cell.exact })}>
            {loading ? ' ' : cell.display}
          </dd>
          <dd className="home-strip-change">{loading ? ' ' : (cell.change ?? ' ')}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The labels of the strip with no values: the first-load placeholder. */
const EMPTY_CELLS = totalCells(homeTotals([]), null, null)

const costOf = (rows: readonly Readonly<Record<string, unknown>>[] | undefined): number | null =>
  rows ? rows.reduce((sum, row) => sum + (toNumber(row.cost_usd) ?? 0), 0) : null

/**
 * The cost of the range from `compare_cost` (by agent, no split), and of the previous period. The strip shows it, and the "Show" control offers cost only when it is above 0.
 * - Both runs are cheap (Claude Code telemetry only).
 * - A cost URL draws fresh tokens until this total loads. The choice stays in the URL.
 */
function useCostTotals(): CostTotals | null {
  const range = useGlobalFilters().range ?? DEFAULT_RANGE
  const now = useQueuedQuery(HomeSlot.CostTotals, HomeQuery.Cost, { params: COST_PARAMS })
  const before = useQueuedQuery(HomeSlot.CostBefore, HomeQuery.Cost, {
    params: COST_PARAMS,
    period: QueryPeriod.Previous,
    enabled: range !== FilterRange.All,
  })
  const value = costOf(now.data?.rows)
  const previous = before.data && !before.isPlaceholderData ? costOf(before.data.rows) : null
  return useMemo(() => (value === null ? null : { now: value, before: previous }), [value, previous])
}

/**
 * Sessions, fresh tokens, output, cache reads, requests, tool calls, tool errors and cost, each with its change against the previous period of the same length (audit S10).
 * - The previous period is the same `overview_totals` query with `QueryPeriod.Previous`, the way Trends compares periods.
 * - "All time" has no previous period: the change line stays empty, and the previous query stays off, so it does not hold a place in the Home queue.
 */
function TotalsTiles({ cost }: { cost: CostTotals | null }) {
  const range = useGlobalFilters().range ?? DEFAULT_RANGE
  const state = useQueuedQuery(HomeSlot.Totals, HomeQuery.Totals, { params: TOTALS_PARAMS })
  const before = useQueuedQuery(HomeSlot.TotalsBefore, HomeQuery.Totals, {
    params: TOTALS_PARAMS,
    period: QueryPeriod.Previous,
    enabled: range !== FilterRange.All,
  })
  const period = previousRangeText(range)
  const totals = useMemo(() => (state.data ? homeTotals(state.data.rows) : null), [state.data])
  const previous = useMemo(
    () => (before.data && !before.isPlaceholderData ? homeTotals(before.data.rows) : null),
    [before.data, before.isPlaceholderData],
  )
  const cells = useMemo(
    () => (totals ? totalCells(totals, previous, period, cost) : null),
    [totals, previous, period, cost],
  )
  return (
    <section className="home-totals" aria-labelledby="home-totals-title" aria-busy={state.isFetching}>
      <header className="home-section-head">
        <h2 id="home-totals-title">Totals</h2>
        {period ? <span className="home-section-note">Change vs {period}</span> : null}
        <IgnoresNote filters={state.ignored} />
        <AskAboutButton
          kind={AgentFocusKind.Card}
          title="Totals"
          query={state.query}
          params={TOTALS_PARAMS}
          summary={totals ? totalsSummary(totals, cost?.now ?? null) : undefined}
        />
      </header>
      <QueryBody state={state} what="totals" placeholder={<TotalsStrip cells={EMPTY_CELLS} loading />}>
        {() => (cells ? <TotalsStrip cells={cells} /> : null)}
      </QueryBody>
    </section>
  )
}

/** Top tools as ranked bars. "Chart shows" is the metric picker: calls, errors, error rate or median run time. */
function TopToolsCard() {
  const state = useQueuedQuery(HomeSlot.Tools, HomeQuery.Tools, { params: TOOLS_PARAMS })
  const explain = useExplain()
  const when = filterSummary(useGlobalFilters())
  const onPick = useMemo(
    () => (pick: ChartPick) => explain({ dim: Dimension.Tool, value: pickedValue(pick, 'key'), when }),
    [explain, when],
  )
  const rows = state.data?.rows
  return (
    <Card
      className="home-card"
      title="Top tools"
      actions={
        <>
          <Link
            to="/compare"
            search={{ metric: Metric.ToolCalls, dim: Dimension.Tool }}
            className="home-link"
            onClick={morphTo(ChartCardId.CompareTools)}
          >
            Compare tools
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton
            kind={AgentFocusKind.Chart}
            title="Top tools"
            query={state.query}
            params={TOOLS_PARAMS}
            summary={
              rows
                ? `${formatNumber(rows.length)} tools. Most calls: ${topRows(rows, 'calls')}. Most errors: ${topRows(rows, 'errors', 5)}.`
                : undefined
            }
          />
        </>
      }
    >
      <IgnoresNote filters={state.ignored} />
      <QueryBody
        state={state}
        what="tools"
        placeholder={
          <>
            <Block height={629} />
            <Block height={TWIN_LINE} />
          </>
        }
      >
        {(data) => (
          <>
            <QueryChart result={data} hint={TOOLS_HINT} group={Dimension.Tool} onPick={onPick} />
            {data.rows.length ? (
              <TableTwin>
                <ResultTable
                  result={data}
                  caption="Tools"
                  group={Dimension.Tool}
                  onRow={(row) => explain({ dim: Dimension.Tool, value: String(row.key ?? ''), when })}
                />
              </TableTwin>
            ) : null}
          </>
        )}
      </QueryBody>
    </Card>
  )
}

/** The 5 sessions with the newest activity (`sessions_list`, first page, default sort), as the result rows of the Sessions page with no stat columns. */
function RecentSessionsCard() {
  const state = useQueuedQuery(HomeSlot.Sessions, HomeQuery.Sessions)
  const recent = useMemo(
    () => (state.data ? { ...state.data, rows: state.data.rows.slice(0, RECENT_ROWS) } : null),
    [state.data],
  )
  return (
    <Card
      className="home-card"
      title="Recent sessions"
      actions={
        <>
          <Link to="/sessions" className="home-link">
            Open Sessions
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton
            kind={AgentFocusKind.Card}
            title="Recent sessions"
            query={state.query}
            summary={
              recent
                ? recent.rows
                    .map(
                      (row) =>
                        `${String(row.title ?? '') || '(no prompt)'} (${projectName(row.project)}, ${String(row.session_id ?? '')})`,
                    )
                    .join('; ')
                : undefined
            }
          />
        </>
      }
    >
      <IgnoresNote filters={state.ignored} />
      <QueryBody state={state} what="recent sessions" placeholder={<TableBlocks rows={RECENT_ROWS} />}>
        {() =>
          recent?.rows.length ? (
            <SessionResultList rows={recent.rows} label="Recent sessions" />
          ) : (
            <p className="chart-empty">No sessions for these filters.</p>
          )
        }
      </QueryBody>
    </Card>
  )
}

/** The usage overview: the page controls, "Usage per day", the three share cards, "When you work" and "Cache and context". */
function UsageSection({ choice, costAvailable }: { choice: HomeChoice; costAvailable: boolean }) {
  const navigate = useNavigate({ from: '/' })
  const [chartRef, transition] = useCardTransition<HTMLDivElement>()
  const onChange = (next: { metric?: HomeMetric; split?: HomeSplit }) =>
    transition(() =>
      navigate({
        search: (previous) => ({ ...previous, ...next }),
        replace: true,
        resetScroll: false,
        viewTransition: false,
      }),
    )

  return (
    <section className="home-usage" aria-labelledby="home-usage-title">
      <header className="home-usage-header">
        <h2 id="home-usage-title">Usage</h2>
        <MetricControls choice={choice} costAvailable={costAvailable} onChange={onChange} />
      </header>
      <div className="home-feature-grid">
        <div className="home-usage-frame" ref={chartRef}>
          <UsagePerDayCard choice={choice} />
        </div>
        <CacheCard />
      </div>
      <div className="home-shares">
        <ModelsCard choice={choice} />
        <AgentsCard choice={choice} />
        <ProjectsCard choice={choice} />
      </div>
      <WhenYouWorkCard choice={choice} />
    </section>
  )
}

/**
 * Home: a usage overview that answers how much, when, with what and on what (U20 HOME.md).
 * - Order: totals, the metric controls, "Usage per day", "Cache and context", the model, agent and project shares, "When you work", then "Top tools" and "Recent sessions".
 * - The metric and split are in the URL (`?metric=`, `?split=`, `search.ts`). The page filters apply to every card.
 * - The four token parts are never summed into one total. Fresh tokens leave cache reads out.
 * - Every query goes through one {@link QueryQueue}: at most `HOME_QUERY_LIMIT` run at one time, the top of the page first.
 *
 * <agent>
 * - Each slot of `HomeSlot` must keep one mounted `useQueuedQuery` user, also when its query is off, or the slots after it never run.
 * - `home_usage` gives the daily stacks, the shares, the heatmap and the cache lines in one scan. Read a slice with `sliceRows`, not a new query.
 * </agent>
 */
export function HomePage() {
  const [queue] = useState(() => new QueryQueue())
  const search = homeRoute.useSearch()
  return (
    <QueryQueueProvider value={queue}>
      <HomeContent metric={search.metric} split={search.split} />
    </QueryQueueProvider>
  )
}

function HomeContent({ metric, split }: { metric: HomeMetric | undefined; split: HomeSplit | undefined }) {
  const cost = useCostTotals()
  const costAvailable = (cost?.now ?? 0) > 0
  const choice = useMemo(() => effectiveChoice(metric, split, costAvailable), [metric, split, costAvailable])
  return (
    <div className="view analytics home">
      <ViewHeader
        title="Home"
        filters={false}
        filterControls
        intro="Session activity, token use, and tool performance."
      />
      <OriginNote />
      <TotalsTiles cost={cost} />
      <UsageSection choice={choice} costAvailable={costAvailable} />
      <TopToolsCard />
      <RecentSessionsCard />
    </div>
  )
}
