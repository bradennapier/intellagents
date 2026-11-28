import './chart.css'
import { areaY, barX, barY, defineChart, lineY, stack } from '@tanstack/charts'
import { crosshair } from '@tanstack/charts/crosshair'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scalePoint } from '@tanstack/charts/scales/point'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { type ReactNode, useId, useMemo, useState } from 'react'
import { formatValue } from '../../data/format'
import { label } from '../../data/labels'
import { Legend, SwatchShape } from '../../gallery/components/Legend'
import { useElementWidth } from '../../gallery/components/useElementWidth'
import type { TableResult } from '../table/ResultTable'
import { usePhone } from '../phone'
import { type TapToConfirm, useChartHeight, useTapToConfirm } from './touch'
import {
  buildChartModel,
  ChartForm,
  readoutLabel,
  shortLabel,
  timeTicks,
  type ChartDatum,
  type ChartHint,
  type ChartModel,
  type ChartModelOptions,
} from './chart-model'

/** What a click on a bar or point reports (the old `onPick`). */
export interface ChartPick {
  /** The x label of the bar or point, as the axis shows it. An empty key reads as `emptyKeyLabel` gives it ("None" or "No project"). */
  label: string
  /** The result rows behind that label. */
  rows: readonly Readonly<Record<string, unknown>>[]
  /** The series of the clicked segment, when the chart has more than one series and they are not the token parts. */
  series: string | null
}

export interface QueryChartProps extends ChartModelOptions {
  result: TableResult
  hint: ChartHint
  /** Names the `key2` series column in the accessible name. */
  seriesGroup?: string | null
  /** Called when "Chart shows" picks another y column, for example to write `?m=`. */
  onMetric?: (metric: string) => void
  /** Pixel height on the desktop. Default: 300, or 26 px per ranked bar. On a phone every form but ranked bars is 220 px ({@link useChartHeight}). */
  height?: number | null
  /** Shows the "Chart shows" select when the hint has more than one y column. */
  showSelect?: boolean
  /** Opens the "why" panel for a bar or point (`useExplain`). */
  onPick?: (pick: ChartPick) => void
  /** `zero: false` lets a line of shares near 100% use the space; `max` caps the value axis. */
  axis?: { zero?: boolean; max?: number }
}

const TOOLTIP = { use: tooltip, portal, anchor: 'group-center', placement: ['right', 'left', 'top', 'bottom'] } as const
/** Line and area readouts hang from the top of the plot beside the crosshair, so they never cover the x labels or the legend above the chart. */
const TIME_TOOLTIP = {
  use: tooltip,
  portal,
  anchor: { x: 'group-center', y: 'plot-top' },
  placement: ['bottom-right', 'bottom-left'],
  offset: 12,
} as const
/** On a phone every readout sits above the plot, so the finger on the plot does not cover it. Below the plot when there is no room above. */
export const PHONE_TOOLTIP = {
  use: tooltip,
  portal,
  anchor: { x: 'group-center', y: 'plot-top' },
  placement: ['top', 'bottom'],
  offset: 8,
} as const
/** Grid lines one step off the surface: hairline, solid, recessive (dataviz marks spec). */
const GRID = { stroke: 'var(--border)', strokeWidth: 1 } as const
/** Pixels per time tick label: "Oct 20" plus a gap, so two labels never touch. */
const TIME_TICK_PX = 72
/** Characters of a ranked bar label on a phone: about 105 px at the 12 px axis text, so the label fits its 120 px column. The readout shows the full name. */
const PHONE_BAR_LABEL = 16

