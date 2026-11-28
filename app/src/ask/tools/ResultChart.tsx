import {
  areaY,
  barX,
  barY,
  cell,
  defineChart,
  dot,
  group,
  lineY,
  link,
  rect,
  stack,
  text,
  type ChartValue,
} from '@tanstack/charts'
import { crosshair } from '@tanstack/charts/crosshair'
import { d3Curve } from '@tanstack/charts/d3/shape'
import { motion } from '@tanstack/charts/motion'
import { sankeyDiagram } from '@tanstack/charts/network/sankey'
import { Chart as StaticChart, type ChartProps } from '@tanstack/charts/react'
import { Chart as RendererChart } from '@tanstack/charts/react/core'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scalePoint } from '@tanstack/charts/scales/point'
import { scaleUtc } from '@tanstack/charts/scales/time'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { scaleLog } from 'd3-scale'
import { curveBumpX, curveLinear } from 'd3-shape'
import { type ReactNode, useMemo } from 'react'
import { BarLayout, ChartKind, type ChartSpec, type ResultColumn } from '../../../shared/contract'
import { Legend, ScaleLegend, SwatchShape } from '../../gallery/components/Legend'
import { formatCompact, formatCount, formatPercent } from '../../gallery/format'
import { NEUTRAL, SERIES, SEQUENTIAL_STEPS, sequentialColor } from '../../gallery/palette'
import { PHONE_TOOLTIP } from '../../shell/chart/QueryChart'
import { useChartHeight } from '../../shell/chart/touch'
import { usePhone } from '../../shell/phone'
import { lonePoints, withGaps } from './time-gaps'
import { columnMeasure, formatCell, isNumericType, isTemporalType, parseTemporal, toNumber } from './values'

/** Series past the 8 categorical slots share the neutral gray (dataviz rule: never generate a 9th hue). */
const OTHER_SERIES = 'Other series'
const SINGLE_SERIES = ''
const utcDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const utcDateTime = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
})
const utcLong = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
/** Measured data: straight segments between the points, never a smoothed curve. */
const STRAIGHT = d3Curve(curveLinear)
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
/** Desktop plot height of a line, area, scatter, histogram or time bar chart (px). {@link useChartHeight} gives the phone height. A horizontal bar chart grows with its categories instead. */
const CHART_HEIGHT = 300
/** Most empty slots that a time bar chart adds. A wider range keeps only the slots with data. */
const MAX_TIME_SLOTS = 400
const MAX_ANIMATED_ROWS = 800

const dashboardMotion = motion({
  initial: 'always',
  transition: { type: 'tween', duration: 420, easing: 'ease-out' },
})

function AnimatedChart<TDatum, TX extends ChartValue = ChartValue, TY extends ChartValue = ChartValue>(
  props: Pick<ChartProps<TDatum, TX, TY>, 'definition' | 'height' | 'ariaLabel'>,
) {
  return <RendererChart {...props} renderer={dashboardMotion} />
}

/** How the x column is encoded. */
const XEncoding = {
  Category: 'category',
  Number: 'number',
  Time: 'time',
} as const
type XEncoding = (typeof XEncoding)[keyof typeof XEncoding]

interface Datum {
  key: string
  /** The x value as a number: epoch milliseconds for time columns. Unused for categories. */
  xn: number
  /** The x value as text: the category, or the tooltip title for time and number axes. */
  xLabel: string
  y: number
  series: string
}

interface Prepared {
  data: Datum[]
  encoding: XEncoding
  categories: string[]
  series: { name: string; color: string }[]
  /** True when every x value falls on midnight UTC, so ticks show days only. */
  dayTicks: boolean
  /** Bar slots of a time x axis: every day (or hour) from the first to the last value, also the ones without rows, so a gap shows as an empty slot. */
  timeSlots: string[]
}

/** Every day or hour label from the first to the last time value, or `null` when the values do not sit on a day or hour grid. */
function fillTimeSlots(times: readonly number[]): string[] | null {
  if (times.length === 0) return null
  const step = times.every((time) => time % DAY_MS === 0)
    ? DAY_MS
    : times.every((time) => time % HOUR_MS === 0)
      ? HOUR_MS
      : 0
  if (!step) return null
  const first = Math.min(...times)
  const last = Math.max(...times)
  if ((last - first) / step + 1 > MAX_TIME_SLOTS) return null
  const slots: string[] = []
  for (let time = first; time <= last; time += step) slots.push(utcLong.format(new Date(time)))
  return slots
}

