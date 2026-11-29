import { barY, defineChart, stack } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend } from '../components/Legend'
import { Segmented } from '../components/Segmented'
import { useCardTransition } from '../components/useCardTransition'
import type { ModelMixRow } from '../data'
import {
  formatCompact,
  formatCount,
  formatPercent,
  formatWeek,
  ModelFamily,
  modelFamily,
  modelLabel,
  sum,
} from '../format'
import { ModelMetric } from '../search'
import { modelSeries, OTHER_MODELS } from './models'
import { useChartHeight } from '../../shell/chart/touch'

const METRICS = {
  [ModelMetric.requests]: { label: 'Requests', unit: 'requests', format: formatCount },
  [ModelMetric.output]: { label: 'Output tokens', unit: 'output tokens', format: formatCompact },
  [ModelMetric.cache_read]: { label: 'Cache reads', unit: 'cache-read tokens', format: formatCompact },
} as const satisfies Record<ModelMetric, { label: string; unit: string; format: (value: number) => string }>

const METRIC_OPTIONS = [
  { value: ModelMetric.requests, label: 'Requests' },
  { value: ModelMetric.output, label: 'Output tokens' },
  { value: ModelMetric.cache_read, label: 'Cache reads' },
] as const

/** A model's share must reach this in at least one metric to get its own segment. The rest stack as "Other models". */
const MIN_SHARE = 0.01

interface WeekModel {
  week: string
  series: string
  value: number
  share: number
  /** Raw model ids folded into this segment. */
  models: readonly string[]
  partial: boolean
}

/** "Other models" names the models it holds, so a folded model stays findable. */
function segmentLabel(bar: WeekModel, labelOf: (key: string) => string): string {
  if (bar.series !== OTHER_MODELS) return labelOf(bar.series)
  const names = [...new Set(bar.models.map(modelLabel))]
  return names.length > 0
    ? `${OTHER_MODELS}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and more' : ''}`
    : OTHER_MODELS
}

