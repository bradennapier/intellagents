import { areaY, defineChart, stack } from '@tanstack/charts'
import { crosshair } from '@tanstack/charts/crosshair'
import { Chart } from '@tanstack/charts/react'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scalePoint } from '@tanstack/charts/scales/point'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend } from '../components/Legend'
import { Segmented } from '../components/Segmented'
import { useCardTransition } from '../components/useCardTransition'
import type { ToolMixRow } from '../data'
import { formatCompact, formatCount, formatPercent, formatWeek, sum } from '../format'
import { NEUTRAL, SERIES } from '../palette'
import { ToolView } from '../search'
import { useChartHeight } from '../../shell/chart/touch'

/**
 * Tool groups of `chart_tool_mix.sql` (its `multiIf`), in stack order. Colors follow the documented slot order, so every adjacent pair passed validation.
 * "Other" takes the neutral gray.
 */
const GROUPS = [
  { name: 'Shell', color: SERIES[0] },
  { name: 'Edit files', color: SERIES[1] },
  { name: 'Read and search', color: SERIES[2] },
  { name: 'Subagents', color: SERIES[3] },
  { name: 'MCP tools', color: SERIES[4] },
  { name: 'Web', color: SERIES[5] },
  { name: 'Skills and planning', color: SERIES[6] },
  { name: 'Other', color: NEUTRAL },
] as const

const VIEW_OPTIONS = [
  { value: ToolView.share, label: 'Share of calls' },
  { value: ToolView.calls, label: 'Number of calls' },
] as const

interface WeekGroup extends ToolMixRow {
  share: number
  /** True for the first and the newest week: the filter range can start or end inside them. */
  partial: boolean
}

const weekTitle = (row: WeekGroup): string => `Week of ${formatWeek(row.week)}${row.partial ? ', can be partial' : ''}`