/** One `<Chart>` for a model. Each form builds its own definition, so TanStack Charts infers one datum type per chart. */
function ModelChart({
  model,
  height,
  width,
  ariaLabel,
  axis,
  onPick,
  tap,
  phone,
}: {
  model: ChartModel
  height: number
  width: number
  ariaLabel: string
  axis: QueryChartProps['axis']
  onPick?: ((pick: ChartPick) => void) | undefined
  tap: TapToConfirm
  phone: boolean
}) {
  return useMemo(() => {
    const select = (point: { key: string; datum: ChartDatum } | null) => {
      const datum = point?.datum
      if (!point || !datum || !onPick || !tap.shouldAct(point.key)) return
      onPick({
        label: datum.x,
        rows: model.rowsOf.get(datum.x) ?? [],
        series: model.series.length > 1 && !model.parts ? datum.series : null,
      })
    }
    const props = { width, height, ariaLabel, ...(onPick ? { onSelect: select } : {}) }
    const multi = model.series.length > 1
    const color = { domain: model.series.map((entry) => entry.name), range: model.series.map((entry) => entry.color) }
    const paint = multi ? { color: 'series' as const } : { fill: model.series[0]?.color ?? 'currentColor' }
    const format = (value: number) => formatValue(value, model.valueKind)
    const withUnit = (value: number) => (model.unit ? `${format(value)} ${model.unit}` : format(value))
    const values = model.data.map((datum) => datum.value)
    const domain =
      axis?.zero === false || axis?.max !== undefined
        ? [axis?.zero === false ? Math.min(...values) : 0, axis?.max ?? Math.max(...values)]
        : null
    const unitTitle = model.unit ? model.unit.charAt(0).toUpperCase() + model.unit.slice(1) : undefined
    const valueScale = {
      scale: domain ? scaleLinear().domain(domain) : scaleLinear,
      nice: !domain,
      grid: GRID,
      axis: { ticks: { format }, ...(unitTitle ? { label: unitTitle } : {}) },
    }
    const content = (points: readonly { datum: ChartDatum; color?: string | undefined }[]) => ({
      title: readoutLabel(points[0]?.datum.x ?? ''),
      rows: points.map((point) => ({
        label: point.datum.series,
        value: withUnit(point.datum.value),
        ...(point.color ? { color: point.color } : {}),
      })),
    })
    const shared = { ...(multi ? { color } : {}), tooltip: { ...(phone ? PHONE_TOOLTIP : TOOLTIP), content } }
    const time = timeTicks(model.labels, Math.floor(width / TIME_TICK_PX))
    const categoryTicks = time
      ? { values: time.values, format: time.format }
      : { format: (text: string) => shortLabel(text, 60) }
    const key = (datum: ChartDatum) => datum.key
    if (model.kind === ChartForm.HBar) {
      const definition = defineChart({
        marks: [
          barX(model.data, {
            y: 'x',
            x: 'value',
            z: 'series',
            ...paint,
            layout: stack({ order: color.domain }),
            stroke: 'var(--surface)',
            strokeWidth: multi ? 2 : 0,
            maxThickness: 22,
            radius: { end: 4 },
            key,
          }),
        ],
        scales: {
          y: {
            scale: scaleBand<string>().domain(model.labels).padding(0.28),
            axis: { ticks: { format: (text: string) => shortLabel(text, phone ? PHONE_BAR_LABEL : 26) } },
          },
          x: valueScale,
        },
        margin: { left: phone ? 120 : width < 480 ? 104 : 168 },
        focus: 'group-y',
        ...shared,
      })
      return <Chart {...props} definition={definition} />
    }
    if (model.kind === ChartForm.Bar) {
      const definition = defineChart({
        marks: [
          barY(model.data, {
            x: 'x',
            y: 'value',
            z: 'series',
            ...paint,
            layout: stack({ order: color.domain }),
            stroke: 'var(--surface)',
            strokeWidth: multi ? 2 : 0,
            maxThickness: 24,
            radius: { end: 4 },
            key,
          }),
        ],
        scales: {
          x: { scale: scaleBand<string>().domain(model.labels).padding(0.2), axis: { ticks: categoryTicks } },
          y: valueScale,
        },
        focus: 'group-x',
        ...shared,
      })
      return <Chart {...props} definition={definition} />
    }
    const xScale = { scale: scalePoint<string>().domain(model.labels).padding(0.1), axis: { ticks: categoryTicks } }
    const marks =
      model.kind === ChartForm.Area
        ? [
            areaY(model.data, {
              x: 'x',
              y: 'value',
              z: 'series',
              ...paint,
              layout: stack({ order: color.domain }),
              fillOpacity: 0.78,
              stroke: 'var(--surface)',
              strokeWidth: 1,
              key,
            }),
            crosshair({ x: true, y: false }),
          ]
        : [
            lineY(model.data, {
              x: 'x',
              y: 'value',
              z: 'series',
              ...(multi ? { color: 'series' as const } : { stroke: model.series[0]?.color ?? 'currentColor' }),
              strokeWidth: 2,
              key,
            }),
            crosshair({ x: true, y: false }),
          ]
    const definition = defineChart({
      marks,
      scales: { x: xScale, y: valueScale },
      focus: 'group-x',
      maxFocusDistance: Number.POSITIVE_INFINITY,
      ...shared,
      tooltip: { ...(phone ? PHONE_TOOLTIP : TIME_TOOLTIP), content },
    })
    return <Chart {...props} definition={definition} />
  }, [model, width, height, ariaLabel, axis, onPick, tap, phone])
}

