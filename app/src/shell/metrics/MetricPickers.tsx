import { useMemo } from 'react'
import { useQueryCatalog } from '../../data/client'
import { GROUP_LABELS } from '../../data/labels'
import { type Dimension, isMetric, METRIC_GROUPS, METRIC_QUERY, type Metric, NO_SPLIT } from '../../data/metrics'

/** The metric select with its option groups (the old `metricSelect`, `explorer/public/pages.js:286`). */
export function MetricSelect({
  id,
  value,
  onChange,
}: {
  id: string
  value: Metric
  onChange: (metric: Metric) => void
}) {
  return (
    <select
      id={id}
      name="metric"
      className="menu-select"
      value={value}
      onChange={(event) => isMetric(event.target.value) && onChange(event.target.value)}
    >
      {METRIC_GROUPS.map((group) => (
        <optgroup key={group.query} label={group.text}>
          {group.items.map((item) => (
            <option key={item.metric} value={item.metric}>
              {item.text}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

/**
 * The dimensions the metric's saved query accepts as `group` and `split` (its `group.options` in `GET /api/queries`), and its default.
 * Empty while the catalog loads.
 */
export function useMetricDimensions(metric: Metric): { allowed: ReadonlySet<string>; fallback: string } {
  const catalog = useQueryCatalog()
  return useMemo(() => {
    const query = catalog.data?.get(METRIC_QUERY[metric].query)
    return { allowed: new Set(query?.group?.options ?? []), fallback: query?.group?.default ?? 'project' }
  }, [catalog.data, metric])
}

export interface GroupSelectProps {
  id: string
  name: string
  value: string
  onChange: (value: string) => void
  /** The options, in order. */
  dimensions: readonly Dimension[]
  /** Dimensions the current metric accepts. Others show disabled. */
  allowed: ReadonlySet<string>
  /** Adds a "No split" option first. */
  noSplit?: boolean
  /** A dimension to disable as well: the split never equals "Compare by". */
  exclude?: string | undefined
  /** Appends "(not for this metric)" to a disabled option, as "Compare by" does. */
  explainDisabled?: boolean
  /**
   * True while the query catalog loads, so `allowed` is still empty.
   * - The whole select is disabled and `aria-busy`, and no option is marked "(not for this metric)".
   */
  loading?: boolean
}

/** A dimension select for "Compare by", "Split each bar by", "Stack by" and "Biggest movers by" (the old `sync()`, `explorer/public/pages.js:338-356`). */
export function GroupSelect({
  id,
  name,
  value,
  onChange,
  dimensions,
  allowed,
  noSplit = false,
  exclude,
  explainDisabled = false,
  loading = false,
}: GroupSelectProps) {
  return (
    <select
      id={id}
      name={name}
      className="menu-select"
      value={value}
      disabled={loading}
      aria-busy={loading || undefined}
      onChange={(event) => onChange(event.target.value)}
    >
      {noSplit ? <option value={NO_SPLIT}>{GROUP_LABELS[NO_SPLIT]}</option> : null}
      {dimensions.map((dimension) => {
        const disabled = !loading && (!allowed.has(dimension) || dimension === exclude)
        return (
          <option key={dimension} value={dimension} disabled={disabled}>
            {GROUP_LABELS[dimension] ?? dimension}
            {disabled && explainDisabled ? ' (not for this metric)' : ''}
          </option>
        )
      })}
    </select>
  )
}
