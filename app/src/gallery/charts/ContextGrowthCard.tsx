import { defineChart, dot, facet } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { type CSSProperties, useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend, SwatchShape } from '../components/Legend'
import { useElementWidth } from '../components/useElementWidth'
import type { ContextGrowthRow, TreeRow } from '../data'
import { cleanTitle, formatCompact, formatCount, formatPercent, formatTokens, median, UNTITLED } from '../format'
import { SERIES } from '../palette'
import { minMaxSample } from './sampling'
import { usePhone } from '../../shell/phone'
import { SessionLink, SessionLinkText } from '../../data/session-links'

/** A compaction: the context falls by more than this fraction. */
const DROP = 0.3
/**
 * Window, in sampled requests, on each side of a candidate compaction.
 * - Some sessions interleave a large main context with smaller side requests under one session id. A rule on single requests marked each side request as a compaction.
 * - So the rule compares the largest context in the window after a request with the largest context in the window before it.
 */
const WINDOW = 8
/** Context that counts as a big session for the takeaway. */
const BIG_CONTEXT = 500_000
const Y_MAX = 1_000_000
/** One context axis for every panel: only the first column prints its tick labels. */
const Y_TICKS = [0, 250_000, 500_000, 750_000, 1_000_000]
const FACET_GAP = 18
const CELL_HEIGHT = 168
const MIN_CELL_WIDTH = 230
/** The smallest panel width on a phone: 2 panels per row from a 300 px chart (mobile/MOBILE.md, lane `m-charts`, item 5). */
const PHONE_MIN_CELL_WIDTH = 130
/**
 * Request ranges per panel for {@link minMaxSample}: at most 160 request dots per panel, 1,600 for the 10 sessions, plus the compaction marks.
 * - A panel is about 230 to 300 px wide, so 80 ranges are under 4 px each: the smallest and largest dot of a range draw the same envelope as all its dots.
 * - The full rows drew 18,095 dots, a 4.2 MB SVG and about 850 ms per redraw in production (spec U1b, "Chart weight").
 */
const SAMPLE_BINS = 80

const PointKind = {
  request: 'request',
  compaction: 'compaction',
} as const
type PointKind = (typeof PointKind)[keyof typeof PointKind]

interface GrowthPoint extends ContextGrowthRow {
  kind: PointKind
  /** Context of the request before a compaction. Equal to `context` for an ordinary request. */
  before: number
}

interface SessionSeries {
  id: string
  title: string
  harness: string
  points: GrowthPoint[]
  compactions: GrowthPoint[]
  /** The dots that the chart draws: {@link minMaxSample} of `points`, plus every compaction. Takeaways and the table use all `points`. */
  drawn: GrowthPoint[]
  maxRequest: number
  /** Request number where the context first reached {@link BIG_CONTEXT}, or null. */
  firstBig: number | null
}

/** Indexes where the context envelope falls by more than {@link DROP}, with the largest context before the fall. */
function findCompactions(context: readonly number[]): Map<number, number> {
  const found = new Map<number, number>()
  let last = Number.NEGATIVE_INFINITY
  for (let index = WINDOW; index < context.length - 1; index += 1) {
    const before = Math.max(...context.slice(index - WINDOW, index))
    const after = context.slice(index, index + WINDOW)
    if (Math.max(...after) < before * (1 - DROP) && index - last > WINDOW) {
      found.set(index + after.indexOf(Math.max(...after)), before)
      last = index
    }
  }
  return found
}

function toSeries(
  rows: readonly ContextGrowthRow[],
  titles: ReadonlyMap<string, string>,
  harnesses: ReadonlyMap<string, string>,
): SessionSeries[] {
  const bySession = new Map<string, ContextGrowthRow[]>()
  for (const row of rows) bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row])
  return [...bySession.entries()]
    .map(([id, sessionRows]) => {
      const sorted = sessionRows.sort((a, b) => a.n - b.n)
      const compactions = findCompactions(sorted.map((row) => row.context))
      const points: GrowthPoint[] = sorted.map((row, index) => {
        const before = compactions.get(index)
        return before === undefined
          ? { ...row, kind: PointKind.request, before: row.context }
          : { ...row, kind: PointKind.compaction, before }
      })
      const marked = points.filter((point) => point.kind === PointKind.compaction)
      const sampled = new Set([
        ...minMaxSample(
          points,
          (point) => point.n,
          (point) => point.context,
          SAMPLE_BINS,
        ),
        ...marked,
      ])
      return {
        id,
        title: titles.get(id) ?? 'Untitled session',
        harness: harnesses.get(id) ?? '',
        points,
        compactions: marked,
        drawn: [...sampled].sort((a, b) => a.n - b.n),
        maxRequest: sorted.at(-1)?.n ?? 1,
        firstBig: sorted.find((row) => row.context >= BIG_CONTEXT)?.n ?? null,
      }
    })
    .sort((a, b) => b.maxRequest - a.maxRequest)
}

