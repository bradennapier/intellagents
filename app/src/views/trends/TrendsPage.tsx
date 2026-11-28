import './fields.css'
import './trends.css'
import { getRouteApi } from '@tanstack/react-router'
import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react'
import { useId, useMemo, useRef } from 'react'
import { type QueryResult, useEffectiveFilters, useGlobalFilters, useSavedQuery } from '../../data/client'
import { type ColumnKind, columnKind, formatValue } from '../../data/format'
import { GROUP_LABELS, label } from '../../data/labels'
import {
  DEFAULT_METRIC,
  Dimension,
  type Dimension as DimensionValue,
  isDimension,
  METRIC_QUERY,
  Metric,
  MOVER_DIMENSIONS,
  NO_SPLIT,
  TREND_SPLIT_DIMENSIONS,
  TrendBucket,
} from '../../data/metrics'
import { TOKEN_PARTS } from '../../data/token-parts'
import { Segmented } from '../../gallery/components/Segmented'
import { Card, StatTile } from '../../shell/Card'
import { ChartForm } from '../../shell/chart/chart-model'
import { CompareChart } from '../../shell/chart/CompareChart'
import { Placeholder } from '../../shell/chart/Placeholder'
import { useExplain } from '../../shell/explain/explain'
import { filterSummary } from '../../shell/filters'
import { GroupSelect, MetricSelect, useMetricDimensions } from '../../shell/metrics/MetricPickers'
import { SharedElement, useSharedElement } from '../../shell/motion'
import { Tip } from '../../shell/tip/Tip'
import { IgnoresNote, ViewHeader } from '../../shell/View'
import { MoverTable, PartMoverTable } from './MoverTables'
import type { TrendsSearch } from './search'
import { buildMovers, buildPartMovers, changeText, metricTotal, MOVER_ROWS, previousPeriod } from './trends-model'
import { useShownValue } from './useShownValue'

const trendsRoute = getRouteApi('/trends')

/** The id that a source card arms with `armSharedElement(SharedElement.ChartCard, …)` to morph into the Trends chart card. */
export const TRENDS_CHART_CARD = 'trends'

const BUCKET_OPTIONS = [
  { value: TrendBucket.Day, label: 'Day' },
  { value: TrendBucket.Week, label: 'Week' },
] as const

/** How the movers card draws. */
const MoversForm = {
  /** "All time" or 400 days or more: no earlier period. */
  NotComparable: 'not-comparable',
  /** "Tokens, four parts": one change column per part. */
  Parts: 'parts',
  Single: 'single',
} as const

const NOT_COMPARABLE = { form: MoversForm.NotComparable } as const

interface Loaded {
  data?: QueryResult | undefined
  isPlaceholderData: boolean
}

/** True when the result belongs to the current settings: loaded, and not the previous key's rows kept as a placeholder. */
const fresh = (result: Loaded): result is Loaded & { data: QueryResult } =>
  result.data !== undefined && !result.isPlaceholderData

const kindOf = (metric: string, columns: QueryResult['columns']): ColumnKind =>
  columnKind(columns.find((column) => column.name === metric) ?? { name: metric, type: 'UInt64' })

function TileDelta({ current, before, kind }: { current: number; before: number | null; kind: ColumnKind }) {
  if (before === null) return <>No earlier period to compare.</>
  if (current === before) return <>No change</>
  const Icon = current > before ? ArrowUpRightIcon : ArrowDownRightIcon
  return (
    <span className="trend-delta">
      <Icon aria-hidden className="trend-delta-icon" /> {changeText(current, before, kind)} vs.{' '}
      {formatValue(before, kind)}
    </span>
  )
}

/** Loaded heights in px at 1440 px wide, so a placeholder holds the place of its content (F12). */
const LOADING_HEIGHT = {
  tile: 98,
  /** The 2 by 2 grid of token-type charts. One chart is about half of it. */
  partsChart: 476,
  chart: 300,
  movers: 360,
} as const

/**
 * Trends with Biggest movers (P5, the old `pageTrends`, `explorer/public/pages.js:455`).
 * - Five `compare_*` runs: the series per day or week, the totals and the movers by value, each for this period and for the period of the same length before it.
 * - Each card keeps its last complete result until all of its runs belong to the new settings, then swaps by a scoped view transition ({@link useShownValue}).
 * - Settings live in the URL keys of `./search.ts`; a change replaces the history entry, as the old page did.
 */
