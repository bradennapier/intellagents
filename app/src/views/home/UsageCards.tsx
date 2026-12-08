import { barY, cell, defineChart, stack } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { Link } from '@tanstack/react-router'
import { ArrowRightIcon } from 'lucide-react'
import { type CSSProperties, type ReactNode, useId, useMemo } from 'react'
import { useGlobalFilters } from '../../data/client'
import { formatRate, NO_PROJECT_VALUE } from '../../data/format'
import { Dimension } from '../../data/metrics'
import { useProjectSettings } from '../../data/project-links'
import { ScaleLegend, Legend, SwatchShape } from '../../gallery/components/Legend'
import { useElementWidth } from '../../gallery/components/useElementWidth'
import { formatHour, WEEKDAYS, WEEKDAYS_SHORT } from '../../gallery/format'
import { sequentialColor } from '../../gallery/palette'
import { AgentFocusKind } from '../../shell/agent-context'
import { Card } from '../../shell/Card'
import { Donut } from '../../shell/chart/Donut'
import { PHONE_TOOLTIP, QueryChart } from '../../shell/chart/QueryChart'
import { ChartForm, readoutLabel, timeTicks } from '../../shell/chart/chart-model'
import { useChartHeight, useTapToConfirm } from '../../shell/chart/touch'
import { useExplain } from '../../shell/explain/explain'
import { applyFilterPatch, filterSummary, pickFilters } from '../../shell/filters'
import { usePhone } from '../../shell/phone'
import { Tip } from '../../shell/tip/Tip'
import { IgnoresNote } from '../../shell/View'
import { chartCardId } from '../compare/search'
import { TRENDS_CHART_CARD } from '../trends/search'
import { AskAboutButton } from './AskAboutButton'
import { Block, morphTo, QueryBody, TableTwin, TWIN_LINE } from './HomeParts'
import { HomeSlot, useQueuedQuery } from './query-queue'
import {
  agentPlan,
  CacheColumn,
  cacheDays,
  dailyStacks,
  DONUT_SLICES,
  formatExact,
  formatShare,
  formatShort,
  HEAT_STEPS,
  heatCells,
  type HomeChoice,
  HomeMetric,
  HomeSplit,
  METRIC_INFO,
  MIN_SLICE_SHARE,
  modelPlan,
  OTHER_KEY,
  projectPlan,
  rankRowLabel,
  type SeriesPlan,
  shareExact,
  type Shares,
  shares,
  shareShort,
  sharesSummary,
  sliceRows,
  SPLIT_LABELS,
  STACK_SERIES,
  TOKEN_TYPE_PLAN,
  trendsSearchFor,
  UsageSlice,
  withUnit,
} from './usage-model'

/** The saved queries of the usage cards. */
export const UsageQuery = {
  /** Sessions, tool calls, tool errors, requests and tokens in grouping sets (`queries/home_usage.sql`). */
  Usage: 'home_usage',
  /** Cost in grouping sets (`queries/home_cost.sql`). */
  Cost: 'home_cost',
} as const

type Row = Readonly<Record<string, unknown>>

/**
 * The data of every usage card: `home_usage`, and `home_cost` while the page shows cost.
 * - `rows` are the rows of the drawn metric. `colorRows` are always `home_usage`: they fix the model and project colors for both sources.
 * - Every card calls it, so the two queries keep one mounted user each, as {@link useQueuedQuery} needs.
 */
function useUsageData(choice: HomeChoice) {
  const usage = useQueuedQuery(HomeSlot.Usage, UsageQuery.Usage)
  const cost = useQueuedQuery(HomeSlot.CostUsage, UsageQuery.Cost, { enabled: choice.metric === HomeMetric.Cost })
  const source = choice.metric === HomeMetric.Cost ? cost : usage
  const ready = source.data && usage.data ? { rows: source.data.rows, colorRows: usage.data.rows } : null
  return { usage, source, ready }
}