function prepare(
  spec: ChartSpec,
  columns: readonly ResultColumn[],
  rows: readonly Record<string, unknown>[],
): Prepared {
  const xType = columns.find((column) => column.name === spec.x)?.type ?? ''
  const encoding: XEncoding = isTemporalType(xType)
    ? XEncoding.Time
    : isNumericType(xType) && spec.kind !== ChartKind.Bar
      ? XEncoding.Number
      : XEncoding.Category
  const totals = new Map<string, number>()
  const data = rows.flatMap((row, index): Datum[] => {
    const y = toNumber(row[spec.y])
    if (y === null || (spec.logY && y <= 0)) return []
    const series = spec.series ? formatCell(row[spec.series]) : SINGLE_SERIES
    const raw = row[spec.x]
    const date = encoding === XEncoding.Time ? parseTemporal(raw) : null
    const xn =
      encoding === XEncoding.Time ? (date?.getTime() ?? null) : encoding === XEncoding.Number ? toNumber(raw) : index
    if (xn === null || (spec.logX && encoding === XEncoding.Number && xn <= 0)) return []
    totals.set(series, (totals.get(series) ?? 0) + y)
    return [{ key: `${index}`, xn, xLabel: date ? utcLong.format(date) : formatCell(raw), y, series }]
  })
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  const named = new Set(ranked.slice(0, SERIES.length))
  const folded = data.map((datum) => (named.has(datum.series) ? datum : { ...datum, series: OTHER_SERIES }))
  const series = [...named].map((name, index) => ({ name, color: SERIES[index] ?? NEUTRAL }))
  if (ranked.length > SERIES.length) series.push({ name: OTHER_SERIES, color: NEUTRAL })
  const categories = [...new Set(folded.map((datum) => datum.xLabel))]
  // Keep one group per category and series. In particular, folded series must not draw on top of each other.
  const grouped = spec.kind === ChartKind.Bar && spec.barLayout === BarLayout.Grouped ? mergeBarGroups(folded) : folded
  return {
    data: grouped,
    encoding,
    categories,
    series,
    dayTicks: encoding === XEncoding.Time && folded.every((datum) => datum.xn % DAY_MS === 0),
    timeSlots:
      encoding === XEncoding.Time ? (fillTimeSlots(folded.map((datum) => datum.xn)) ?? categories) : categories,
  }
}

function mergeBarGroups(rows: Datum[]): Datum[] {
  const groups = new Map<string, Datum>()
  for (const row of rows) {
    const key = JSON.stringify([row.xLabel, row.series])
    const previous = groups.get(key)
    groups.set(key, previous ? { ...previous, y: previous.y + row.y } : row)
  }
  return [...groups.values()]
}

const valueRows = (
  points: readonly { datum: Datum; color?: string | undefined }[],
  label: string,
  format: (value: number) => string,
) =>
  points.map((point) => ({
    label: point.datum.series || label,
    value: format(point.datum.y),
    ...(point.color ? { color: point.color } : {}),
  }))

const DESKTOP_TOOLTIP = { use: tooltip, portal, placement: ['top', 'right', 'left', 'bottom'] } as const
/** The readout options: on a phone above the plot, as in {@link PHONE_TOOLTIP}, so the finger on the plot does not cover it. */
const tooltipFor = (phone: boolean) => (phone ? PHONE_TOOLTIP : DESKTOP_TOOLTIP)

interface ChartElementOptions {
  spec: ChartSpec
  prepared: Prepared
  width: number
  height: number
  ariaLabel: string
  phone: boolean
  animate: boolean
  gapStepMs?: number | undefined
}

