import { defineChart, dot, link, text } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from '@tanstack/charts/react'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { scaleLog, scaleSqrt } from 'd3-scale'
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
  modelLabel,
  projectLabel,
  sessionUrl,
  sum,
} from '../format'
import { NEUTRAL, PROJECT_COLORS } from '../palette'
import { Origin } from '../search'
import { projectGroups, treesPhrase } from './sessions'
import { useChartHeight, useTapToConfirm } from '../../shell/chart/touch'
import { SessionLink } from '../../data/session-links'
import { useShownValue } from '../../views/trends/useShownValue'

const X_DOMAIN = [1.5, 70_000] as const
const Y_DOMAIN = [3_000, 1_000_000] as const
/** Constant requests × average context, in input tokens. */
const GUIDES = [1e7, 1e8, 1e9, 1e10] as const
/** Average context that the advice treats as too wide. */
const WIDE_CONTEXT = 300_000

interface GuideRow {
  total: number
  x1: number
  x2: number
  y1: number
  y2: number
  label: string
}

/** Segment of `requests × context = total` inside the plot domain. On log axes it is a straight line with slope −1. */
function guideRow(total: number): GuideRow {
  const x1 = Math.max(X_DOMAIN[0], total / Y_DOMAIN[1])
  const x2 = Math.min(X_DOMAIN[1], total / Y_DOMAIN[0])
  return { total, x1, x2, y1: total / x1, y2: total / x2, label: formatCompact(total) }
}

/** Projects that get their own color in the scatter. An all-pairs form allows 3 hues; the rest fold into "Other projects". */
const COLORED_PROJECTS = 3