/** The plan of a split: who gets a series, with which color. */
function planOf(
  split: HomeSplit,
  metric: HomeMetric,
  colorRows: readonly Row[],
  rows: readonly Row[],
  limit: number,
  projectText: (project: string) => string,
): SeriesPlan {
  if (split === HomeSplit.TokenType) return TOKEN_TYPE_PLAN
  if (split === HomeSplit.Agent) return agentPlan(sliceRows(rows, UsageSlice.Agent), metric)
  if (split === HomeSplit.Project)
    return projectPlan(
      sliceRows(colorRows, UsageSlice.Project),
      sliceRows(rows, UsageSlice.Project),
      metric,
      limit,
      projectText,
    )
  return modelPlan(sliceRows(colorRows, UsageSlice.Model), sliceRows(rows, UsageSlice.Model), metric, limit)
}

const DAY_SLICE: Readonly<Record<HomeSplit, UsageSlice>> = {
  [HomeSplit.Model]: UsageSlice.DayModel,
  [HomeSplit.Agent]: UsageSlice.DayAgent,
  [HomeSplit.Project]: UsageSlice.DayProject,
  [HomeSplit.TokenType]: UsageSlice.DayAgent,
}

/**
 * The note of the usage cards for {@link HomeMetric.ToolErrors}: Codex tool results have no error flag.
 */
const toolErrorsNote = (metric: HomeMetric): string | undefined =>
  metric === HomeMetric.ToolErrors
    ? 'Codex results have no error flag. Codex shows no tool errors, but its tool calls still count.'
    : undefined

const TOOLTIP = { use: tooltip, portal, anchor: 'group-center', placement: ['right', 'left', 'top', 'bottom'] } as const
const GRID = { stroke: 'var(--border)', strokeWidth: 1 } as const
const TIME_TICK_PX = 72
/** The plot height of "Usage per day" on a desktop. Shorter on a phone ({@link useChartHeight}). */
const USAGE_HEIGHT = 288
const LEGEND_LINE = 22

/** The stacked day bars. One `<Chart>`, so TanStack Charts infers one datum type. */
function DayBars({
  stacks,
  metric,
  plan,
  height,
  onPick,
}: {
  stacks: ReturnType<typeof dailyStacks>
  metric: HomeMetric
  plan: SeriesPlan
  height: number
  onPick: (day: string) => void
}) {
  const [frameRef, width] = useElementWidth<HTMLDivElement>(900)
  const tap = useTapToConfirm()
  const phone = usePhone()
  const chart = useMemo(() => {
    const labels = new Map(plan.list.map((entry) => [entry.key, entry.label]))
    const order = stacks.series.map((entry) => entry.key)
    const color = { domain: order, range: stacks.series.map((entry) => entry.color) }
    const time = timeTicks(stacks.days, Math.max(2, Math.floor(width / TIME_TICK_PX)))
    const definition = defineChart({
      marks: [
        barY(stacks.segments, {
          x: 'day',
          y: 'value',
          z: 'series',
          color: 'series',
          layout: stack({ order }),
          stroke: 'var(--surface)',
          strokeWidth: 2,
          maxThickness: 24,
          radius: { end: 4 },
          key: (segment) => segment.id,
        }),
      ],
      scales: {
        x: {
          scale: scaleBand<string>().domain(stacks.days).padding(0.2),
          axis: { ticks: time ? { values: time.values, format: time.format } : {} },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: GRID,
          axis: { ticks: { format: (value: number) => formatShort(metric, value) } },
        },
      },
      color,
      focus: 'group-x',
      tooltip: {
        ...(phone ? PHONE_TOOLTIP : TOOLTIP),
        content: (
          points: readonly { datum: { day: string; series: string; value: number }; color?: string | undefined }[],
        ) => {
          const day = points[0]?.datum.day ?? ''
          const rows = points
            .slice()
            .reverse()
            .map((point) => ({
              label: labels.get(point.datum.series) ?? point.datum.series,
              value: formatShort(metric, point.datum.value),
              ...(point.color ? { color: point.color } : {}),
            }))
          return {
            title: readoutLabel(day),
            rows: [...rows, { label: 'Total', value: withUnit(metric, stacks.totals.get(day) ?? 0) }],
          }
        },
      },
    })
    return definition
  }, [stacks, metric, plan, width, phone])
  return (
    <div className="chart-frame" ref={frameRef} data-pickable="" {...tap.frameProps}>
      <Chart
        definition={chart}
        width={width}
        height={height}
        ariaLabel={`Stacked bars of ${METRIC_INFO[metric].label.toLowerCase()} per day. The table below has the same data.`}
        onSelect={(point) => {
          const datum = point?.datum
          if (datum && tap.shouldAct(point.key)) onPick(datum.day)
        }}
      />
    </div>
  )
}