/** One `<Chart>` per kind. Each branch builds its own definition, so TanStack Charts infers one datum type per chart. */
function useChartElement({
  spec,
  prepared,
  width,
  height,
  ariaLabel,
  phone,
  animate,
  gapStepMs,
}: ChartElementOptions): ReactNode {
  return useMemo(() => {
    if (spec.kind === ChartKind.Heatmap || spec.kind === ChartKind.Sankey || prepared.data.length === 0) return null
    const Chart = animate ? AnimatedChart : StaticChart
    const TOOLTIP = tooltipFor(phone)
    const { data, encoding, categories, series, dayTicks, timeSlots } = prepared
    const multi = isMulti(prepared)
    const yMeasure = columnMeasure(
      spec.y,
      data.map((datum) => datum.y),
    )
    const xLabel = columnMeasure(spec.x).label
    const exact = yMeasure.percent ? formatPercent : formatCount
    const color = { domain: series.map((entry) => entry.name), range: series.map((entry) => entry.color) }
    const fill = multi ? { color: 'series' as const } : { fill: SERIES[0] }
    const positive = data.map((datum) => datum.y).filter((value) => value > 0)
    const logDomain = (values: readonly number[]) => [Math.min(...values, 1), Math.max(...values, 10)]
    const yScale = spec.logY
      ? {
          scale: scaleLog().domain(logDomain(positive)).nice(),
          grid: true,
          axis: { label: `${yMeasure.label}, log scale`, ticks: { format: yMeasure.format } },
        }
      : {
          scale: scaleLinear,
          nice: true,
          grid: true,
          axis: { label: yMeasure.label, ticks: { format: yMeasure.format } },
        }
    const props = { height, ariaLabel }
    const groupTooltip = {
      ...(phone ? PHONE_TOOLTIP : { ...DESKTOP_TOOLTIP, anchor: 'group-center' as const }),
      content: (points: readonly { datum: Datum; color?: string | undefined }[]) => ({
        title: points[0]?.datum.xLabel ?? '',
        rows: valueRows(points, yMeasure.label, exact),
      }),
    } as const

    const barLayout = spec.barLayout === BarLayout.Grouped ? group({ padding: 0.16 }) : stack()

    if (spec.kind === ChartKind.Bar && encoding === XEncoding.Time) {
      return (
        <Chart
          {...props}
          definition={defineChart({
            marks: [
              barY(data, {
                x: 'xLabel',
                y: 'y',
                z: 'series',
                ...fill,
                layout: barLayout,
                stroke: 'var(--surface)',
                strokeWidth: multi ? 2 : 0,
                maxThickness: 36,
                radius: { end: 4 },
                key: 'key',
              }),
            ],
            scales: {
              x: {
                scale: scaleBand<string>().domain(timeSlots).padding(0.2),
                axis: { ticks: { format: (label: string) => label.replace(/, \d{4}.*$/, '') } },
              },
              y: yScale,
            },
            ...(multi ? { color } : {}),
            focus: 'group-x',
            tooltip: groupTooltip,
          })}
        />
      )
    }
    if (spec.kind === ChartKind.Bar) {
      return (
        <Chart
          {...props}
          definition={defineChart({
            marks: [
              barX(data, {
                y: 'xLabel',
                x: 'y',
                z: 'series',
                ...fill,
                layout: barLayout,
                stroke: 'var(--surface)',
                strokeWidth: multi ? 2 : 0,
                maxThickness: 22,
                radius: { end: 4 },
                key: 'key',
              }),
            ],
            scales: {
              y: {
                scale: scaleBand<string>().domain(categories).padding(0.28),
                axis: { ticks: { format: (label: string) => (label.length > 22 ? `${label.slice(0, 21)}…` : label) } },
              },
              x: { ...yScale, axis: { ...yScale.axis } },
            },
            ...(multi ? { color } : {}),
            margin: { left: width < 480 ? 96 : 140 },
            focus: 'group-y',
            tooltip: groupTooltip,
          })}
        />
      )
    }
    if (spec.kind === ChartKind.Histogram) {
      const bins = [...data].sort((a, b) => a.xn - b.xn)
      return (
        <Chart
          {...props}
          definition={defineChart({
            marks: [barY(bins, { x: 'xLabel', y: 'y', fill: SERIES[0], radius: { end: 3 }, key: 'key' })],
            scales: {
              x: {
                scale: scaleBand<string>()
                  .domain([...new Set(bins.map((datum) => datum.xLabel))])
                  .padding(0.06),
                axis: { label: xLabel },
              },
              y: yScale,
            },
            tooltip: {
              ...TOOLTIP,
              content: (points) => ({
                title: `${xLabel} ${points[0]?.datum.xLabel ?? ''}`,
                rows: valueRows(points, yMeasure.label, exact),
              }),
            },
          })}
        />
      )
    }
    if (encoding === XEncoding.Category) {
      const xScale = { scale: scalePoint<string>().domain(categories).padding(0.3), axis: { label: xLabel } }
      const marks =
        spec.kind === ChartKind.Scatter
          ? [
              dot(data, {
                x: 'xLabel',
                y: 'y',
                r: 4,
                ...fill,
                fillOpacity: 0.8,
                stroke: 'var(--surface)',
                strokeWidth: 1.5,
                key: 'key',
              }),
            ]
          : spec.kind === ChartKind.Area
            ? [
                areaY(data, {
                  x: 'xLabel',
                  y: 'y',
                  z: 'series',
                  ...fill,
                  layout: stack(),
                  fillOpacity: 0.82,
                  stroke: 'var(--surface)',
                  strokeWidth: 1,
                  curve: STRAIGHT,
                  key: 'key',
                }),
                crosshair({ x: true, y: false }),
              ]
            : [
                lineY(data, {
                  x: 'xLabel',
                  y: 'y',
                  z: 'series',
                  ...(multi ? { color: 'series' as const } : { stroke: SERIES[0] }),
                  strokeWidth: 2,
                  curve: STRAIGHT,
                  key: 'key',
                }),
                crosshair({ x: true, y: false }),
              ]
      return (
        <Chart
          {...props}
          definition={defineChart({
            marks,
            scales: { x: xScale, y: yScale },
            ...(multi ? { color } : {}),
            focus: 'group-x',
            maxFocusDistance: Number.POSITIVE_INFINITY,
            tooltip: groupTooltip,
          })}
        />
      )
    }
    const sorted = [...data].sort((a, b) => a.xn - b.xn)
    const marks =
      spec.kind === ChartKind.Scatter
        ? [
            dot(sorted, {
              x: 'xn',
              y: 'y',
              r: 4,
              ...fill,
              fillOpacity: 0.8,
              stroke: 'var(--surface)',
              strokeWidth: 1.5,
              key: 'key',
            }),
          ]
        : spec.kind === ChartKind.Area
          ? [
              areaY(sorted, {
                x: 'xn',
                y: 'y',
                z: 'series',
                ...fill,
                layout: stack(),
                fillOpacity: 0.82,
                stroke: 'var(--surface)',
                strokeWidth: 1,
                curve: STRAIGHT,
                key: 'key',
              }),
              crosshair({ x: true, y: false }),
            ]
          : [
              lineY(sorted, {
                x: 'xn',
                y: 'y',
                z: 'series',
                ...(multi ? { color: 'series' as const } : { stroke: SERIES[0] }),
                strokeWidth: 2,
                curve: STRAIGHT,
                key: 'key',
              }),
              crosshair({ x: true, y: false }),
            ]
    const shared = {
      ...(multi ? { color } : {}),
      ...(spec.kind === ChartKind.Scatter
        ? {}
        : { focus: 'group-x' as const, maxFocusDistance: Number.POSITIVE_INFINITY }),
      tooltip: spec.kind === ChartKind.Scatter ? { ...TOOLTIP, content: groupTooltip.content } : groupTooltip,
    }
    if (encoding === XEncoding.Time) {
      const gapped = gapStepMs && spec.kind !== ChartKind.Scatter ? withGaps(sorted, gapStepMs) : sorted
      const timed = gapped.map((datum) => ({ ...datum, at: new Date(datum.xn) }))
      /**
       * A point between two gaps draws no line segment, so it shows as a dot.
       */
      const lone = spec.kind === ChartKind.Line && gapped !== sorted ? lonePoints(timed) : []
      const timeMarks =
        spec.kind === ChartKind.Scatter
          ? [
              dot(timed, {
                x: 'at',
                y: 'y',
                r: 4,
                ...fill,
                fillOpacity: 0.8,
                stroke: 'var(--surface)',
                strokeWidth: 1.5,
                key: 'key',
              }),
            ]
          : spec.kind === ChartKind.Area
            ? [
                areaY(timed, {
                  x: 'at',
                  y: 'y',
                  z: 'series',
                  ...fill,
                  layout: stack(),
                  fillOpacity: 0.82,
                  stroke: 'var(--surface)',
                  strokeWidth: 1,
                  curve: STRAIGHT,
                  key: 'key',
                }),
                crosshair({ x: true, y: false }),
              ]
            : [
                lineY(timed, {
                  x: 'at',
                  y: 'y',
                  z: 'series',
                  ...(multi ? { color: 'series' as const } : { stroke: SERIES[0] }),
                  strokeWidth: 2,
                  curve: STRAIGHT,
                  key: 'key',
                }),
                ...(lone.length ? [dot(lone, { x: 'at', y: 'y', r: 3, ...fill, key: 'key' })] : []),
                crosshair({ x: true, y: false }),
              ]
      const timeScale = {
        scale: scaleUtc,
        axis: { ticks: { format: (value: Date) => (dayTicks ? utcDay : utcDateTime).format(value) } },
      }
      return (
        <Chart
          {...props}
          definition={defineChart({ marks: timeMarks, scales: { x: timeScale, y: yScale }, ...shared })}
        />
      )
    }
    const numberScale = spec.logX
      ? {
          scale: scaleLog().domain(logDomain(sorted.map((datum) => datum.xn).filter((value) => value > 0))),
          axis: { label: `${xLabel}, log scale`, ticks: { format: formatCompact } },
        }
      : { scale: scaleLinear, nice: true, axis: { label: xLabel, ticks: { format: formatCompact } } }
    return <Chart {...props} definition={defineChart({ marks, scales: { x: numberScale, y: yScale }, ...shared })} />
  }, [spec, prepared, width, height, ariaLabel, phone, animate, gapStepMs])
}