/**
 * Small multiples of context per request for the 10 largest sessions.
 *
 * <agent>
 * - The chart draws `drawn` (min-max sampled, at most 160 request dots per panel), never all `points`: every redraw passes through DOMPurify in production (`src/trusted-types.ts`), and the full 18,095 dots cost about 850 ms each.
 * - The chart takes the debounced `width` from `useElementWidth`, so TanStack does not also redraw on its own container resize: one redraw per layout change, not two.
 * </agent>
 */
export function ContextGrowthCard({ rows, trees }: { rows: readonly ContextGrowthRow[]; trees: readonly TreeRow[] }) {
  const [frameRef, width] = useElementWidth<HTMLDivElement>(1200)
  const series = useMemo(() => {
    const started = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
    const titles = new Map(
      trees.map((tree) => {
        const title = cleanTitle(tree.title, 80)
        return [
          tree.id,
          title === UNTITLED
            ? `Session started ${started.format(new Date(`${tree.first_ts.replace(' ', 'T')}Z`))}`
            : title,
        ]
      }),
    )
    return toSeries(rows, titles, new Map(trees.map((tree) => [tree.id, tree.harness])))
  }, [rows, trees])

  const minCell = usePhone() ? PHONE_MIN_CELL_WIDTH : MIN_CELL_WIDTH
  const columns = Math.max(1, Math.min(5, Math.floor((width + FACET_GAP) / (minCell + FACET_GAP))))
  const facetRows = Math.ceil(series.length / columns)
  const height = facetRows * CELL_HEIGHT + (facetRows - 1) * FACET_GAP

  const takeaway = useMemo(() => {
    const reached = series
      .flatMap((session) => (session.firstBig === null ? [] : [session.firstBig]))
      .sort((a, b) => a - b)
    const compactions = series.reduce((total, session) => total + session.compactions.length, 0)
    const compacted = `Together they compacted ${formatCount(compactions)} times.`
    if (reached.length === 0)
      return `None of these ${series.length} sessions passed ${formatCompact(BIG_CONTEXT)} tokens of context. ${compacted}`
    return (
      `${reached.length === series.length ? `All ${series.length} sessions` : `${reached.length} of these ${series.length} sessions`} passed ${formatCompact(BIG_CONTEXT)} tokens of context, after a median of ` +
      `${formatCount(median(reached))} requests. ${compacted}`
    )
  }, [series])

  const insight = useMemo(() => {
    const totalRequests = series.reduce((total, session) => total + session.maxRequest, 0)
    if (totalRequests === 0) return null
    /** Weights each session's share by its real request count, because long sessions are sampled more thinly. */
    const above = series.reduce((total, session) => {
      const big = session.points.filter((point) => point.context > BIG_CONTEXT).length
      return total + (big / Math.max(1, session.points.length)) * session.maxRequest
    }, 0)
    return {
      text:
        `${formatPercent(above / totalRequests)} of the requests in these sessions ran with more than ${formatCompact(BIG_CONTEXT)} tokens of context. ` +
        `Compact the context, or move the work to a new session, before ${formatCompact(BIG_CONTEXT)} to cut the cache reads of each request.`,
    }
  }, [series])

  const definition = useMemo(() => {
    const titleById = new Map(series.map((session) => [session.id, session.title]))
    const columnOf = new Map(series.map((session, index) => [session.id, index % columns]))
    const ordered = series.flatMap((session) => session.drawn)
    return defineChart({
      marks: [
        facet(ordered, {
          by: 'session_id',
          columns,
          gap: FACET_GAP,
          axes: 'cell',
          /** An empty label keeps the 22 px title band. The HTML panel titles above the chart fill it, because an SVG label cannot use the monospace font or a hover title. */
          label: () => '',
          chart: (points, { key }) => ({
            marks: [
              dot(
                points.filter((point) => point.kind === PointKind.request),
                {
                  x: 'n',
                  y: 'context',
                  r: 1.4,
                  fill: SERIES[0],
                  fillOpacity: 0.5,
                  key: (point) => `${point.session_id}:${point.n}`,
                },
              ),
              dot(
                points.filter((point) => point.kind === PointKind.compaction),
                {
                  x: 'n',
                  y: 'context',
                  r: 3.6,
                  fill: SERIES[1],
                  stroke: 'var(--surface)',
                  strokeWidth: 1.5,
                  key: (point) => `c:${point.session_id}:${point.n}`,
                },
              ),
            ],
            scales: {
              x: { scale: scaleLinear, nice: 4, axis: { ticks: { count: 3, format: formatCompact } } },
              y: {
                scale: scaleLinear().domain([0, Y_MAX]),
                grid: true,
                axis:
                  columnOf.get(String(key)) === 0
                    ? { ticks: { values: Y_TICKS, format: formatCompact }, label: 'Context tokens' }
                    : { ticks: { values: Y_TICKS, format: () => '' }, line: false },
              },
            },
          }),
        }),
      ],
      scales: { x: null, y: null },
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const point = points[0]?.datum
          if (!point) return { rows: [] }
          const title = titleById.get(point.session_id) ?? ''
          return point.kind === PointKind.compaction
            ? {
                title,
                rows: [
                  { label: 'Compaction at request', value: formatCount(point.n) },
                  { label: 'Largest context before', value: formatTokens(point.before) },
                  { label: 'Context after', value: formatTokens(point.context) },
                ],
              }
            : {
                title,
                rows: [
                  { label: 'Request', value: formatCount(point.n) },
                  { label: 'Context', value: formatTokens(point.context) },
                  { label: 'Cache reads', value: formatTokens(point.cache_read) },
                ],
              }
        },
      },
    })
  }, [series, columns])

  return (
    <ChartCard
      span={CardSpan.full}
      question="Context growth in the 10 largest sessions"
      takeaway={takeaway}
      insight={insight}
      legend={
        <Legend
          label="Marks"
          items={[
            { label: 'Context of one request', color: SERIES[0], shape: SwatchShape.dot },
            { label: 'Compaction', color: SERIES[1], shape: SwatchShape.dot },
          ]}
        />
      }
      note={`The 10 top-level sessions with the most cache reads in the range. All panels share the context axis. Each panel has its own request axis. A panel title is the first 8 characters of the session ID. Hover it for the session title. A compaction mark shows where the largest context of the next ${WINDOW} sampled requests is more than ${DROP * 100}% below the largest of the ${WINDOW} before. A rule on single requests marks side requests, because some sessions mix a large main context with small side requests. The query keeps the smallest and the largest context of each of 450 request ranges, at most 900 rows per session. Each panel draws the smallest and the largest context of each of ${SAMPLE_BINS} request ranges, so its shape stays the same with fewer dots.`}
      table={
        <DataTable
          caption="Context growth per session"
          rows={series}
          rowKey={(session) => session.id}
          columns={[
            {
              header: 'Session',
              value: (session) => (
                <SessionLink sessionId={session.id} title={session.title} harness={session.harness} />
              ),
            },
            { header: 'Requests', align: Align.num, value: (session) => formatCount(session.maxRequest) },
            {
              header: `First request at ${formatCompact(BIG_CONTEXT)} tokens`,
              align: Align.num,
              value: (session) => (session.firstBig === null ? 'Not reached' : formatCount(session.firstBig)),
            },
            {
              header: 'Largest context',
              align: Align.num,
              value: (session) => formatCount(Math.max(...session.points.map((point) => point.context))),
            },
            { header: 'Compactions', align: Align.num, value: (session) => formatCount(session.compactions.length) },
          ]}
        />
      }
    >
      <div className="chart-frame" ref={frameRef}>
        <ol
          className="facet-titles"
          aria-hidden="true"
          style={
            {
              '--facet-columns': columns,
              '--facet-gap': `${FACET_GAP}px`,
              '--facet-row': `${CELL_HEIGHT}px`,
            } as CSSProperties
          }
        >
          {series.map((session) => (
            <li key={session.id}>
              <span title={session.title}>
                <SessionLinkText sessionId={session.id} title={session.title} harness={session.harness} />
              </span>
            </li>
          ))}
        </ol>
        <Chart
          definition={definition}
          width={width}
          height={height}
          ariaLabel="Small multiples. Context tokens per request for the 10 largest sessions, with compactions marked."
        />
      </div>
    </ChartCard>
  )
}