export function ModelMixCard({
  rows,
  metric,
  onMetric,
}: {
  rows: readonly ModelMixRow[]
  metric: ModelMetric
  onMetric: (metric: ModelMetric) => Promise<unknown>
}) {
  const plotHeight = useChartHeight(360)
  const [cardRef, transition] = useCardTransition<HTMLElement>()
  const meta = METRICS[metric]
  const weeks = useMemo(() => [...new Set(rows.map((row) => row.week))].sort(), [rows])
  /** The series set uses every metric, so it does not change when the metric toggle changes. */
  const series = useMemo(
    () => modelSeries(rows, [ModelMetric.requests, ModelMetric.output, ModelMetric.cache_read], MIN_SHARE),
    [rows],
  )

  const bars = useMemo(() => {
    const weekTotals = new Map<string, number>()
    for (const row of rows) weekTotals.set(row.week, (weekTotals.get(row.week) ?? 0) + row[metric])
    const firstWeek = weeks[0]
    const lastWeek = weeks.at(-1)
    return weeks.flatMap((week) =>
      series.list.map((entry): WeekModel => {
        const members = rows.filter((row) => row.week === week && series.seriesOf(row.model) === entry.key)
        const value = sum(members.map((row) => row[metric]))
        return {
          week,
          series: entry.key,
          value,
          share: value / (weekTotals.get(week) || 1),
          models: members.map((row) => row.model),
          partial: week === firstWeek || week === lastWeek,
        }
      }),
    )
  }, [rows, weeks, series, metric])

  const totals = useMemo(() => {
    const total = sum(rows.map((row) => row[metric]))
    return series.list.map((entry) => {
      const value = sum(rows.filter((row) => series.seriesOf(row.model) === entry.key).map((row) => row[metric]))
      return { ...entry, value, share: total > 0 ? value / total : 0 }
    })
  }, [rows, series, metric])

  const takeaway = useMemo(() => {
    const top = [...totals].sort((a, b) => b.value - a.value)[0]
    if (!top) return 'No requests in the period.'
    const shareIn = (week: string) => bars.find((bar) => bar.week === week && bar.series === top.key)?.share ?? 0
    const firstIndex = weeks.findIndex((week) => shareIn(week) > 0.5)
    const firstWeek = weeks[firstIndex]
    const held = firstIndex >= 0 && weeks.slice(firstIndex).every((week) => shareIn(week) > 0.5)
    const sentence = `${top.label} made ${formatPercent(top.share)} of all ${meta.unit} in the period.`
    if (!firstWeek) return sentence
    return held
      ? `${sentence} It made more than half in every week from the week of ${formatWeek(firstWeek)}.`
      : `${sentence} It first made more than half in the week of ${formatWeek(firstWeek)}.`
  }, [totals, weeks, bars, meta])

  const insight = useMemo(() => {
    const total = sum(rows.map((row) => row[metric]))
    if (total === 0) return null
    const shareOf = (families: readonly ModelFamily[]) =>
      sum(rows.filter((row) => families.includes(modelFamily(row.model))).map((row) => row[metric])) / total
    return {
      text:
        `Opus models made ${formatPercent(shareOf([ModelFamily.opus]))} of ${meta.unit}, and Sonnet and Haiku made ${formatPercent(shareOf([ModelFamily.sonnet, ModelFamily.haiku]))}. ` +
        'Send simple subagent tasks, such as search and file reading, to a smaller model.',
    }
  }, [rows, metric, meta])

  const definition = useMemo(
    () =>
      defineChart({
        marks: [
          barY(bars, {
            x: 'week',
            y: 'value',
            z: 'series',
            color: 'series',
            layout: stack({ order: series.list.map((entry) => entry.key) }),
            stroke: 'var(--surface)',
            strokeWidth: 2,
            maxThickness: 24,
            radius: { end: 4 },
            key: (bar) => `${bar.week}:${bar.series}`,
          }),
        ],
        scales: {
          x: { scale: scaleBand<string>().domain(weeks).padding(0.25), axis: { ticks: { format: formatWeek } } },
          y: {
            scale: scaleLinear,
            nice: true,
            grid: true,
            axis: { label: `${meta.label} per week`, ticks: { format: formatCompact } },
          },
        },
        color: { domain: series.list.map((entry) => entry.key), range: series.list.map((entry) => entry.color) },
        focus: 'group-x',
        tooltip: {
          use: tooltip,
          portal,
          anchor: 'group-center',
          placement: ['right', 'left', 'top', 'bottom'],
          content: (points, context) => {
            const first = points[0]?.datum
            return {
              title: first ? `Week of ${formatWeek(first.week)}${first.partial ? ', can be partial' : ''}` : '',
              rows: points
                .filter((point) => point.datum.value > 0)
                .map((point) => ({
                  label: segmentLabel(point.datum, series.labelOf),
                  value: `${meta.format(point.datum.value)} ${meta.unit}, ${formatPercent(point.datum.share)}`,
                  color: point.color,
                  active: point === context.primaryPoint,
                })),
            }
          },
        },
      }),
    [bars, weeks, series, meta],
  )

  return (
    <ChartCard
      span={CardSpan.half}
      question="Model share per week"
      takeaway={takeaway}
      ref={cardRef}
      insight={insight}
      controls={
        <Segmented
          legend="Measure"
          options={METRIC_OPTIONS}
          value={metric}
          onChange={(next) => transition(() => onMetric(next))}
        />
      }
      legend={<Legend label="Model" items={series.list.map((entry) => ({ label: entry.label, color: entry.color }))} />}
      note={`Requests per Monday week, in your time zone. Each model family has one hue. The darker step is the older of its two newest versions. Older versions, and models under ${formatPercent(MIN_SHARE)} of every measure, stack as ${OTHER_MODELS}. The first and the last week can be partial.`}
      table={
        <DataTable
          caption={`${meta.label} per week and model`}
          rows={bars.filter((bar) => bar.value > 0)}
          rowKey={(bar) => `${bar.week}:${bar.series}`}
          columns={[
            {
              header: 'Week and model',
              value: (bar) =>
                `Week of ${formatWeek(bar.week)}${bar.partial ? ' (can be partial)' : ''}: ${segmentLabel(bar, series.labelOf)}`,
            },
            { header: meta.label, align: Align.num, value: (bar) => formatCount(bar.value) },
            { header: 'Share of the week', align: Align.num, value: (bar) => formatPercent(bar.share) },
          ]}
        />
      }
    >
      <div className="chart-frame">
        <Chart
          definition={definition}
          height={plotHeight}
          ariaLabel={`Stacked bar chart. ${meta.label} per week, stacked by model.`}
        />
      </div>
    </ChartCard>
  )
}