const isMulti = (prepared: Prepared) =>
  prepared.series.length > 1 || (prepared.series[0]?.name ?? SINGLE_SERIES) !== SINGLE_SERIES

interface HeatCell {
  key: string
  x: string
  y: string
  value: number
  step: number
}

const ALL_STEPS = Array.from({ length: SEQUENTIAL_STEPS + 1 }, (_, step) => step)

interface NetworkChartProps {
  spec: ChartSpec
  rows: readonly Record<string, unknown>[]
  animate: boolean
  emptyFallback: ReactNode
}

/** Heatmap: x and y are categories; the color is the `series` column, or the row count when `series` is not set. */
function HeatmapChart({ spec, rows, animate, emptyFallback }: NetworkChartProps) {
  const phone = usePhone()
  const { cells, xs, ys, max } = useMemo(() => {
    const sums = new Map<string, HeatCell>()
    for (const row of rows) {
      const x = formatCell(row[spec.x])
      const y = formatCell(row[spec.y])
      const value = spec.series ? toNumber(row[spec.series]) : 1
      if (value === null) continue
      const key = `${x}\u0000${y}`
      const current = sums.get(key)
      sums.set(key, { key, x, y, value: (current?.value ?? 0) + value, step: 0 })
    }
    const peak = Math.max(0, ...[...sums.values()].map((heatCell) => heatCell.value))
    const list = [...sums.values()].map((heatCell) => ({
      ...heatCell,
      step: heatCell.value > 0 && peak > 0 ? Math.max(1, Math.ceil((heatCell.value / peak) * SEQUENTIAL_STEPS)) : 0,
    }))
    return {
      cells: list,
      xs: [...new Set(list.map((heatCell) => heatCell.x))],
      ys: [...new Set(list.map((heatCell) => heatCell.y))],
      max: peak,
    }
  }, [spec, rows])
  const definition = useMemo(
    () =>
      defineChart({
        marks: [cell(cells, { x: 'x', y: 'y', color: 'step', inset: 0, radius: 3, key: 'key' })],
        scales: {
          x: { scale: scaleBand<string>().domain(xs).padding(0.08), axis: { label: columnMeasure(spec.x).label } },
          y: { scale: scaleBand<string>().domain(ys).padding(0.08), axis: { label: columnMeasure(spec.y).label } },
        },
        color: { domain: ALL_STEPS, range: ALL_STEPS.map(sequentialColor) },
        tooltip: {
          ...tooltipFor(phone),
          content: (points) => ({
            title: `${points[0]?.datum.x ?? ''}, ${points[0]?.datum.y ?? ''}`,
            rows: [
              {
                label: spec.series ? columnMeasure(spec.series).label : 'Rows',
                value: formatCount(points[0]?.datum.value ?? 0),
              },
            ],
          }),
        },
      }),
    [cells, xs, ys, spec, phone],
  )
  if (cells.length === 0) return emptyFallback
  const Chart = animate ? AnimatedChart : StaticChart
  return (
    <>
      <ScaleLegend
        label={spec.series ? columnMeasure(spec.series).label : 'Rows'}
        colors={ALL_STEPS.slice(1).map(sequentialColor)}
        low="Less"
        high={formatCompact(max)}
      />
      <div className="chart-frame">
        <Chart
          definition={definition}
          height={Math.min(520, Math.max(220, ys.length * 30 + 70))}
          ariaLabel={`Heatmap of ${spec.series ?? 'rows'} by ${spec.x} and ${spec.y}.`}
        />
      </div>
    </>
  )
}