export function SessionCostCard({ trees, origin: selectedOrigin }: { trees: readonly TreeRow[]; origin: Origin }) {
  const card = useRef<HTMLElement>(null)
  const origin = useShownValue(selectedOrigin, card, selectedOrigin) ?? selectedOrigin
  const tap = useTapToConfirm()
  const plotHeight = useChartHeight(460)
  const groups = useMemo(() => projectGroups(trees, COLORED_PROJECTS), [trees])

  const rows = useMemo(
    () =>
      trees
        .filter((tree) => origin === Origin.all || tree.origin === origin)
        .map((tree) => ({ ...tree, group: groups.groupOf(tree.project), total: tree.requests * tree.avg_context }))
        .sort((a, b) => b.cache_read - a.cache_read),
    [trees, origin, groups],
  )

  const takeaway = useMemo(() => {
    const big = rows.filter((row) => row.total >= 1e9)
    const share = sum(big.map((row) => row.cache_read)) / Math.max(1, sum(rows.map((row) => row.cache_read)))
    const medianRequests = [...rows.map((row) => row.requests)].sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0
    const bigRequests = [...big.map((row) => row.requests)].sort((a, b) => a - b)[Math.floor(big.length / 2)] ?? 0
    if (big.length === 0)
      return `None of ${treesPhrase(formatCount(rows.length), origin)} passed 1B input tokens. The median tree ran ${formatCount(medianRequests)} requests.`
    return (
      `${formatCount(big.length)} of ${treesPhrase(formatCount(rows.length), origin)} passed 1B input tokens and made ` +
      `${formatPercent(share)} of all cache reads. They ran a median of ${formatCount(bigRequests)} requests, against ${formatCount(medianRequests)} for all trees.`
    )
  }, [rows, origin])

  const insight = useMemo(() => {
    const wide = rows.filter((row) => row.avg_context > WIDE_CONTEXT)
    if (wide.length === 0) return null
    const share = sum(wide.map((row) => row.cache_read)) / Math.max(1, sum(rows.map((row) => row.cache_read)))
    return {
      text:
        `${formatCount(wide.length)} trees ran with an average context above ${formatCompact(WIDE_CONTEXT)} tokens and made ${formatPercent(share)} of the cache reads. ` +
        'Each request reads the whole context again: compact earlier, or move a separate task to a new session.',
    }
  }, [rows])

  const definition = useMemo(() => {
    const radius = scaleSqrt()
      .domain([0, Math.max(...trees.map((tree) => tree.cache_read))])
      .range([1.5, 26])
    const guides = GUIDES.map(guideRow)
    return defineChart({
      marks: [
        decorative(
          link(guides, {
            x1: 'x1',
            y1: 'y1',
            x2: 'x2',
            y2: 'y2',
            stroke: 'currentColor',
            strokeOpacity: 0.4,
            strokeDasharray: '5 5',
            strokeWidth: 1.25,
          }),
        ),
        decorative(
          text(guides, {
            x: 'x1',
            y: 'y1',
            text: 'label',
            anchor: 'start',
            dx: 6,
            dy: 9,
            fontSize: 11,
            fontWeight: 600,
          }),
        ),
        dot(rows, {
          x: 'requests',
          y: 'avg_context',
          r: 'cache_read',
          rScale: (value: number) => radius(value),
          color: 'group',
          fillOpacity: 0.78,
          stroke: 'var(--surface)',
          strokeWidth: 1,
          key: 'id',
        }),
      ],
      scales: {
        x: {
          scale: scaleLog().domain(X_DOMAIN),
          grid: true,
          axis: {
            label: 'Requests in the tree (log scale)',
            ticks: { values: [2, 10, 100, 1_000, 10_000, 50_000], format: formatCompact },
          },
        },
        y: {
          scale: scaleLog().domain(Y_DOMAIN),
          grid: true,
          axis: {
            label: 'Average context per request, tokens (log scale)',
            ticks: { values: [3e3, 1e4, 3e4, 1e5, 3e5, 1e6], format: formatCompact },
          },
        },
      },
      color: { domain: groups.domain, range: [...PROJECT_COLORS.slice(0, groups.domain.length - 1), NEUTRAL] },
      clip: true,
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const tree = points[0]?.datum
          if (!tree) return { rows: [] }
          return {
            title: cleanTitle(tree.title),
            rows: [
              { label: 'Project', value: projectLabel(tree.project) },
              { label: 'Model', value: modelLabel(tree.model) },
              { label: 'Requests', value: formatCount(tree.requests) },
              { label: 'Average context', value: formatTokens(tree.avg_context) },
              { label: 'Cache reads', value: formatTokens(tree.cache_read) },
              { label: 'Subagents', value: formatCount(tree.subagents) },
              { label: 'Open', value: 'Click or press Enter to open the session' },
            ],
          }
        },
      },
    })
  }, [rows, trees, groups])

  return (
    <ChartCard
      ref={card}
      span={CardSpan.half}
      question="Requests and average context per session tree"
      takeaway={takeaway}
      insight={insight}
      legend={
        <Legend
          label="Project"
          items={[
            ...groups.domain.map((group, index) => ({
              label: group,
              color: index < groups.domain.length - 1 ? (PROJECT_COLORS[index] ?? NEUTRAL) : NEUTRAL,
              shape: SwatchShape.dot,
            })),
            { label: 'Same total input', color: 'var(--fg-subtle)', shape: SwatchShape.dash },
          ]}
        />
      }
      note="One dot per session tree: a root session and its subagents. Dot area shows cache reads. A dashed line joins trees with the same requests times average context, which is the total input including cache reads."
      table={
        <DataTable
          caption={`${treesPhrase(formatCount(rows.length), origin)}, most cache reads first`}
          rows={rows}
          rowKey={(row) => row.id}
          columns={[
            {
              header: 'Session',
              value: (row) => (
                <SessionLink sessionId={row.id} title={cleanTitle(row.title, 60)} harness={row.harness} />
              ),
            },
            { header: 'Project', value: (row) => projectLabel(row.project) },
            { header: 'Model', value: (row) => modelLabel(row.model) },
            { header: 'Requests', align: Align.num, value: (row) => formatCount(row.requests) },
            { header: 'Average context', align: Align.num, value: (row) => formatCount(row.avg_context) },
            { header: 'Cache reads', align: Align.num, value: (row) => formatCount(row.cache_read) },
            { header: 'Subagents', align: Align.num, value: (row) => formatCount(row.subagents) },
          ]}
        />
      }
    >
      <div className="chart-frame" {...tap.frameProps}>
        <Chart
          definition={definition}
          height={plotHeight}
          ariaLabel="Scatter plot. Each session tree by requests and average context per request, both on log scales. Dot area shows cache reads. Activate a dot to open the session."
          onSelect={(point) => {
            if (point && tap.shouldAct(point.key)) window.open(sessionUrl(point.datum.id), '_blank', 'noopener')
          }}
        />
      </div>
    </ChartCard>
  )
}
