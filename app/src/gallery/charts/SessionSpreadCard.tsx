import { defineChart, dot, facet, ruleX } from '@tanstack/charts'
import { dodgeY } from '@tanstack/charts/dodge'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from '@tanstack/charts/react'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { scaleLog } from 'd3-scale'
import { useMemo, useRef } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend, SwatchShape } from '../components/Legend'
import type { TreeRow } from '../data'
import {
  cleanTitle,
  formatCompact,
  formatCount,
  formatPercent,
  formatTokens,
  median,
  modelLabel,
  projectLabel,
  quantile,
  sessionUrl,
  sum,
} from '../format'
import { SERIES } from '../palette'
import { Origin } from '../search'
import { projectGroups, treesPhrase } from './sessions'
import { SessionLink } from '../../data/session-links'
import { useShownValue } from '../../views/trends/useShownValue'

/** Rows of the swarm: the top projects by cache reads, then "Other projects". */
const PROJECT_ROWS = 6
const X_DOMAIN = [1_000, 3e10] as const
const X_TICKS = [1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10] as const
const ROW_HEIGHT = 70
const ROW_GAP = 10

const Fit = {
  typical: 'Typical',
  outlier: 'Outlier',
} as const
type Fit = (typeof Fit)[keyof typeof Fit]

interface SpreadRow extends TreeRow {
  group: string
  /** Cache reads clamped to the axis floor, so trees with 0 cache reads stay visible at the left edge. */
  x: number
  fit: Fit
}

interface GroupStats {
  group: string
  count: number
  median: number
  q1: number
  q3: number
  max: number
  outliers: number
}

/** Tukey fences on log10 cache reads: outside 1.5 × the middle half range. */
function classify(rows: readonly (TreeRow & { group: string; x: number })[]): {
  rows: SpreadRow[]
  stats: Map<string, GroupStats>
} {
  const byGroup = new Map<string, (TreeRow & { group: string; x: number })[]>()
  for (const row of rows) byGroup.set(row.group, [...(byGroup.get(row.group) ?? []), row])
  const stats = new Map<string, GroupStats>()
  const out: SpreadRow[] = []
  for (const [group, members] of byGroup) {
    const logs = members.map((row) => Math.log10(row.x)).sort((a, b) => a - b)
    const q1 = quantile(logs, 0.25)
    const q3 = quantile(logs, 0.75)
    const spread = q3 - q1
    let outliers = 0
    for (const row of members) {
      const value = Math.log10(row.x)
      const fit =
        members.length >= 4 && (value < q1 - 1.5 * spread || value > q3 + 1.5 * spread) ? Fit.outlier : Fit.typical
      if (fit === Fit.outlier) outliers += 1
      out.push({ ...row, fit })
    }
    const raw = members.map((row) => row.cache_read).sort((a, b) => a - b)
    stats.set(group, {
      group,
      count: members.length,
      median: median(raw),
      q1: 10 ** q1,
      q3: 10 ** q3,
      max: raw.at(-1) ?? 0,
      outliers,
    })
  }
  return { rows: out, stats }
}