/**
 * A chart of a query result on TanStack Charts: a port of the old `chartCard` (`explorer/public/chart.js`).
 * - Forms: columns, ranked bars, lines and stacked areas, from the query's `@chart` hint ({@link ChartHint}).
 * - Pivot rules live in {@link buildChartModel}: token parts in their fixed colors, series past 8 fold into "Other", ranked bars keep 20.
 * - The width is debounced (`useElementWidth`), so a dock change or a window resize redraws once.
 * - A table with the same data belongs under the chart; the accessible name says so.
 * - Touch: a tap or a sideways drag shows the readout. With `onPick`, a second tap on the same mark picks it ({@link useTapToConfirm}).
 */
export function QueryChart({
  result,
  hint,
  group = null,
  seriesGroup = null,
  metric = null,
  onMetric,
  height = null,
  sortX = false,
  showSelect = true,
  parts = null,
  onPick,
  keepOrder = false,
  color = null,
  axis = {},
}: QueryChartProps) {
  const [picked, setPicked] = useState(metric)
  /** Follows a new `metric` from the parent (for example `?m=` after Back), React's "adjust state when a prop changes" pattern. */
  const [lastMetric, setLastMetric] = useState(metric)
  if (metric !== lastMetric) {
    setLastMetric(metric)
    setPicked(metric)
  }
  const [frameRef, width] = useElementWidth<HTMLDivElement>(640)
  const plotHeight = useChartHeight(height ?? 300)
  const tap = useTapToConfirm()
  const phone = usePhone()
  const selectId = useId()
  const model = useMemo(
    () => buildChartModel(result, hint, { group, metric: picked, sortX, parts, keepOrder, color }),
    [result, hint, group, picked, sortX, parts, keepOrder, color],
  )

  if (!model) return <p className="chart-empty">{result.rows.length ? '' : 'No data for these filters.'}</p>

  const chartHeight =
    model.kind === ChartForm.HBar ? (height ?? Math.max(160, model.labels.length * 26 + 60)) : plotHeight
  const subject = parts
    ? parts.length === 1
      ? (parts[0]?.text ?? '')
      : 'the four token types'
    : label(model.metric, group)
  const ariaLabel = `Chart of ${subject} by ${label('key', group)}${model.series.length > 1 && !model.parts ? `, split by ${label('key', seriesGroup)}` : ''}. The table below has the same data.`
  const shape = model.kind === ChartForm.Line ? SwatchShape.line : SwatchShape.box

  let select: ReactNode = null
  if (showSelect && model.metrics.length > 1) {
    select = (
      <label className="chart-select" htmlFor={selectId}>
        <span>Chart shows</span>
        <select
          id={selectId}
          className="menu-select"
          value={model.metric}
          onChange={(event) => {
            setPicked(event.target.value)
            onMetric?.(event.target.value)
          }}
        >
          {model.metrics.map((name) => (
            <option key={name} value={name}>
              {label(name, group)}
            </option>
          ))}
        </select>
      </label>
    )
  }

  return (
    <div className="query-chart">
      {select}
      {model.series.length > 1 ? (
        <Legend
          label="Series"
          items={model.series.map((entry) => ({ label: entry.name, color: entry.color, shape }))}
        />
      ) : null}
      <div
        className="chart-frame"
        ref={frameRef}
        data-pickable={onPick ? '' : undefined}
        {...(onPick ? tap.frameProps : {})}
      >
        <ModelChart
          model={model}
          height={chartHeight}
          width={width}
          ariaLabel={ariaLabel}
          axis={axis}
          onPick={onPick}
          tap={tap}
          phone={phone}
        />
      </div>
    </div>
  )
}
