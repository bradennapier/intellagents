import './home.css'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowRightIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { QueryPeriod, type QueryResult, useGlobalFilters } from '../../data/client'
import { formatCompact, formatNumber, toNumber } from '../../data/format'
import { Dimension, Metric } from '../../data/metrics'
import { Segmented } from '../../gallery/components/Segmented'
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
import { ResultTable } from '../../shell/table/ResultTable'
import { TermName, Tip } from '../../shell/tip/Tip'
import { IgnoresNote, ViewHeader } from '../../shell/View'
import { chartCardId } from '../compare/search'
import { type SessionRow, SessionResultList } from '../sessions/SessionResult'
import { AskAboutButton } from './AskAboutButton'
import { Block, morphTo, QueryBody, TableBlocks, TableTwin, TWIN_LINE } from './HomeParts'
import {
  type CostTotals,
  hiddenSessions,
  HomeErrors,
  HomeSessions,
  homeTotals,
  sessionsParams,
  sessionsSummary,
  sessionsTitle,
  shellErrorRows,
  type TotalCell,
  totalCells,
  topRows,
  totalsSummary,
} from './home-model'
import {
  HOME_QUERY_LIMIT,
  HOME_SLOTS,
  HomeSlot,
  type QueryQueue,
  QueryQueueProvider,
  useFilterQueue,
  useQueuedQuery,
} from './query-queue'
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
  /** The "Shell commands" view of the "Tool errors" card. Charts reads the same query, so the two pages share one result for the same filters. */
  ShellFailures: 'shell_failures',
} as const

/**
 * Fixed shared-element ids of the Home chart cards that link to another view (spec "Motion rule": a chart card morphs into its Compare or Trends view).
 * - Home arms the id on the clicked card only, just before the navigation ({@link morphTo}). The destination names its card with the same id.
 * - The usage cards (`UsageCards.tsx`) build their ids from the page choice, so they are not here.
 */
const ChartCardId = {
  /** "Compare tools": the Compare card for tool calls by tool ({@link chartCardId}, U7a). */
  CompareTools: chartCardId(Metric.ToolCalls, Dimension.Tool),
} as const

const TOTALS_PARAMS = { group: Dimension.Harness } as const
const COST_PARAMS = { group: Dimension.Harness, split: 'none', metric: Metric.CostUsd, top: 0 } as const
const TOOLS_PARAMS = { group: Dimension.Tool } as const

const TOOLS_HINT = { kind: ChartForm.HBar, x: ['key'], y: ['calls', 'errors', 'error_rate', 'median_ms'] } as const

/** "By tool": errors first, so the bars rank tools by errors. */
const TOOL_ERRORS_HINT = { kind: ChartForm.HBar, x: ['key'], y: ['errors', 'error_rate', 'calls'] } as const
/** "Shell commands": failures first, with the failure rate and all runs of the command. */
const SHELL_ERRORS_HINT = { kind: ChartForm.HBar, x: ['key'], y: ['failed', 'fail_rate', 'commands'] } as const
/** The columns of the rows that {@link shellErrorRows} builds. The names match `shell_programs`, so the labels are the same. */
const SHELL_ERROR_COLUMNS: QueryResult['columns'] = [
  { name: 'key', type: 'String' },
  { name: 'failed', type: 'UInt64' },
  { name: 'commands', type: 'UInt64' },
  { name: 'fail_rate', type: 'Float64' },
]

const ERRORS_OPTIONS = [
  { value: HomeErrors.Tool, label: 'By tool' },
  { value: HomeErrors.Command, label: 'Shell commands' },
] as const

const SESSION_ROWS = 5

const SESSIONS_OPTIONS = [
  { value: HomeSessions.Newest, label: 'Newest' },
  { value: HomeSessions.Largest, label: 'Largest' },
] as const

/**
 * The tag-line lead of a row in {@link HomeSessions.Largest}: the fresh tokens that set the order.
 */
const freshTokensLead = (row: SessionRow) => (
  <span className="chip">{formatCompact(toNumber(row.fresh_tokens) ?? 0)} fresh tokens</span>
)