export function SessionSpreadCard({ trees, origin: selectedOrigin }: { trees: readonly TreeRow[]; origin: Origin }) {
  const card = useRef<HTMLElement>(null)
  const origin = useShownValue(selectedOrigin, card, selectedOrigin) ?? selectedOrigin
  const groups = useMemo(() => projectGroups(trees, PROJECT_ROWS), [trees])

  const { rows, stats } = useMemo(() => {
    const filtered = trees
      .filter((tree) => origin === Origin.all || tree.origin === origin)
      .map((tree) => ({ ...tree, group: groups.groupOf(tree.project), x: Math.max(X_DOMAIN[0], tree.cache_read) }))
    const order = new Map(groups.domain.map((group, index) => [group, index]))
    const result = classify(filtered)
    result.rows.sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99))
    return result
  }, [trees, origin, groups])

  const shownGroups = groups.domain.filter((group) => stats.has(group))
  const height = shownGroups.length * (ROW_HEIGHT + 22) + (shownGroups.length - 1) * ROW_GAP + 34

  const takeaway = useMemo(() => {
    const all = rows.map((row) => row.cache_read).sort((a, b) => a - b)
    const middle = median(all)
    const top = all.at(-1) ?? 0
    const outliers = rows.filter((row) => row.fit === Fit.outlier).length
    return (
      `Across ${treesPhrase(formatCount(rows.length), origin)}, the median read ${formatTokens(middle)} from cache. The largest read ${formatTokens(top)}, ` +
      `${formatCount(Math.round(top / Math.max(1, middle)))} times the median. ${formatCount(outliers)} trees lie outside their project's usual range.`
    )
  }, [rows, origin])

  const insight = useMemo(() => {
    const sorted = [...rows].sort((a, b) => b.cache_read - a.cache_read)
    const count = Math.max(1, Math.round(sorted.length * 0.05))
    const total = sum(sorted.map((row) => row.cache_read))
    if (total === 0) return null
    const top = sum(sorted.slice(0, count).map((row) => row.cache_read))
    return {
      text:
        `The largest ${formatCount(count)} trees, 5% of the total, made ${formatPercent(top / total)} of all cache reads. ` +
        'Split long-running work into shorter sessions, so that each request reads a smaller context.',
    }
  }, [rows])

  const definition = useMemo(() => {
    const label = (key: string | number) => {
      const group = String(key)
      const groupStats = stats.get(group)
      return groupStats
        ? `${group}: ${formatCount(groupStats.count)} trees, median ${formatCompact(groupStats.median)}`
        : group
    }
    return defineChart({
      marks: [
        facet(rows, {
          by: 'group',
          columns: 1,
          gap: ROW_GAP,
          label,
          chart: (members) => {
            const groupStats = stats.get(members[0].group)
            return {
              marks: [
                decorative(
                  ruleX(groupStats ? [groupStats.median] : [], {
                    stroke: 'currentColor',
                    strokeOpacity: 0.9,
                    strokeWidth: 2,
                  }),
                ),
                dot(members, {
                  x: 'x',
                  r: 3,
                  color: 'fit',
                  stroke: 'var(--surface)',
                  strokeWidth: 0.75,
                  layout: dodgeY({ anchor: 'middle', padding: 0.5, fit: 'compress' }),
                  key: 'id',
                }),
              ],
              scales: {
                x: {
                  scale: scaleLog().domain(X_DOMAIN),
                  grid: true,
                  axis: {
                    label: 'Cache-read tokens per session tree (log scale)',
                    ticks: { values: X_TICKS, format: formatCompact },
                  },
                },
                y: null,
              },
            }
          },
        }),
      ],
      scales: { x: null, y: null },
      color: { domain: [Fit.typical, Fit.outlier], range: [SERIES[0], SERIES[1]] },
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const tree = points[0]?.datum
          if (!tree) return { rows: [] }
          return {
            title: cleanTitle(tree.title),
            rows: [
              { label: 'Cache reads', value: formatTokens(tree.cache_read) },
              { label: 'Project', value: projectLabel(tree.project) },
              { label: 'Requests', value: formatCount(tree.requests) },
              { label: 'Model', value: modelLabel(tree.model) },
              ...(tree.fit === Fit.outlier
                ? [{ label: 'Range', value: 'Outside the usual range of its project' }]
                : []),
            ],
          }
        },
      },
    })
  }, [rows, stats])

  return (
    <ChartCard
      ref={card}
      span={CardSpan.half}
      question="Cache reads per session tree, by project"
      takeaway={takeaway}
      insight={insight}
      legend={
        <Legend
          label="Marks"
          items={[
            { label: 'Session tree', color: SERIES[0], shape: SwatchShape.dot },
            { label: 'Outlier', color: SERIES[1], shape: SwatchShape.dot },
            { label: 'Median', color: 'var(--fg)', shape: SwatchShape.line },
          ]}
        />
      }
      note="One dot per session tree. An outlier lies more than 1.5 times the middle half range below or above the middle half of its project, on the log scale. Trees with fewer than 1,000 cache-read tokens sit at the left edge."
      table={
        <>
          <DataTable
            caption="Cache reads per project"
            rows={shownGroups.flatMap((group) => {
              const groupStats = stats.get(group)
              return groupStats ? [groupStats] : []
            })}
            rowKey={(groupStats) => groupStats.group}
            columns={[
              { header: 'Project', value: (groupStats) => groupStats.group },
              { header: 'Trees', align: Align.num, value: (groupStats) => formatCount(groupStats.count) },
              { header: 'Median', align: Align.num, value: (groupStats) => formatCount(groupStats.median) },
              { header: 'Lower quartile', align: Align.num, value: (groupStats) => formatCount(groupStats.q1) },
              { header: 'Upper quartile', align: Align.num, value: (groupStats) => formatCount(groupStats.q3) },
              { header: 'Largest', align: Align.num, value: (groupStats) => formatCount(groupStats.max) },
              { header: 'Outliers', align: Align.num, value: (groupStats) => formatCount(groupStats.outliers) },
            ]}
          />
          <DataTable
            caption="Every session tree"
            rows={rows}
            rowKey={(row) => row.id}
            columns={[
              {
                header: 'Session',
                value: (row) => (
                  <SessionLink sessionId={row.id} title={cleanTitle(row.title, 60)} harness={row.harness} />
                ),
              },
              { header: 'Project', value: (row) => row.group },
              { header: 'Cache reads', align: Align.num, value: (row) => formatCount(row.cache_read) },
              { header: 'Outlier', value: (row) => (row.fit === Fit.outlier ? 'Yes' : 'No') },
            ]}
          />
        </>
      }
    >
      <div className="chart-frame">
        <Chart
          definition={definition}
          height={height}
          ariaLabel="Beeswarm. Cache reads per session tree on a log scale, one row per project, with the median marked. Activate a dot to open the session."
          onSelect={(point) => {
            if (point) window.open(sessionUrl(point.datum.id), '_blank', 'noopener')
          }}
        />
      </div>
    </ChartCard>
  )
}
