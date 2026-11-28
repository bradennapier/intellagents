import { barX, barY, cell, defineChart } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { composeViews, grid, shareX, shareY } from '@tanstack/charts/view'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { ScaleLegend } from '../components/Legend'
import { Segmented } from '../components/Segmented'
import { useCardTransition } from '../components/useCardTransition'
import type { HeatmapRow } from '../data'
import { formatCompact, formatCount, formatHour, formatPercent, sum, WEEKDAYS, WEEKDAYS_SHORT } from '../format'
import { SERIES, SEQUENTIAL_STEPS, sequentialColor } from '../palette'
import { HeatMetric } from '../search'
import { useChartHeight } from '../../shell/chart/touch'

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const DAYS = [1, 2, 3, 4, 5, 6, 7] as const

const METRICS = {
  [HeatMetric.requests]: { label: 'Requests', unit: 'requests', marginal: 'Requests' },
  [HeatMetric.output]: { label: 'Output tokens', unit: 'output tokens', marginal: 'Output tokens' },
  /** Distinct sessions per cell. A session spans many hours, so the margins sum session-hours, not distinct sessions. */
  [HeatMetric.sessions]: { label: 'Active sessions', unit: 'active sessions', marginal: 'Session hours' },
} as const satisfies Record<HeatMetric, { label: string; unit: string; marginal: string }>

const METRIC_OPTIONS = [
  { value: HeatMetric.requests, label: 'Requests' },
  { value: HeatMetric.output, label: 'Output tokens' },
  { value: HeatMetric.sessions, label: 'Active sessions' },
] as const

const Kind = {
  cell: 'cell',
  hour: 'hour',
  day: 'day',
} as const
type Kind = (typeof Kind)[keyof typeof Kind]

interface HeatCell {
  kind: typeof Kind.cell
  dow: number
  hour: number
  value: number
  requests: number
  output: number
  sessions: number
  step: number
}

interface Marginal {
  kind: typeof Kind.hour | typeof Kind.day
  /** Hour 0..23 or weekday 1..7. */
  key: number
  value: number
  share: number
}

const ALL_STEPS = Array.from({ length: SEQUENTIAL_STEPS + 1 }, (_, step) => step)