export function TrendsPage() {
  const search = trendsRoute.useSearch()
  const navigate = trendsRoute.useNavigate()
  const explain = useExplain()
  const summary = filterSummary(useGlobalFilters())
  const filters = useEffectiveFilters()

  const metric = search.metric ?? DEFAULT_METRIC
  const bucket = search.bucket ?? TrendBucket.Day
  const { allowed } = useMetricDimensions(metric)
  const known = allowed.size > 0
  const split: DimensionValue | typeof NO_SPLIT =
    search.split && search.split !== NO_SPLIT && (!known || allowed.has(search.split)) ? search.split : NO_SPLIT
  const wantedMovers = search.movers ?? Dimension.Project
  const movers =
    !known || allowed.has(wantedMovers)
      ? wantedMovers
      : (MOVER_DIMENSIONS.find((dimension) => allowed.has(dimension)) ?? Dimension.Origin)
  const { query, text } = METRIC_QUERY[metric]

  const previous = useMemo(() => previousPeriod(filters.from, filters.to), [filters.from, filters.to])
  const comparable = previous !== null
  const seriesParams = useMemo(() => ({ metric, top: 0, group: bucket, split }), [metric, bucket, split])
  const totalParams = useMemo(() => ({ metric, top: 0, group: Dimension.Origin }), [metric])
  const moverParams = useMemo(() => ({ metric, top: 0, group: movers }), [metric, movers])
  const before = useMemo(() => ({ from: previous?.from, to: previous?.to }), [previous])
  const prevTotalParams = useMemo(() => ({ ...totalParams, ...before }), [totalParams, before])
  const prevMoverParams = useMemo(() => ({ ...moverParams, ...before }), [moverParams, before])

  const series = useSavedQuery(query, { params: seriesParams })
  const curTotal = useSavedQuery(query, { params: totalParams })
  const prevTotal = useSavedQuery(query, { params: prevTotalParams, enabled: comparable })
  const curMov = useSavedQuery(query, { params: moverParams })
  const prevMov = useSavedQuery(query, { params: prevMoverParams, enabled: comparable })

  const tilesNext = useMemo(() => {
    if (!fresh(curTotal) || (comparable && !fresh(prevTotal))) return null
    const metrics = metric === Metric.TokenParts ? TOKEN_PARTS.map((part) => part.key) : [metric]
    return metrics.map((name) => {
      const kind = kindOf(name, curTotal.data.columns)
      return {
        name,
        kind,
        current: metricTotal(curTotal.data.rows, name),
        before: comparable && prevTotal.data ? metricTotal(prevTotal.data.rows, name) : null,
      }
    })
  }, [curTotal.data, curTotal.isPlaceholderData, prevTotal.data, prevTotal.isPlaceholderData, comparable, metric])

  const chartNext = useMemo(
    () => (fresh(series) ? { result: series.data, metric, bucket, split, title: `${text} per ${bucket}` } : null),
    [series.data, series.isPlaceholderData, metric, bucket, split, text],
  )

  const moversNext = useMemo(() => {
    if (!comparable) return NOT_COMPARABLE
    if (!fresh(curMov) || !fresh(prevMov)) return null
    if (metric === Metric.TokenParts) {
      if (!fresh(curTotal) || !fresh(prevTotal)) return null
      return {
        form: MoversForm.Parts,
        dim: movers,
        text,
        rows: buildPartMovers(curMov.data.rows, prevMov.data.rows, curTotal.data.rows, prevTotal.data.rows),
      }
    }
    return {
      form: MoversForm.Single,
      dim: movers,
      text,
      kind: kindOf(metric, curMov.data.columns),
      rows: buildMovers(curMov.data.rows, prevMov.data.rows, metric),
    }
  }, [
    comparable,
    curMov.data,
    curMov.isPlaceholderData,
    prevMov.data,
    prevMov.isPlaceholderData,
    curTotal.data,
    curTotal.isPlaceholderData,
    prevTotal.data,
    prevTotal.isPlaceholderData,
    metric,
    movers,
    text,
  ])

  const tilesRef = useRef<HTMLElement>(null)
  const chartRef = useRef<HTMLDivElement>(null)
  const moversRef = useRef<HTMLDivElement>(null)
  const tiles = useShownValue(tilesNext, tilesRef, JSON.stringify([metric, filters]))
  const chart = useShownValue(chartNext, chartRef, JSON.stringify([metric, bucket, split, filters]))
  const moversView = useShownValue(moversNext, moversRef, JSON.stringify([metric, movers, filters]))
  const sharedCard = useSharedElement(SharedElement.ChartCard, TRENDS_CHART_CARD)

  const metricId = useId()
  const splitId = useId()
  const moversId = useId()

  const setSearch = (patch: Partial<TrendsSearch>) => {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  }

  const tilesError = curTotal.error ?? (comparable ? prevTotal.error : null)
  const moversError = comparable
    ? (curMov.error ?? prevMov.error ?? (metric === Metric.TokenParts ? tilesError : null))
    : null
  const dimText = (GROUP_LABELS[moversView && 'dim' in moversView ? moversView.dim : movers] ?? movers).toLowerCase()

  return (
    <div className="view analytics trends">
      <ViewHeader title="Trends" intro="Compares this period with the previous period of the same length." />

      <form
        className="view-controls analytics-controls"
        aria-label="Trends settings"
        onSubmit={(event) => event.preventDefault()}
      >
        <div className="view-field">
          <label htmlFor={metricId}>Metric</label>
          <MetricSelect
            id={metricId}
            value={metric}
            onChange={(next) => setSearch({ metric: next === DEFAULT_METRIC ? undefined : next })}
          />
        </div>
        <Segmented
          legend="Per"
          options={BUCKET_OPTIONS}
          value={bucket}
          onChange={(next) => setSearch({ bucket: next === TrendBucket.Day ? undefined : next })}
        />
        <div className="view-field">
          <label htmlFor={splitId}>Split by</label>
          <GroupSelect
            id={splitId}
            name="split"
            value={split}
            onChange={(next) => setSearch({ split: isDimension(next) ? next : undefined })}
            dimensions={TREND_SPLIT_DIMENSIONS}
            allowed={allowed}
            explainDisabled
            noSplit
          />
        </div>
      </form>
      <IgnoresNote filters={series.ignored} />

      <section
        ref={tilesRef}
        className="trend-tiles-slot"
        aria-label="Totals"
        {...(tiles && !tilesNext ? { 'data-refetching': '' } : {})}
      >
        {tilesError ? (
          <p role="alert" className="view-alert">
            The totals did not load. {tilesError.message}
          </p>
        ) : null}
        {tiles ? (
          <div className="trend-tiles">
            {tiles.map((tile) => (
              <StatTile
                key={tile.name}
                label={label(tile.name)}
                term={tile.name}
                value={tile.current}
                display={formatValue(tile.current, tile.kind)}
                sub={<TileDelta current={tile.current} before={tile.before} kind={tile.kind} />}
              />
            ))}
          </div>
        ) : tilesError ? null : (
          <div className="trend-tiles">
            <Placeholder
              label="Loading the totals"
              heights={(metric === Metric.TokenParts ? TOKEN_PARTS : [metric]).map(() => LOADING_HEIGHT.tile)}
            />
          </div>
        )}
      </section>

      <div
        ref={chartRef}
        className="trends-slot"
        style={sharedCard}
        {...(chart && !chartNext ? { 'data-refetching': '' } : {})}
      >
        <Card
          title={
            <h2>
              {chart?.title ?? `${text} per ${bucket}`}{' '}
              <Tip term={metric === Metric.TokenParts ? Metric.CacheReadTokens : metric} />
            </h2>
          }
          actions={<span>Select a point to see its top sessions and tools.</span>}
        >
          {series.error ? (
            <p role="alert" className="view-alert">
              The chart did not load. {series.error.message}
            </p>
          ) : null}
          {chart ? (
            chart.result.rows.length ? (
              <CompareChart
                result={chart.result}
                metric={chart.metric}
                dim={chart.bucket}
                split={chart.split}
                kind={chart.metric === Metric.TokenParts || chart.split !== NO_SPLIT ? ChartForm.Area : ChartForm.Line}
                onPick={(pick) =>
                  explain({
                    dim: chart.bucket,
                    value: pick.label,
                    when: `${chart.bucket === TrendBucket.Day ? 'On' : 'In the week of'} ${pick.label}, ${summary}`,
                  })
                }
              />
            ) : (
              <p className="panel-note">No data for these filters.</p>
            )
          ) : series.error ? null : (
            <Placeholder
              label="Loading the chart"
              heights={[metric === Metric.TokenParts ? LOADING_HEIGHT.partsChart : LOADING_HEIGHT.chart]}
            />
          )}
        </Card>
      </div>

      <div ref={moversRef} className="trends-slot" {...(moversView && !moversNext ? { 'data-refetching': '' } : {})}>
        <Card
          title="Largest changes"
          actions={
            <div className="view-field view-field-inline">
              <label htmlFor={moversId}>By</label>
              <GroupSelect
                id={moversId}
                name="movers"
                value={movers}
                onChange={(next) =>
                  isDimension(next) && setSearch({ movers: next === Dimension.Project ? undefined : next })
                }
                dimensions={MOVER_DIMENSIONS}
                allowed={allowed}
                explainDisabled
              />
            </div>
          }
        >
          {moversError ? (
            <p role="alert" className="view-alert">
              The largest changes did not load. {moversError.message}
            </p>
          ) : null}
          {!moversView ? (
            moversError ? null : (
              <Placeholder label="Loading the largest changes" heights={[LOADING_HEIGHT.movers]} />
            )
          ) : moversView.form === MoversForm.NotComparable ? (
            <p className="panel-note">
              Choose a time range other than "All time", and shorter than 400 days, to compare two periods.
            </p>
          ) : moversView.form === MoversForm.Parts ? (
            <>
              <p className="panel-note">
                Tokens by type: the {MOVER_ROWS} values of {dimText} that caused the largest share of the change in any
                one token type, this period against the one before. Select a row to see its top sessions and tools.
              </p>
              <PartMoverTable
                rows={moversView.rows}
                dim={moversView.dim}
                onRow={(key) => explain({ dim: moversView.dim, value: key, when: summary })}
              />
            </>
          ) : (
            <>
              <p className="panel-note">
                {moversView.text}: the {MOVER_ROWS} values of {dimText} with the largest change, this period against the
                one before. Select a row to see its top sessions and tools.
              </p>
              <MoverTable
                rows={moversView.rows}
                dim={moversView.dim}
                format={(value) => formatValue(value, moversView.kind)}
                onRow={(key) => explain({ dim: moversView.dim, value: key, when: summary })}
              />
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
