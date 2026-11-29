import './compare.css'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { useId, useMemo, useRef } from 'react'
import { type QueryResult, useGlobalFilters, useQueryCatalog, useSavedQuery } from '../../data/client'
import {
  COMPARE_TOP_OPTIONS,
  type CompareTop,
  DEFAULT_METRIC,
  DIMENSIONS,
  isDimension,
  Metric,
  METRIC_QUERY,
  NO_SPLIT,
} from '../../data/metrics'
import { Card } from '../../shell/Card'
import { CompareChart } from '../../shell/chart/CompareChart'
import { Placeholder } from '../../shell/chart/Placeholder'
import { useExplain } from '../../shell/explain/explain'
import { filterSummary } from '../../shell/filters'
import { GroupSelect, MetricSelect } from '../../shell/metrics/MetricPickers'
import { SharedElement, useSharedElement } from '../../shell/motion'
import { CsvButton, ResultMeta, ResultTable } from '../../shell/table/ResultTable'
import { Tip } from '../../shell/tip/Tip'
import { IgnoresNote, ViewHeader } from '../../shell/View'
import { useShownValue } from '../trends/useShownValue'
import {
  compareParams,
  compareSearch,
  type CompareState,
  explainValue,
  metricDimensions,
  nextCompare,
  QUERY_NOTES,
  resolveCompare,
  resultTitle,
  tableColumns,
  titleTerm,
} from './compare-model'
import { Distributions } from './Distributions'
import { chartCardId, type CompareSearch } from './search'

const compareRoute = getRouteApi('/compare')

/** Loaded heights in px at 1440 px wide: the chart, then the table under it (F12). */
const LOADING_HEIGHT = {
  partsChart: 560,
  chart: 300,
  table: 240,
} as const

const isTop = (value: string): value is CompareTop => COMPARE_TOP_OPTIONS.some((option) => option.value === value)

/** A result with the settings it ran with: the card draws both together, so the title never names other settings than the chart. */
interface Drawn {
  data: QueryResult
  state: CompareState
}

/**
 * Compare with Distributions (the old `pageCompare`, `explorer/public/pages.js:308`).
 * - The four pickers live in the URL (`./search.ts`). A picker change replaces the history entry, as the old page did.
 * - A bar, a chart point or a table row opens the "why" panel for its key.
 */
export function ComparePage() {
  const search = compareRoute.useSearch()
  const navigate = useNavigate({ from: '/compare' })
  const catalog = useQueryCatalog()
  const metric = search.metric ?? DEFAULT_METRIC
  const { allowed, fallback } = useMemo(() => metricDimensions(catalog.data, metric), [catalog.data, metric])
  const state = useMemo(() => resolveCompare(search, allowed, fallback), [search, allowed, fallback])
  const params = useMemo(() => compareParams(state), [state])
  const { query } = METRIC_QUERY[state.metric]
  const result = useSavedQuery(query, { params })
  const fresh = result.data && !result.isPlaceholderData ? result.data : undefined
  const next = useMemo(() => (fresh ? { data: fresh, state } : null), [fresh, state])
  const innerRef = useRef<HTMLDivElement>(null)
  const filters = useGlobalFilters()
  const drawn = useShownValue(next, innerRef, JSON.stringify([state, filters]))
  const explain = useExplain()
  const when = filterSummary(filters)
  const shared = useSharedElement(SharedElement.ChartCard, chartCardId(state.metric, state.dim))
  const ids = { metric: useId(), dim: useId(), split: useId(), top: useId() }

  const apply = (patch: CompareSearch) => {
    const target = nextCompare(state, patch, catalog.data)
    void navigate({
      search: (previous) => ({ ...previous, ...compareSearch(target) }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  }

  return (
    <div className="view analytics compare-view">
      <ViewHeader title="Compare" intro="Select a bar or a row to see its top sessions and tools." />
      <form className="controls analytics-controls compare-controls" onSubmit={(event) => event.preventDefault()}>
        <label htmlFor={ids.metric} className="chart-select">
          <span>Metric</span>
          <MetricSelect id={ids.metric} value={state.metric} onChange={(value) => apply({ metric: value })} />
        </label>
        <label htmlFor={ids.dim} className="chart-select">
          <span>Compare by</span>
          <GroupSelect
            id={ids.dim}
            name="dim"
            value={state.dim}
            onChange={(value) => isDimension(value) && apply({ dim: value })}
            dimensions={DIMENSIONS}
            allowed={allowed}
            explainDisabled={catalog.isSuccess}
            loading={catalog.isPending}
          />
        </label>
        <label htmlFor={ids.split} className="chart-select">
          <span>Split by</span>
          <GroupSelect
            id={ids.split}
            name="split"
            value={state.split}
            onChange={(value) => (value === NO_SPLIT || isDimension(value)) && apply({ split: value })}
            dimensions={DIMENSIONS}
            allowed={allowed}
            noSplit
            exclude={state.dim}
            loading={catalog.isPending}
          />
        </label>
        <label htmlFor={ids.top} className="chart-select">
          <span>Values</span>
          <select
            id={ids.top}
            name="top"
            className="menu-select"
            value={state.top}
            onChange={(event) => isTop(event.target.value) && apply({ top: event.target.value })}
          >
            {COMPARE_TOP_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.text}
              </option>
            ))}
          </select>
        </label>
      </form>
      <p className="compare-note">{QUERY_NOTES[query]}</p>
      <div className="compare-card-frame" style={shared}>
        <Card className="compare-card">
          <div
            ref={innerRef}
            className="compare-result"
            {...(result.isPlaceholderData ? { 'data-refetching': '' } : {})}
          >
            {drawn ? (
              <CompareResult
                drawn={drawn}
                onWhy={(value) => explain({ dim: drawn.state.dim, value: explainValue(value), when })}
              />
            ) : null}
            {!drawn && !result.error ? (
              <Placeholder
                label="Loading the comparison"
                heights={[
                  state.metric === Metric.TokenParts ? LOADING_HEIGHT.partsChart : LOADING_HEIGHT.chart,
                  LOADING_HEIGHT.table,
                ]}
              />
            ) : null}
          </div>
          <IgnoresNote filters={result.ignored} />
          {result.error || catalog.error ? <p role="alert">{(result.error ?? catalog.error)?.message}</p> : null}
        </Card>
      </div>
      <Distributions />
    </div>
  )
}

function CompareResult({ drawn, onWhy }: { drawn: Drawn; onWhy: (value: unknown) => void }) {
  const { data, state } = drawn
  const title = resultTitle(state)
  const { query } = METRIC_QUERY[state.metric]
  return (
    <>
      <header className="data-card-head">
        <h2>
          {title} <Tip term={titleTerm(state.metric)} />
        </h2>
      </header>
      {data.rows.length ? (
        <CompareChart
          result={data}
          metric={state.metric}
          dim={state.dim}
          split={state.split}
          onPick={(pick) => onWhy(pick.label)}
        />
      ) : (
        <p className="compare-empty">No data for these filters.</p>
      )}
      <ResultMeta result={data}>
        <CsvButton result={data} filename={`${query}-${state.dim}`} />
      </ResultMeta>
      {data.rows.length ? (
        <ResultTable
          result={data}
          caption={title}
          group={state.dim}
          split={state.split === NO_SPLIT ? null : state.split}
          columns={tableColumns(data.columns, state.metric, state.split)}
          onRow={(row) => onWhy(row.key)}
        />
      ) : null}
    </>
  )
}