export function HeatmapCard({
  rows,
  metric,
  onMetric,
}: {
  rows: readonly HeatmapRow[]
  metric: HeatMetric
  onMetric: (metric: HeatMetric) => Promise<unknown>
}) {
  const plotHeight = useChartHeight(380)
  const [cardRef, transition] = useCardTransition<HTMLElement>()
  const meta = METRICS[metric]

  const { cells, hours, days, max } = useMemo(() => {
    const byKey = new Map(rows.map((row) => [`${row.dow}:${row.hour}`, row]))
    const raw = DAYS.flatMap((dow) =>
      HOURS.map((hour) => {
        const row = byKey.get(`${dow}:${hour}`)
        return { dow, hour, requests: row?.requests ?? 0, output: row?.output ?? 0, sessions: row?.sessions ?? 0 }
      }),
    )
    const peak = Math.max(...raw.map((row) => row[metric]))
    const heatCells: HeatCell[] = raw.map((row) => ({
      kind: Kind.cell,
      ...row,
      value: row[metric],
      step: row[metric] > 0 ? Math.max(1, Math.ceil((row[metric] / peak) * SEQUENTIAL_STEPS)) : 0,
    }))
    const total = sum(heatCells.map((heatCell) => heatCell.value))
    const marginal = (kind: Kind, keys: readonly number[], pick: (heatCell: HeatCell) => number): Marginal[] =>
      keys.map((key) => {
        const value = sum(heatCells.filter((heatCell) => pick(heatCell) === key).map((heatCell) => heatCell.value))
        return { kind: kind === Kind.hour ? Kind.hour : Kind.day, key, value, share: total > 0 ? value / total : 0 }
      })
    return {
      cells: heatCells,
      hours: marginal(Kind.hour, HOURS, (heatCell) => heatCell.hour),
      days: marginal(Kind.day, DAYS, (heatCell) => heatCell.dow),
      max: peak,
    }
  }, [rows, metric])

  const takeaway = useMemo(() => {
    const topCell = [...cells].sort((a, b) => b.value - a.value)[0]
    const topDay = [...days].sort((a, b) => b.value - a.value)[0]
    const evening = sum(hours.filter((hour) => hour.key >= 18).map((hour) => hour.share))
    if (!topCell || !topDay) return 'No activity in the period.'
    return (
      `${WEEKDAYS[topDay.key - 1]} has the most ${meta.unit} (${formatPercent(topDay.share)}), and the busiest hour is ` +
      `${WEEKDAYS[topCell.dow - 1]} at ${formatHour(topCell.hour)}. ${formatPercent(evening)} falls after 6 PM.`
    )
  }, [cells, days, hours, meta])

  const insight = useMemo(() => {
    const total = sum(cells.map((heatCell) => heatCell.value))
    if (total === 0) return null
    const night = sum(cells.filter((heatCell) => heatCell.hour < 6).map((heatCell) => heatCell.value)) / total
    const weekend = sum(cells.filter((heatCell) => heatCell.dow >= 6).map((heatCell) => heatCell.value)) / total
    return {
      text: `${formatPercent(night)} of the ${meta.unit} fall between midnight and 6 AM, and ${formatPercent(weekend)} on Saturday and Sunday.`,
    }
  }, [cells, meta])

  const definition = useMemo(() => {
    const xBand = () => scaleBand<number>().domain(HOURS).padding(0.08)
    const yBand = () =>
      scaleBand<number>()
        .domain([...DAYS])
        .padding(0.08)
    const main = defineChart({
      marks: [
        cell(cells, {
          x: 'hour',
          y: 'dow',
          color: 'step',
          inset: 0,
          radius: 3,
          key: (heatCell) => `${heatCell.dow}:${heatCell.hour}`,
        }),
      ],
      scales: {
        x: { scale: xBand(), axis: { ticks: { values: [0, 3, 6, 9, 12, 15, 18, 21], format: formatHour } } },
        y: { scale: yBand(), axis: { ticks: { format: (dow: number) => WEEKDAYS_SHORT[dow - 1] ?? String(dow) } } },
      },
      color: { domain: ALL_STEPS, range: ALL_STEPS.map(sequentialColor) },
      margin: { left: 40, right: 4, top: 4 },
    })
    const top = defineChart({
      marks: [
        barY(hours, {
          x: 'key',
          y: 'value',
          fill: SERIES[0],
          fillOpacity: 0.85,
          radius: { end: 2 },
          key: (hour) => `h${hour.key}`,
        }),
      ],
      scales: {
        x: { scale: xBand(), axis: false },
        y: { scale: scaleLinear, axis: false },
      },
      margin: { left: 40, right: 4, top: 4, bottom: 2 },
    })
    const right = defineChart({
      marks: [
        barX(days, {
          y: 'key',
          x: 'value',
          fill: SERIES[0],
          fillOpacity: 0.85,
          radius: { end: 2 },
          key: (day) => `d${day.key}`,
        }),
      ],
      scales: {
        x: { scale: scaleLinear, axis: false },
        y: { scale: yBand(), axis: false },
      },
      margin: { left: 2, right: 4, top: 4 },
    })
    const composed = composeViews({
      views: { main, top, right },
      layout: grid({
        rows: [
          { id: 'top', size: 64 },
          { id: 'main', grow: 1 },
        ],
        columns: [
          { id: 'main', grow: 1 },
          { id: 'right', size: 88 },
        ],
        gap: 6,
        cells: {
          main: { row: 'main', column: 'main' },
          top: { row: 'top', column: 'main' },
          right: { row: 'main', column: 'right' },
        },
      }),
      links: [shareX('top', 'main'), shareY('right', 'main')],
    })
    return defineChart(composed, {
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const datum = points[0]?.datum
          if (!datum) return { rows: [] }
          if (datum.kind === Kind.cell) {
            return {
              title: `${WEEKDAYS[datum.dow - 1]}, ${formatHour(datum.hour)} to ${formatHour((datum.hour + 1) % 24)}`,
              rows: [
                { label: 'Requests', value: formatCount(datum.requests) },
                { label: 'Output tokens', value: formatCount(datum.output) },
                { label: 'Active sessions', value: formatCount(datum.sessions) },
              ],
            }
          }
          return {
            title:
              datum.kind === Kind.hour
                ? `All days, ${formatHour(datum.key)} to ${formatHour((datum.key + 1) % 24)}`
                : `${WEEKDAYS[datum.key - 1]}, all hours`,
            rows: [
              { label: meta.marginal, value: formatCount(datum.value) },
              { label: 'Share of the week', value: formatPercent(datum.share) },
            ],
          }
        },
      },
    })
  }, [cells, hours, days, meta])

  return (
    <ChartCard
      span={CardSpan.half}
      question="Activity by weekday and hour"
      takeaway={takeaway}
      ref={cardRef}
      insight={insight}
      controls={
        <Segmented
          legend="Color by"
          options={METRIC_OPTIONS}
          value={metric}
          onChange={(next) => transition(() => onMetric(next))}
        />
      }
      legend={
        <ScaleLegend
          label={meta.label}
          colors={ALL_STEPS.slice(1).map(sequentialColor)}
          low="Less"
          high={`${formatCompact(max)} ${meta.unit} in one hour`}
        />
      }
      note={`Interactive sessions only. The bars above and at the side add up each hour and each weekday.${metric === HeatMetric.sessions ? ' For active sessions they add session hours, because one session can be active in many hours.' : ''}`}
      table={
        <DataTable
          caption={`${meta.label} per weekday and hour, in the time zone of the export`}
          rows={cells.filter((heatCell) => heatCell.requests > 0)}
          rowKey={(heatCell) => `${heatCell.dow}:${heatCell.hour}`}
          columns={[
            {
              header: 'Weekday and hour',
              value: (heatCell) => `${WEEKDAYS[heatCell.dow - 1]}, ${formatHour(heatCell.hour)}`,
            },
            { header: 'Requests', align: Align.num, value: (heatCell) => formatCount(heatCell.requests) },
            { header: 'Output tokens', align: Align.num, value: (heatCell) => formatCount(heatCell.output) },
            { header: 'Active sessions', align: Align.num, value: (heatCell) => formatCount(heatCell.sessions) },
          ]}
        />
      }
    >
      <div className="chart-frame">
        <Chart
          definition={definition}
          height={plotHeight}
          ariaLabel={`Heatmap. ${meta.label} per weekday and hour, with totals per hour above and per weekday at the side.`}
        />
      </div>
    </ChartCard>
  )
}