/** The page controls of the usage cards: "Show" (the metric) and "Split by" (only "Usage per day" reads it). */
export function MetricControls({
  choice,
  costAvailable,
  onChange,
}: {
  choice: HomeChoice
  costAvailable: boolean
  onChange: (next: { metric?: HomeMetric; split?: HomeSplit }) => void
}) {
  const selectId = useId()
  const name = useId()
  const metrics = Object.values(HomeMetric).filter((metric) => metric !== HomeMetric.Cost || costAvailable)
  return (
    <div className="home-controls" role="group" aria-label="Chart controls">
      <label className="chart-select home-metric" htmlFor={selectId}>
        <span>Show</span>
        <select
          id={selectId}
          className="menu-select"
          value={choice.metric}
          onChange={(event) => onChange({ metric: event.target.value as HomeMetric })}
        >
          {metrics.map((metric) => (
            <option key={metric} value={metric}>
              {METRIC_INFO[metric].label}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="segmented home-split">
        <legend>Split by</legend>
        <div className="options">
          {Object.values(HomeSplit).map((split) => {
            const off = split === HomeSplit.TokenType && !choice.tokenTypeAllowed
            return (
              <label key={split} {...(off ? { 'data-off': '', title: 'Only for fresh tokens' } : {})}>
                <input
                  type="radio"
                  name={name}
                  value={split}
                  checked={choice.split === split}
                  disabled={off}
                  onChange={() => onChange({ split })}
                />
                {SPLIT_LABELS[split]}
              </label>
            )
          })}
        </div>
      </fieldset>
    </div>
  )
}

/** "Usage per day": the main chart. One stacked bar per day in the browser time zone, split by model, agent, project or token type. A pick opens the day's top sessions and tools. */
export function UsagePerDayCard({ choice }: { choice: HomeChoice }) {
  const { source, ready } = useUsageData(choice)
  const explain = useExplain()
  const summary = filterSummary(useGlobalFilters())
  const height = useChartHeight(USAGE_HEIGHT)
  const tokenType = choice.split === HomeSplit.TokenType
  const { labelFor } = useProjectSettings()
  const view = useMemo(() => {
    if (!ready) return null
    const plan = planOf(
      choice.split,
      choice.metric,
      ready.colorRows,
      ready.rows,
      STACK_SERIES,
      (project) => labelFor(project).text,
    )
    const stacks = dailyStacks(sliceRows(ready.rows, DAY_SLICE[choice.split]), plan, choice.metric, tokenType)
    return { plan, stacks }
  }, [ready, choice, tokenType, labelFor])
  const info = METRIC_INFO[choice.metric]
  const total = view ? [...view.stacks.totals.values()].reduce((sum, value) => sum + value, 0) : 0
  const askSummary = view
    ? `${info.label} per day split by ${SPLIT_LABELS[choice.split].toLowerCase()}, ${view.stacks.days.length} days, total ${withUnit(choice.metric, total)}. Series: ${view.stacks.series.map((entry) => entry.label).join(', ')}.`
    : undefined
  const onPick = (day: string) => explain({ dim: Dimension.Day, value: day, when: `On ${day}, ${summary}` })
  const note = toolErrorsNote(choice.metric)
  return (
    <Card
      className="home-card"
      title={
        <h2>
          Usage per day <Tip term={info.term} />
        </h2>
      }
      actions={
        <>
          <span>Select a day to see its top sessions and tools.</span>
          <Link
            to="/trends"
            search={trendsSearchFor(choice)}
            className="home-link"
            onClick={morphTo(TRENDS_CHART_CARD)}
          >
            Open in Trends
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton kind={AgentFocusKind.Chart} title="Usage per day" query={source.query} summary={askSummary} />
        </>
      }
    >
      <IgnoresNote filters={source.ignored} />
      <QueryBody
        state={source}
        what="daily usage"
        placeholder={
          <>
            <Block height={LEGEND_LINE} />
            <Block height={height} />
            <Block height={TWIN_LINE} />
          </>
        }
      >
        {() => {
          if (!view || view.stacks.days.length === 0)
            return (
              <p className="chart-empty home-empty" style={{ minBlockSize: `${height + LEGEND_LINE}px` }}>
                No {info.unit || 'cost'} for these filters.
              </p>
            )
          return (
            <>
              <div className="home-chart-head">
                <Legend
                  label="Series"
                  items={view.stacks.series.map((entry) => ({
                    label: entry.label,
                    color: entry.color,
                    shape: SwatchShape.box,
                  }))}
                />
                <span className="home-chart-total">
                  {withUnit(choice.metric, total)} in {view.stacks.days.length}{' '}
                  {view.stacks.days.length === 1 ? 'day' : 'days'}
                </span>
              </div>
              <div className="chart-stage">
                <DayBars stacks={view.stacks} metric={choice.metric} plan={view.plan} height={height} onPick={onPick} />
              </div>
              {note ? <p className="home-card-note">{note}</p> : null}
              <TableTwin>
                <DayTable stacks={view.stacks} metric={choice.metric} onPick={onPick} />
              </TableTwin>
            </>
          )
        }}
      </QueryBody>
    </Card>
  )
}

/** The table twin of "Usage per day": one row per day with data, one column per series and the total. A row opens the day. */
function DayTable({
  stacks,
  metric,
  onPick,
}: {
  stacks: ReturnType<typeof dailyStacks>
  metric: HomeMetric
  onPick: (day: string) => void
}) {
  const values = new Map(stacks.segments.map((segment) => [segment.id, segment.value]))
  const days = stacks.days.filter((day) => (stacks.totals.get(day) ?? 0) > 0).reverse()
  return (
    <div className="home-table-scroll">
      <table className="home-table">
        <caption className="visually-hidden">{METRIC_INFO[metric].label} per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            {stacks.series.map((entry) => (
              <th key={entry.key} scope="col">
                {entry.label}
              </th>
            ))}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day}>
              <th scope="row">
                <button type="button" className="home-row-button" onClick={() => onPick(day)}>
                  {readoutLabel(day)}
                </button>
              </th>
              {stacks.series.map((entry) => (
                <td key={entry.key}>{formatExact(metric, values.get(`${day}:${entry.key}`) ?? 0)}</td>
              ))}
              <td>{formatExact(metric, stacks.totals.get(day) ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The table twin of a share card. */
function ShareTable({
  result,
  metric,
  caption,
  first,
}: {
  result: Shares
  metric: HomeMetric
  caption: string
  first: string
}) {
  return (
    <table className="home-table">
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{first}</th>
          <th scope="col">{METRIC_INFO[metric].label}</th>
          <th scope="col">Share</th>
        </tr>
      </thead>
      <tbody>
        {result.parts.map((part) => (
          <tr key={part.key}>
            <th scope="row">{part.label}</th>
            <td>{shareExact(metric, part)}</td>
            <td>{formatShare(part.share)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The fixed body height of a share card, so the three cards line up and the placeholder matches. */
const SHARE_HEIGHT = 196

/**
 * One share card: the title, the Compare link, the "Ask" button, and the body for the loaded shares.
 * - `dim`: the Compare dimension of the card. The link name is "Compare <title>", so each link has its own name.
 * - `note`: a note for one metric. Tool errors show the Codex note ({@link toolErrorsNote}) instead.
 */
function ShareCard({
  title,
  dim,
  note,
  choice,
  build,
  children,
}: {
  title: string
  dim: Dimension
  note?: string
  choice: HomeChoice
  build: (rows: readonly Row[], colorRows: readonly Row[]) => Shares
  children: (result: Shares) => ReactNode
}) {
  const { source, ready } = useUsageData(choice)
  const result = useMemo(() => (ready ? build(ready.rows, ready.colorRows) : null), [ready, build])
  const shownNote = toolErrorsNote(choice.metric) ?? note
  return (
    <Card
      className="home-card home-share"
      title={title}
      actions={
        <>
          <Link
            to="/compare"
            search={{ metric: choice.metric, dim }}
            className="home-link"
            onClick={morphTo(chartCardId(choice.metric, dim))}
          >
            Compare {title.toLowerCase()}
            <ArrowRightIcon aria-hidden />
          </Link>
          <AskAboutButton
            kind={AgentFocusKind.Chart}
            title={title}
            query={source.query}
            summary={result ? sharesSummary(title, choice.metric, result) : undefined}
          />
        </>
      }
    >
      <IgnoresNote filters={source.ignored} />
      <QueryBody
        state={source}
        what={title.toLowerCase()}
        placeholder={
          <>
            <Block height={SHARE_HEIGHT} />
            <Block height={TWIN_LINE} />
          </>
        }
      >
        {() =>
          result && result.total > 0 ? (
            <>
              <div className="home-share-body">{children(result)}</div>
              {shownNote ? <p className="home-card-note">{shownNote}</p> : null}
              <TableTwin>
                <ShareTable
                  result={result}
                  metric={choice.metric}
                  caption={`${METRIC_INFO[choice.metric].label} by ${title.toLowerCase()}`}
                  first={title.replace(/s$/, '')}
                />
              </TableTwin>
            </>
          ) : (
            <p className="chart-empty home-empty" style={{ minBlockSize: `${SHARE_HEIGHT}px` }}>
              No {METRIC_INFO[choice.metric].unit || 'cost'} for these filters.
            </p>
          )
        }
      </QueryBody>
    </Card>
  )
}

/**
 * The center unit of a donut: "fresh tokens", or "total cost".
 * - Tool errors: "tool calls", under "23 of 389" ({@link shareShort}).
 */
const centerUnit = (metric: HomeMetric) =>
  metric === HomeMetric.ToolErrors ? METRIC_INFO[HomeMetric.ToolCalls].unit : METRIC_INFO[metric].unit || 'total cost'

/**
 * The Donut props of a share card that depend on the metric.
 * - Tool errors add the tool calls of each part and of the card: "15 of 176".
 */
const donutValues = (metric: HomeMetric, result: Shares) => ({
  total: shareShort(metric, { value: result.total, calls: result.calls }),
  unit: centerUnit(metric),
  format: (value: number, key: string) =>
    shareShort(metric, { value, calls: result.parts.find((part) => part.key === key)?.calls ?? 0 }),
})

/** "Models": the 5 largest models and "Other" as a donut, in the stack order and colors of "Usage per day". */
export function ModelsCard({ choice }: { choice: HomeChoice }) {
  const build = useMemo(
    () => (rows: readonly Row[], colorRows: readonly Row[]) =>
      shares(
        sliceRows(rows, UsageSlice.Model),
        modelPlan(
          sliceRows(colorRows, UsageSlice.Model),
          sliceRows(rows, UsageSlice.Model),
          choice.metric,
          DONUT_SLICES,
        ),
        choice.metric,
        { minShare: MIN_SLICE_SHARE },
      ),
    [choice.metric],
  )
  return (
    <ShareCard
      title="Models"
      dim={Dimension.Model}
      choice={choice}
      build={build}
      {...(choice.metric === HomeMetric.Sessions ? { note: 'A session that used two models counts for each.' } : {})}
    >
      {(result) => (
        <Donut
          parts={result.parts}
          {...donutValues(choice.metric, result)}
          caption={`${METRIC_INFO[choice.metric].label} by model`}
        />
      )}
    </ShareCard>
  )
}

/** "Agents": Claude Code, Codex, Antigravity and Pi, in the same donut form as "Models". */
export function AgentsCard({ choice }: { choice: HomeChoice }) {
  const build = useMemo(
    () => (rows: readonly Row[]) =>
      shares(
        sliceRows(rows, UsageSlice.Agent),
        agentPlan(sliceRows(rows, UsageSlice.Agent), choice.metric),
        choice.metric,
        { minShare: MIN_SLICE_SHARE },
      ),
    [choice.metric],
  )
  return (
    <ShareCard
      title="Agents"
      dim={Dimension.Harness}
      choice={choice}
      build={build}
      {...(choice.metric === HomeMetric.Cost ? { note: 'Only Claude Code sessions with telemetry have a cost.' } : {})}
    >
      {(result) => (
        <Donut
          parts={result.parts}
          {...donutValues(choice.metric, result)}
          caption={`${METRIC_INFO[choice.metric].label} by agent`}
        />
      )}
    </ShareCard>
  )
}

const barStyle = (share: number): CSSProperties => ({ ['--share' as string]: `${Math.max(share * 100, 0.5)}%` })

/** "Projects": the 6 largest projects and "Other" as ranked bars. A row opens the Sessions list with that project filter. */
export function ProjectsCard({ choice }: { choice: HomeChoice }) {
  const { labelFor } = useProjectSettings()
  const build = useMemo(
    () => (rows: readonly Row[], colorRows: readonly Row[]) =>
      shares(
        sliceRows(rows, UsageSlice.Project),
        projectPlan(
          sliceRows(colorRows, UsageSlice.Project),
          sliceRows(rows, UsageSlice.Project),
          choice.metric,
          STACK_SERIES,
          (project) => labelFor(project).text,
        ),
        choice.metric,
        { ranked: true },
      ),
    [choice.metric, labelFor],
  )
  return (
    <ShareCard title="Projects" dim={Dimension.Project} choice={choice} build={build}>
      {(result) => {
        const max = Math.max(...result.parts.map((part) => part.share))
        return (
          <ol className="home-rank" aria-label={`${METRIC_INFO[choice.metric].label} by project`}>
            {result.parts.map((part) => {
              const content = (
                <>
                  <span className="home-rank-name">{part.label}</span>{' '}
                  <span className="home-rank-value">{shareShort(choice.metric, part)}</span>{' '}
                  <span className="home-rank-share">{formatShare(part.share)}</span>
                  <span className="home-rank-bar" style={barStyle(max > 0 ? part.share / max : 0)} aria-hidden="true" />
                </>
              )
              return (
                <li key={part.key}>
                  {part.key === OTHER_KEY ? (
                    <span className="home-rank-row">{content}</span>
                  ) : (
                    <Link
                      className="home-rank-row"
                      to="/sessions"
                      search={(previous) =>
                        applyFilterPatch(pickFilters(previous), {
                          project: part.key === '' ? NO_PROJECT_VALUE : part.key,
                        }) as never
                      }
                      aria-label={rankRowLabel(choice.metric, part)}
                    >
                      {content}
                    </Link>
                  )}
                </li>
              )
            })}
          </ol>
        )
      }}
    </ShareCard>
  )
}

/** A chart at the width of its frame. Its own component, so the width observer mounts with the frame, not with the card's loading placeholder. */
function SizedFrame({ children }: { children: (width: number) => ReactNode }) {
  const [frameRef, width] = useElementWidth<HTMLDivElement>(900)
  return (
    <div className="chart-frame" ref={frameRef}>
      {children(width)}
    </div>
  )
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const DAYS = [1, 2, 3, 4, 5, 6, 7] as const
const ALL_STEPS = Array.from({ length: HEAT_STEPS + 1 }, (_, step) => step)
const HEAT_HEIGHT = 236

/** "When you work": weekday by hour in the browser time zone, for the page metric (the gallery heatmap form, `gallery/charts/HeatmapCard.tsx`). */
export function WhenYouWorkCard({ choice }: { choice: HomeChoice }) {
  const { source, ready } = useUsageData(choice)
  const phone = usePhone()
  const height = useChartHeight(HEAT_HEIGHT)
  const info = METRIC_INFO[choice.metric]
  const heat = useMemo(
    () => (ready ? heatCells(sliceRows(ready.rows, UsageSlice.WeekHour), choice.metric) : null),
    [ready, choice.metric],
  )
  const top = heat?.cells.reduce(
    (best, current) => (current.value > best.value ? current : best),
    heat.cells[0] ?? { dow: 1, hour: 0, value: 0, step: 0 },
  )
  const takeaway =
    heat && top && heat.total > 0
      ? `The busiest hour is ${WEEKDAYS[top.dow - 1]} at ${formatHour(top.hour)}, with ${withUnit(choice.metric, top.value)}.`
      : undefined
  const definition = useMemo(() => {
    if (!heat) return null
    return defineChart({
      marks: [
        cell(heat.cells, {
          x: 'hour',
          y: 'dow',
          color: 'step',
          inset: 0,
          radius: 3,
          key: (heatCell) => `${heatCell.dow}:${heatCell.hour}`,
        }),
      ],
      scales: {
        x: {
          scale: scaleBand<number>().domain(HOURS).padding(0.08),
          axis: { ticks: { values: phone ? [0, 6, 12, 18] : [0, 3, 6, 9, 12, 15, 18, 21], format: formatHour } },
        },
        y: {
          scale: scaleBand<number>()
            .domain([...DAYS])
            .padding(0.08),
          axis: { ticks: { format: (dow: number) => WEEKDAYS_SHORT[dow - 1] ?? String(dow) } },
        },
      },
      color: { domain: ALL_STEPS, range: ALL_STEPS.map(sequentialColor) },
      margin: { left: 40, right: 4, top: 4 },
      tooltip: {
        ...(phone ? PHONE_TOOLTIP : TOOLTIP),
        content: (points: readonly { datum: { dow: number; hour: number; value: number } }[]) => {
          const datum = points[0]?.datum
          if (!datum) return { rows: [] }
          return {
            title: `${WEEKDAYS[datum.dow - 1]}, ${formatHour(datum.hour)} to ${formatHour((datum.hour + 1) % 24)}`,
            rows: [{ label: info.label, value: formatExact(choice.metric, datum.value) }],
          }
        },
      },
    })
  }, [heat, phone, info, choice.metric])
  return (
    <Card
      className="home-card"
      title="When you work"
      actions={
        <AskAboutButton kind={AgentFocusKind.Chart} title="When you work" query={source.query} summary={takeaway} />
      }
    >
      <IgnoresNote filters={source.ignored} />
      <QueryBody
        state={source}
        what="weekday and hour activity"
        placeholder={
          <>
            <Block height={LEGEND_LINE} />
            <Block height={height} />
            <Block height={TWIN_LINE} />
          </>
        }
      >
        {() =>
          heat && definition && heat.total > 0 ? (
            <>
              <div className="home-chart-head">
                <ScaleLegend
                  label={info.label}
                  colors={ALL_STEPS.slice(1).map(sequentialColor)}
                  low="Less"
                  high={`${formatShort(choice.metric, heat.peak)} in one hour`}
                />
                <span className="home-chart-total">{takeaway}</span>
              </div>
              <SizedFrame>
                {(width) => (
                  <Chart
                    definition={definition}
                    width={width}
                    height={height}
                    ariaLabel={`Heatmap of ${info.label.toLowerCase()} per weekday and hour, in your time zone. The table below has the same data.`}
                  />
                )}
              </SizedFrame>
              <TableTwin>
                <table className="home-table">
                  <caption className="visually-hidden">{info.label} per weekday and hour</caption>
                  <thead>
                    <tr>
                      <th scope="col">Weekday and hour</th>
                      <th scope="col">{info.label}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {heat.cells
                      .filter((heatCell) => heatCell.value > 0)
                      .map((heatCell) => (
                        <tr key={`${heatCell.dow}:${heatCell.hour}`}>
                          <th scope="row">
                            {WEEKDAYS[heatCell.dow - 1]}, {formatHour(heatCell.hour)}
                          </th>
                          <td>{formatExact(choice.metric, heatCell.value)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </TableTwin>
            </>
          ) : (
            <p className="chart-empty home-empty" style={{ minBlockSize: `${height + LEGEND_LINE}px` }}>
              No {info.unit || 'cost'} for these filters.
            </p>
          )
        }
      </QueryBody>
    </Card>
  )
}

const DAY_LINE_RATE = { kind: ChartForm.Line, x: ['day'], y: [CacheColumn.Rate] } as const
const DAY_LINE_CONTEXT = { kind: ChartForm.Line, x: ['day'], y: [CacheColumn.Context] } as const
const RATE_AXIS = { zero: false, max: 1 } as const
const SMALL_HEIGHT = 128

/** "Cache and context": the cached input share and the average context per request, per day. Two lines, one axis each. Always from `home_usage`: cost has no tokens. */
export function CacheCard() {
  const usage = useQueuedQuery(HomeSlot.Usage, UsageQuery.Usage)
  const explain = useExplain()
  const summary = filterSummary(useGlobalFilters())
  const height = useChartHeight(SMALL_HEIGHT)
  const days = useMemo(
    () => (usage.data ? cacheDays(sliceRows(usage.data.rows, UsageSlice.DayAgent)) : null),
    [usage.data],
  )
  const total = useMemo(() => {
    const row = usage.data ? sliceRows(usage.data.rows, UsageSlice.Total)[0] : undefined
    if (!row) return null
    const num = (key: string) => Number(row[key] ?? 0)
    const input = num('input_tokens') + num('cache_write_tokens') + num('cache_read_tokens')
    return {
      rate: input > 0 ? num('cache_read_tokens') / input : null,
      context: num('requests') > 0 ? input / num('requests') : null,
    }
  }, [usage.data])
  const onPick = useMemo(
    () => (pick: { rows: readonly Row[] }) => {
      const day = String(pick.rows[0]?.day ?? '')
      explain({ dim: Dimension.Day, value: day, when: `On ${day}, ${summary}` })
    },
    [explain, summary],
  )
  const askSummary = total
    ? `Cached input ${total.rate === null ? 'unknown' : formatRate(total.rate)} over the range. Average context ${total.context === null ? 'unknown' : formatShort(HomeMetric.FreshTokens, total.context)} tokens per request.`
    : undefined
  return (
    <Card
      className="home-card home-cache-card"
      title="Cache and context"
      actions={
        <AskAboutButton
          kind={AgentFocusKind.Chart}
          title="Cache and context"
          query={usage.query}
          summary={askSummary}
        />
      }
    >
      <IgnoresNote filters={usage.ignored} />
      <QueryBody
        state={usage}
        what="cache and context"
        placeholder={
          <div className="home-pair">
            <Block height={height + 24} />
            <Block height={height + 24} />
          </div>
        }
      >
        {() =>
          days && days.rate.rows.length > 0 ? (
            <div className="home-pair">
              <figure className="part-chart">
                <figcaption>
                  <span className="part-name">Cached input %</span> <Tip term="cache_hit_rate" />
                  <span className="part-total" data-tone="cache">
                    {total?.rate === null || !total ? '' : formatRate(total.rate)}
                  </span>
                </figcaption>
                <QueryChart
                  result={days.rate}
                  hint={DAY_LINE_RATE}
                  metric={CacheColumn.Rate}
                  color="--tok-cread"
                  sortX
                  showSelect={false}
                  height={SMALL_HEIGHT}
                  axis={RATE_AXIS}
                  onPick={onPick}
                />
              </figure>
              <figure className="part-chart">
                <figcaption>
                  <span className="part-name">Average context per request</span> <Tip term="avg_context_tokens" />
                  <span className="part-total">
                    {total?.context ? `${formatShort(HomeMetric.FreshTokens, total.context)} tokens` : ''}
                  </span>
                </figcaption>
                <QueryChart
                  result={days.context}
                  hint={DAY_LINE_CONTEXT}
                  metric={CacheColumn.Context}
                  color="--tok-input"
                  sortX
                  showSelect={false}
                  height={SMALL_HEIGHT}
                  onPick={onPick}
                />
              </figure>
            </div>
          ) : (
            <p className="chart-empty home-empty" style={{ minBlockSize: `${height + 24}px` }}>
              No requests for these filters.
            </p>
          )
        }
      </QueryBody>
    </Card>
  )
}