/** The value of a picked bar: the raw cell, not the axis label, which is cut at 60 characters and shows `(none)` for an empty key. */
const pickedValue = (pick: ChartPick, column: string): string => {
  const raw = pick.rows[0]?.[column]
  return raw === null || raw === undefined ? '' : String(raw)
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
        {period ? (
          <>
            <span className="home-section-note">Change vs {period}</span>
            <Link to="/trends" className="home-link">
              Largest changes
              <ArrowRightIcon aria-hidden />
            </Link>
          </>
        ) : null}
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

/**
 * "Tool errors": which tools fail, and on "Split: Shell commands" which shell commands fail (program and subcommand, such as `git push`).
 * - "By tool" reads the `tools` run of "Top tools" (same slot, params and options), so it adds no query. Codex marks no tool errors.
 * - "Shell commands" reads `shell_failures` only on that choice ({@link HomeSlot.ShellErrors}). It leaves out the group "Not real errors" ({@link shellErrorRows}).
 * - The choice is the URL key `errors`. A change replaces the history entry, as "Show" does.
 */
function ToolErrorsCard({ view }: { view: HomeErrors }) {
  const navigate = useNavigate({ from: '/' })
  const tools = useQueuedQuery(HomeSlot.Tools, HomeQuery.Tools, { params: TOOLS_PARAMS })
  const shell = useQueuedQuery(HomeSlot.ShellErrors, HomeQuery.ShellFailures, { enabled: view === HomeErrors.Command })
  const explain = useExplain()
  const when = filterSummary(useGlobalFilters())
  const byTool = useMemo(
    () =>
      tools.data
        ? {
            ...tools.data,
            rows: tools.data.rows
              .filter((row) => (toNumber(row.errors) ?? 0) > 0)
              .sort((a, b) => (toNumber(b.errors) ?? 0) - (toNumber(a.errors) ?? 0)),
          }
        : undefined,
    [tools.data],
  )
  const shellView = useMemo(() => (shell.data ? shellErrorRows(shell.data.rows) : null), [shell.data])
  const byCommand = useMemo(
    () => (shell.data && shellView ? { ...shell.data, columns: SHELL_ERROR_COLUMNS, rows: shellView.rows } : undefined),
    [shell.data, shellView],
  )
  const onView = (next: HomeErrors) =>
    navigate({
      search: (previous) => ({ ...previous, errors: next === HomeErrors.Tool ? undefined : next }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  const commands = view === HomeErrors.Command
  const state = commands ? { ...shell, data: byCommand } : { ...tools, data: byTool }
  const summary = commands
    ? shellView
      ? `${formatNumber(shellView.rows.length)} commands failed. Most failures: ${topRows(shellView.rows, 'failed', 5)}. Left out: ${formatNumber(shellView.noMatch)} searches with no match, ${formatNumber(shellView.noExitCode)} calls with no exit code.`
      : undefined
    : byTool
      ? `${formatNumber(byTool.rows.length)} tools had errors. Most errors: ${topRows(byTool.rows, 'errors', 5)}.`
      : undefined
  return (
    <Card
      className="home-card home-tool-errors"
      title="Tool errors"
      actions={
        <>
          <Segmented legend="Split" options={ERRORS_OPTIONS} value={view} onChange={onView} />
          <Link to="/charts" hash="charts-tools" className="home-link">
            Failure causes
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton
            kind={AgentFocusKind.Chart}
            title={commands ? 'Shell command failures' : 'Tool errors'}
            query={state.query}
            {...(commands ? {} : { params: TOOLS_PARAMS })}
            summary={summary}
          />
        </>
      }
    >
      <IgnoresNote filters={state.ignored} />
      <QueryBody
        state={state}
        what={commands ? 'shell failures' : 'tool errors'}
        placeholder={
          <>
            <Block height={420} />
            <Block height={TWIN_LINE} />
          </>
        }
      >
        {(data) =>
          data.rows.length ? (
            <>
              <QueryChart
                result={data}
                hint={commands ? SHELL_ERRORS_HINT : TOOL_ERRORS_HINT}
                group={commands ? Dimension.Program : Dimension.Tool}
                onPick={(pick) =>
                  explain({
                    dim: commands ? Dimension.Program : Dimension.Tool,
                    value: pickedValue(pick, 'key'),
                    when,
                  })
                }
              />
              <TableTwin>
                <ResultTable
                  result={data}
                  caption={commands ? 'Shell command failures' : 'Tool errors'}
                  group={commands ? Dimension.Program : Dimension.Tool}
                  onRow={(row) =>
                    explain({ dim: commands ? Dimension.Program : Dimension.Tool, value: String(row.key ?? ''), when })
                  }
                />
              </TableTwin>
            </>
          ) : (
            <p className="chart-empty">
              {commands ? 'No shell command failed in these filters.' : 'No tool errors in these filters.'}
            </p>
          )
        }
      </QueryBody>
      <p className="home-card-note">
        {commands
          ? `Claude Code and Codex shell commands that failed: an error result or an exit code other than 0. Leaves out ${formatNumber(shellView?.noMatch ?? 0)} searches with no match or difference and ${formatNumber(shellView?.noExitCode ?? 0)} Claude Code calls that stopped with no exit code. A chain of commands counts under its main program. A model filter keeps every command of the sessions that used the model.`
          : 'Tool results that the agent marked as failed. Codex marks no tool errors, so only Claude Code counts. Choose "Shell commands" to see which commands fail.'}
      </p>
    </Card>
  )
}

/**
 * The first 5 session trees of `sessions_list` in the "Order" choice: the newest activity or the most fresh tokens ({@link sessionsParams}). They show as the result rows of the Sessions page with no stat columns.
 * - A change of order replaces the history entry, as "Show" does.
 * - While new rows load (a new order or new filters), the Ask button is off: the old rows do not match the new title or params.
 * - The list label and the fresh-tokens chip follow the order of the rows on screen (`rowsOrder`), so old rows never get the new name or the chip.
 *
 * <agent>Both orders use `HomeSlot.Sessions`, so one run happens at a time. Do not add a slot for an order (`HOME_QUERY_LIMIT`, `query-queue.ts`).</agent>
 */
function SessionsCard({ order }: { order: HomeSessions }) {
  const navigate = useNavigate({ from: '/' })
  const params = sessionsParams(order)
  const title = sessionsTitle(order)
  const state = useQueuedQuery(HomeSlot.Sessions, HomeQuery.Sessions, { params })
  const [rowsOrder, setRowsOrder] = useState(order)
  if (state.data && !state.isPlaceholderData && rowsOrder !== order) setRowsOrder(order)
  const shown = useMemo(
    () => (state.data ? { ...state.data, rows: state.data.rows.slice(0, SESSION_ROWS) } : null),
    [state.data],
  )
  const onOrder = (next: HomeSessions) =>
    navigate({
      search: (previous) => ({ ...previous, sessions: next === HomeSessions.Newest ? undefined : next }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  return (
    <Card
      className="home-card home-sessions"
      title="Sessions"
      actions={
        <>
          <Segmented legend="Order" options={SESSIONS_OPTIONS} value={order} onChange={onOrder} />
          <Link to="/sessions" search={params} className="home-link">
            Open Sessions
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton
            kind={AgentFocusKind.Card}
            title={title}
            query={state.query}
            params={params}
            summary={shown && !state.isPlaceholderData ? sessionsSummary(shown.rows, order) : undefined}
          />
        </>
      }
    >
      <IgnoresNote filters={state.ignored} />
      <QueryBody state={state} what="sessions" placeholder={<TableBlocks rows={SESSION_ROWS} />}>
        {() =>
          shown?.rows.length ? (
            <SessionResultList
              rows={shown.rows}
              label={sessionsTitle(rowsOrder)}
              {...(rowsOrder === HomeSessions.Largest ? { lead: freshTokensLead } : {})}
            />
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
 * - Order: totals, the metric controls, "Usage per day", "Cache and context", the model, agent and project shares, "When you work", then "Top tools", "Tool errors" and "Sessions".
 * - The metric, the split, the sessions order and the tool errors view are in the URL (`?metric=`, `?split=`, `?sessions=`, `?errors=`, `search.ts`). The page filters apply to every card.
 * - The four token parts are never summed into one total. Fresh tokens leave cache reads out.
 * - Every query goes through the {@link QueryQueue} of the current filters (`useFilterQueue`): at most `HOME_QUERY_LIMIT` run at one time, the top of the page first.
 *
 * <agent>
 * - Each slot of `HomeSlot` must keep one mounted `useQueuedQuery` user, also when its query is off, or the slots after it never run.
 * - `home_usage` gives the daily stacks, the shares, the heatmap and the cache lines in one scan. Read a slice with `sliceRows`, not a new query.
 * </agent>
 */
export function HomePage() {
  const queue = useFilterQueue(HOME_SLOTS, HOME_QUERY_LIMIT)
  const search = homeRoute.useSearch()
  return (
    <QueryQueueProvider value={queue}>
      <HomeContent
        metric={search.metric}
        split={search.split}
        sessions={search.sessions ?? HomeSessions.Newest}
        errors={search.errors ?? HomeErrors.Tool}
      />
    </QueryQueueProvider>
  )
}

function HomeContent({
  metric,
  split,
  sessions,
  errors,
}: {
  metric: HomeMetric | undefined
  split: HomeSplit | undefined
  sessions: HomeSessions
  errors: HomeErrors
}) {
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
      <ToolErrorsCard view={errors} />
      <SessionsCard order={sessions} />
    </div>
  )
}