interface FlowNode {
  id: string
  label: string
}

/** Sankey: `x` is the source column, `y` the target column, and `series` the value column (each row counts 1 without it). */
function SankeyChart({ spec, rows, animate, emptyFallback }: NetworkChartProps) {
  const phone = usePhone()
  const graph = useMemo(() => {
    const links = new Map<string, { source: string; target: string; value: number }>()
    for (const row of rows) {
      const source = `s:${formatCell(row[spec.x])}`
      const target = `t:${formatCell(row[spec.y])}`
      const value = spec.series ? (toNumber(row[spec.series]) ?? 0) : 1
      const key = `${source}>${target}`
      links.set(key, { source, target, value: (links.get(key)?.value ?? 0) + value })
    }
    const list = [...links.values()].filter((flow) => flow.value > 0)
    const ids = [...new Set(list.flatMap((flow) => [flow.source, flow.target]))]
    const nodes: FlowNode[] = ids.map((id) => ({ id, label: id.slice(2) }))
    return { nodes, links: list }
  }, [spec, rows])
  const definition = useMemo(
    () =>
      defineChart(
        {
          chart: ({ width }) => ({
            marks: [
              sankeyDiagram({
                nodes: graph.nodes,
                links: graph.links,
                nodeKey: 'id',
                source: 'source',
                target: 'target',
                value: 'value',
                align: 'justify',
                nodeWidth: 12,
                nodePadding: width < 640 ? 10 : 14,
                inset: { top: 8, bottom: 8, left: 4, right: 4 },
                marks: ({ nodes, links }) =>
                  [
                    link(links, {
                      x1: 'x1',
                      y1: 'y1',
                      x2: 'x2',
                      y2: 'y2',
                      key: 'key',
                      stroke: SERIES[0],
                      strokeOpacity: 0.32,
                      strokeWidth: (flow) => Math.max(1, flow.width),
                      lineCap: 'butt',
                      curve: d3Curve(curveBumpX),
                    }),
                    rect(nodes, {
                      x1: 'x0',
                      x2: 'x1',
                      y1: 'y0',
                      y2: 'y1',
                      key: 'key',
                      fill: NEUTRAL,
                      inset: 0,
                      radius: 2,
                    }),
                    text(nodes, {
                      x: (node) => (node.data.id.startsWith('t:') ? node.x0 - 6 : node.x1 + 6),
                      y: 'y',
                      text: (node) => `${node.data.label} ${formatCompact(node.value)}`,
                      anchor: (node) => (node.data.id.startsWith('t:') ? 'end' : 'start'),
                      fill: 'currentColor',
                      fontSize: 12,
                      fontWeight: 600,
                      key: 'key',
                    }),
                  ] as const,
              }),
            ],
            scales: { x: null, y: null },
            guides: false,
            margin: 0,
          }),
        },
        {
          tooltip: {
            ...tooltipFor(phone),
            content: (points) => {
              const datum = points[0]?.datum
              if (!datum) return { rows: [] }
              if (datum.kind === 'link')
                return {
                  title: `${datum.data.source.slice(2)} to ${datum.data.target.slice(2)}`,
                  rows: [
                    { label: spec.series ? columnMeasure(spec.series).label : 'Rows', value: formatCount(datum.value) },
                  ],
                }
              return {
                title: datum.data.label,
                rows: [
                  { label: spec.series ? columnMeasure(spec.series).label : 'Rows', value: formatCount(datum.value) },
                ],
              }
            },
          },
        },
      ),
    [graph, spec, phone],
  )
  if (graph.links.length === 0) return emptyFallback
  const Chart = animate ? AnimatedChart : StaticChart
  return (
    <div className="chart-frame">
      <Chart
        definition={definition}
        height={Math.min(560, Math.max(260, graph.nodes.length * 26))}
        ariaLabel={`Sankey diagram from ${spec.x} to ${spec.y}.`}
      />
    </div>
  )
}

