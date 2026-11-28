import type { CSSProperties } from 'react'
import { formatCompact, toNumber } from '../../data/format'
import {
  CompareQuery,
  type Dimension,
  METRIC_QUERY,
  type Metric,
  Metric as MetricName,
  NO_SPLIT,
  TIME_DIMENSIONS,
} from '../../data/metrics'
import { TOKEN_PARTS, type TokenPart } from '../../data/token-parts'
import type { TableResult } from '../table/ResultTable'
import { TermName } from '../tip/Tip'
import { ChartForm, type ChartHint, RANKED_ROWS } from './chart-model'
import { type ChartPick, QueryChart, type QueryChartProps } from './QueryChart'

type GridOptions = Pick<QueryChartProps, 'group' | 'seriesGroup' | 'sortX' | 'onPick' | 'height'>

/**
 * Four small charts, one per token part, each on its own scale, in a 2 by 2 grid (the old `tokenPartsGrid`, `explorer/public/chart.js`).
 * - Cache reads are about 98% of all tokens: on one stacked scale the other three parts do not show.
 * - With `hint.series`, each chart stacks its part by the series. Else each part draws in its fixed color.
 * - Ranked bars: all four charts list the same 20 rows, sorted by the sum of the four parts.
 */
export function TokenPartsGrid({
  result,
  hint,
  parts = TOKEN_PARTS,
  ...options
}: { result: TableResult; hint: ChartHint; parts?: readonly TokenPart[] } & GridOptions) {
  const sum = (row: Readonly<Record<string, unknown>>) =>
    parts.reduce((total, part) => total + (toNumber(row[part.key]) ?? 0), 0)
  const rows =
    hint.kind === ChartForm.HBar && !hint.series
      ? result.rows
          .slice()
          .sort((a, b) => sum(b) - sum(a))
          .slice(0, RANKED_ROWS)
      : result.rows
  const sub = { ...result, rows }
  return (
    <div className="parts-grid">
      {parts.map((part) => {
        const total = result.rows.reduce((value, row) => value + (toNumber(row[part.key]) ?? 0), 0)
        return (
          <figure key={part.key} className="part-chart">
            <figcaption>
              <span
                className="tok-swatch"
                aria-hidden="true"
                style={{ '--c': `var(${part.color})` } as CSSProperties}
              />
              <span className="part-name">
                <TermName term={part.key}>{part.text}</TermName>
              </span>
              <span className="part-total">{formatCompact(total)}</span>
            </figcaption>
            <QueryChart
              result={sub}
              hint={{ ...hint, y: [part.key] }}
              {...options}
              metric={part.key}
              showSelect={false}
              keepOrder
              parts={hint.series ? null : [part]}
              height={options.height ?? (hint.kind === ChartForm.HBar ? null : 200)}
            />
          </figure>
        )
      })}
    </div>
  )
}

export interface CompareChartProps {
  /** A `compare_*` result: `key`, optional `key2`, and the metric columns. */
  result: TableResult
  metric: Metric
  /** The dimension of `key`. */
  dim: Dimension
  /** The dimension of `key2`, or `none`. */
  split: Dimension | typeof NO_SPLIT
  onPick?: (pick: ChartPick) => void
  /** Overrides the form. Trends passes `line` or `area`. Default: columns for time, ranked bars otherwise. */
  kind?: ChartForm
}

/**
 * The chart of one Compare or Trends result (the old `compareChart`, `explorer/public/pages.js:290-305`).
 * - "Tokens, four parts": four small charts ({@link TokenPartsGrid}), each split by the split.
 * - One token part with no split: that part in its fixed color.
 * - Any other metric: the metric, stacked by the split.
 */
export function CompareChart({ result, metric, dim, split, onPick, kind }: CompareChartProps) {
  const time = TIME_DIMENSIONS.has(dim)
  const form = kind ?? (time ? ChartForm.Bar : ChartForm.HBar)
  const series = split !== NO_SPLIT ? 'key2' : null
  const shared = { group: dim, seriesGroup: split, sortX: time, ...(onPick ? { onPick } : {}) }
  if (metric === MetricName.TokenParts)
    return <TokenPartsGrid result={result} hint={{ kind: form, x: ['key'], y: [], series }} {...shared} />
  const onePart =
    METRIC_QUERY[metric].query === CompareQuery.Tokens && split === NO_SPLIT
      ? TOKEN_PARTS.filter((part) => part.key === metric)
      : []
  return (
    <QueryChart
      result={result}
      hint={{ kind: form, x: ['key'], y: [metric], series }}
      {...shared}
      showSelect={false}
      parts={onePart.length ? onePart : null}
    />
  )
}