export function ToolMixCard({
  rows,
  view,
  onView,
}: {
  rows: readonly ToolMixRow[]
  view: ToolView
  onView: (view: ToolView) => Promise<unknown>
}) {
  const plotHeight = useChartHeight(360)
  const [cardRef, transition] = useCardTransition<HTMLElement>()
  const weeks = useMemo(() => [...new Set(rows.map((row) => row.week))].sort(), [rows])

  const series = useMemo(() => {
    const totals = new Map<string, number>()
    for (const row of rows) totals.set(row.week, (totals.get(row.week) ?? 0) + row.calls)
    const firstWeek = weeks[0]
    const lastWeek = weeks.at(-1)
    const byKey = new Map(rows.map((row) => [`${row.week}:${row.grp}`, row]))
    return GROUPS.flatMap(({ name }) =>
      weeks.map((week): WeekGroup => {
        const row = byKey.get(`${week}:${name}`) ?? { week, grp: name, calls: 0, errors: 0 }
        return { ...row, share: row.calls / (totals.get(week) || 1), partial: week === firstWeek || week === lastWeek }
      }),
    )
  }, [rows, weeks])

  const groupTotals = useMemo(() => {
    const total = sum(rows.map((row) => row.calls))
    return GROUPS.map(({ name, color }) => {
      const groupRows = rows.filter((row) => row.grp === name)
      const calls = sum(groupRows.map((row) => row.calls))
      const errors = sum(groupRows.map((row) => row.errors))
      return { name, color, calls, errors, share: calls / total, errorRate: calls > 0 ? errors / calls : 0 }
    })
  }, [rows])

  const takeaway = useMemo(() => {
    const [first] = [...groupTotals].sort((a, b) => b.share - a.share)
    if (!first || first.calls === 0) return 'No tool calls in the period.'
    /** Whole weeks only: the filter range can cut the first and the last week. */
    const fullWeeks = weeks.slice(1, -1)
    const firstFull = fullWeeks[0]
    const lastFull = fullWeeks.at(-1)
    const shareIn = (week: string) => series.find((row) => row.week === week && row.grp === first.name)?.share ?? 0
    const trend =
      firstFull && lastFull && firstFull !== lastFull
        ? `, from ${formatPercent(shareIn(firstFull))} in the week of ${formatWeek(firstFull)} to ${formatPercent(shareIn(lastFull))} in the week of ${formatWeek(lastFull)}`
        : ''
    /** The error comparison needs 1,000 calls in a group, so a small group with one error does not lead. */
    const worst = [...groupTotals]
      .filter((group) => group.calls >= 1_000 && group.errors > 0)
      .sort((a, b) => b.errorRate - a.errorRate)[0]
    return (
      `${first.name} makes ${formatPercent(first.share)} of all tool calls${trend}.` +
      (worst ? ` The ${worst.name} group fails most often: ${formatPercent(worst.errorRate)} of its calls.` : '')
    )
  }, [groupTotals, series, weeks])

  const insight = useMemo(() => {
    const allErrors = sum(groupTotals.map((group) => group.errors))
    const [most] = [...groupTotals].sort((a, b) => b.errors - a.errors)
    if (!most || allErrors === 0) return null
    return {
      text:
        `${most.name} calls failed ${formatCount(most.errors)} times, ${formatPercent(most.errors / allErrors)} of all tool errors. ` +
        'Find the commands that fail most often: each failure costs a retry and its output stays in the context.',
    }
  }, [groupTotals])

  const definition = useMemo(() => {
    const isShare = view === ToolView.share
    return defineChart({
      marks: [
        areaY(series, {
          x: 'week',
          y: isShare ? 'share' : 'calls',
          z: 'grp',
          color: 'grp',
          layout: stack({ order: GROUPS.map((group) => group.name) }),
          fillOpacity: 0.86,
          stroke: 'var(--surface)',
          strokeWidth: 1,
          key: (row) => `${row.week}:${row.grp}`,
        }),
        crosshair({ x: true, y: false }),
      ],
      scales: {
        x: { scale: scalePoint<string>().domain(weeks).padding(0), axis: { ticks: { format: formatWeek } } },
        y: isShare
          ? {
              scale: scaleLinear().domain([0, 1]),
              grid: true,
              axis: { label: 'Share of tool calls', ticks: { format: (value: number) => formatPercent(value) } },
            }
          : {
              scale: scaleLinear,
              nice: true,
              grid: true,
              axis: { label: 'Tool calls per week', ticks: { format: formatCompact } },
            },
      },
      color: { domain: GROUPS.map((group) => group.name), range: GROUPS.map((group) => group.color) },
      focus: 'group-x',
      maxFocusDistance: Number.POSITIVE_INFINITY,
      tooltip: {
        use: tooltip,
        portal,
        anchor: 'group-center',
        placement: ['right', 'left', 'top', 'bottom'],
        content: (points, context) => {
          const first = points[0]?.datum
          return {
            title: first ? weekTitle(first) : '',
            rows: points.map((point) => ({
              label: point.datum.grp,
              value: `${formatPercent(point.datum.share)}, ${formatCount(point.datum.calls)} calls`,
              color: point.color,
              active: point === context.primaryPoint,
            })),
          }
        },
      },
    })
  }, [series, view, weeks])

  return (
    <ChartCard
      span={CardSpan.full}
      question="Tool calls per tool group per week"
      takeaway={takeaway}
      ref={cardRef}
      insight={insight}
      controls={
        <Segmented
          legend="Show"
          options={VIEW_OPTIONS}
          value={view}
          onChange={(next) => transition(() => onView(next))}
        />
      }
      legend={<Legend label="Tool group" items={GROUPS.map((group) => ({ label: group.name, color: group.color }))} />}
      note="Tool calls per Monday week, in your time zone. The first and the last week can be partial. An error is a tool result that the agent marked as failed. Codex marks no tool errors."
      table={
        <>
          <DataTable
            caption="Tool calls and error rate per group, all weeks"
            rows={groupTotals}
            rowKey={(group) => group.name}
            columns={[
              { header: 'Tool group', value: (group) => group.name },
              { header: 'Calls', align: Align.num, value: (group) => formatCount(group.calls) },
              { header: 'Share of calls', align: Align.num, value: (group) => formatPercent(group.share) },
              { header: 'Errors', align: Align.num, value: (group) => formatCount(group.errors) },
              { header: 'Error rate', align: Align.num, value: (group) => formatPercent(group.errorRate) },
            ]}
          />
          <DataTable
            caption="Tool calls per week and group"
            rows={series}
            rowKey={(row) => `${row.week}:${row.grp}`}
            columns={[
              { header: 'Week and group', value: (row) => `${weekTitle(row)}: ${row.grp}` },
              { header: 'Calls', align: Align.num, value: (row) => formatCount(row.calls) },
              { header: 'Share of the week', align: Align.num, value: (row) => formatPercent(row.share) },
              { header: 'Errors', align: Align.num, value: (row) => formatCount(row.errors) },
              {
                header: 'Error rate',
                align: Align.num,
                value: (row) => (row.calls > 0 ? formatPercent(row.errors / row.calls) : 'No calls'),
              },
            ]}
          />
        </>
      }
    >
      <div className="chart-frame">
        <Chart
          definition={definition}
          height={plotHeight}
          ariaLabel={`Stacked area chart. ${view === ToolView.share ? 'Share' : 'Number'} of tool calls per week, by tool group.`}
        />
      </div>
    </ChartCard>
  )
}