interface ResultChartProps {
  spec: ChartSpec
  columns: readonly ResultColumn[]
  rows: readonly Record<string, unknown>[]
  width: number
  /** The title of the card or panel around the chart. The chart title is drawn only when it says something else. */
  context?: string | undefined
  animate?: boolean
  emptyFallback?: ReactNode
  /**
   * The bucket step of a time line or area chart, in milliseconds: a series that skips a bucket breaks its line there (`time-gaps.ts`). Absent: the line joins every point.
   */
  gapStepMs?: number | undefined
}

/**
 * Chart of one `run_query` result, drawn from a server-validated {@link ChartSpec}.
 * - Colors, legend and number formats come from the gallery (`src/gallery/palette.ts`, `format.ts`), so Ask charts match the gallery.
 * - Bar charts over categories draw horizontal bars: long labels such as project names stay readable at 360 px.
 * - `spec.title` is the chart title, above the plot. Axis labels are column names in words with units ({@link columnMeasure}).
 * - Touch: a tap on the plot shows the readout (TanStack Charts focuses on `pointerdown`). On a phone it sits above the plot ({@link tooltipFor}). A sideways drag moves it, and the readout lets taps through: both rules are in `styles.css` (`.ts-chart-host`, `.ts-chart-tooltip`). No `onSelect`, so `useTapToConfirm` (`shell/chart/touch.ts`) is not needed.
 */
export function ResultChart({
  spec,
  columns,
  rows,
  width,
  context,
  animate = false,
  emptyFallback = <p>No values to plot.</p>,
  gapStepMs,
}: ResultChartProps) {
  const useMotion = animate && rows.length <= MAX_ANIMATED_ROWS
  const prepared = useMemo(() => prepare(spec, columns, rows), [spec, columns, rows])
  const horizontal = spec.kind === ChartKind.Bar && prepared.encoding !== XEncoding.Time
  const plotHeight = useChartHeight(CHART_HEIGHT)
  const height = horizontal ? Math.min(560, Math.max(180, prepared.categories.length * 34 + 56)) : plotHeight
  const kindLabel =
    spec.kind === ChartKind.Bar && spec.series ? `${spec.barLayout ?? BarLayout.Stacked} bar` : spec.kind
  const ariaLabel =
    spec.title ??
    `${kindLabel} chart of ${columnMeasure(spec.y).label} by ${columnMeasure(spec.x).label}${spec.series ? `, one series per ${columnMeasure(spec.series).label}` : ''}.`
  const phone = usePhone()
  const element = useChartElement({ spec, prepared, width, height, ariaLabel, phone, animate: useMotion, gapStepMs })
  const title =
    spec.title && spec.title.trim().toLowerCase() !== context?.trim().toLowerCase() ? (
      <p className="result-chart-title">{spec.title}</p>
    ) : null
  if (spec.kind === ChartKind.Heatmap)
    return (
      <>
        {title}
        <HeatmapChart spec={spec} rows={rows} animate={useMotion} emptyFallback={emptyFallback} />
      </>
    )
  if (spec.kind === ChartKind.Sankey)
    return (
      <>
        {title}
        <SankeyChart spec={spec} rows={rows} animate={useMotion} emptyFallback={emptyFallback} />
      </>
    )
  if (!element) return emptyFallback
  const multi = isMulti(prepared)
  const shape =
    spec.kind === ChartKind.Line
      ? SwatchShape.line
      : spec.kind === ChartKind.Scatter
        ? SwatchShape.dot
        : SwatchShape.box
  return (
    <>
      {title}
      {multi ? (
        <Legend
          label={spec.series ? columnMeasure(spec.series).label : 'Series'}
          items={prepared.series.map((entry) => ({ label: entry.name || '(empty)', color: entry.color, shape }))}
        />
      ) : null}
      <div className="chart-frame">{element}</div>
    </>
  )
}
