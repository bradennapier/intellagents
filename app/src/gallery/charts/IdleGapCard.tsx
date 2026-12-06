import { defineChart, dot, lineY, rect, ruleX, text } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from '@tanstack/charts/react'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { scaleLog, scaleSqrt } from 'd3-scale'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend, SwatchShape } from '../components/Legend'
import { useElementWidth } from '../components/useElementWidth'
import type { IdleGapRow } from '../data'
import {
  formatCompact,
  formatCount,
  formatDuration,
  formatPercent,
  formatPercentWhole,
  formatTokens,
  Harness,
  harnessLabel,
  sum,
} from '../format'
import { SERIES } from '../palette'
import { useChartHeight } from '../../shell/chart/touch'

/** Bins with fewer requests than this draw pale: their share is noise. */
const MIN_REQUESTS = 20
/** Cache lifetimes marked on both charts, in seconds. */
const CACHE_RULES = [
  { seconds: 300, label: '5 min' },
  { seconds: 3_600, label: '60 min' },
] as const
const X_TICKS = [1, 60, 300, 3_600, 86_400] as const
const X_DOMAIN = [1, 700_000] as const
/** Below this chart width the rule labels touch each other; the axis ticks still name 5 min and 1 h. */
const RULE_LABEL_MIN_WIDTH = 560

const HARNESS_COLOR = {
  domain: [Harness.claude_code, Harness.codex, Harness.antigravity, Harness.pi],
  range: [SERIES[0], SERIES[1], SERIES[2], SERIES[3]],
}

interface IdleBin extends IdleGapRow {
  /** Bin edges in seconds. See {@link binEdges}. */
  start: number
  end: number
  /** Cache reads divided by all input (uncached input, cache writes and cache reads). */
  share: number
  /** Uncached input plus cache writes: the input that the provider did not read from cache. */
  notCached: number
  reliable: boolean
}

/**
 * Edges of the idle-time bin that `chart_idle_gap.sql` labels `gap_s`.
 * - The SQL bins by `k = floor(10 * log10(gap))` and writes `round(10 ^ (k / 10))`. Below 10 s several `k` round to one label (1, 2, 3), so a label can cover more than one tenth of a decade.
 * - The first bin also holds gaps of 0 s, because the SQL clamps the gap to 1 s.
 */
function binEdges(label: number): { start: number; end: number } {
  const steps: number[] = []
  for (let k = 0; k <= 80; k += 1) if (Math.round(10 ** (k / 10)) === label) steps.push(k)
  const first = steps[0] ?? Math.round(10 * Math.log10(Math.max(1, label)))
  const last = steps.at(-1) ?? first
  return { start: 10 ** (first / 10), end: 10 ** ((last + 1) / 10) }
}

function toBins(rows: readonly IdleGapRow[]): IdleBin[] {
  return rows
    .map((row) => ({
      ...row,
      ...binEdges(row.gap_s),
      share: row.input_total > 0 ? row.cache_read / row.input_total : 0,
      notCached: row.input_uncached + row.cache_write,
      reliable: row.requests >= MIN_REQUESTS,
    }))
    .sort((a, b) => a.harness.localeCompare(b.harness) || a.start - b.start)
}

/** Pooled cached share of the bins that lie fully inside [from, to) seconds. */
function pooledShare(bins: readonly IdleBin[], from: number, to: number) {
  const inside = bins.filter((bin) => bin.start >= from - 1e-6 && bin.end <= to + 1e-6)
  const input = sum(inside.map((bin) => bin.input_total))
  return {
    share: input > 0 ? sum(inside.map((bin) => bin.cache_read)) / input : Number.NaN,
    lastEnd: inside.at(-1)?.end ?? to,
    firstStart: inside[0]?.start ?? from,
    requests: sum(inside.map((bin) => bin.requests)),
    notCached: sum(inside.map((bin) => bin.notCached)),
  }
}

const durationTick = (value: number): string => formatDuration(value)
const binTitle = (bin: IdleBin): string =>
  `${harnessLabel(bin.harness)}, idle ${bin.start < 1.5 ? 'up to' : `${formatDuration(bin.start)} to`} ${formatDuration(bin.end)}`

export function IdleGapCard({ rows }: { rows: readonly IdleGapRow[] }) {
  const plotHeight = useChartHeight(340)
  const bins = useMemo(() => toBins(rows), [rows])
  const [shareRef, shareWidth] = useElementWidth<HTMLElement>(800)
  const ruleLabels = shareWidth >= RULE_LABEL_MIN_WIDTH

  const takeaway = useMemo(() => {
    const claude = bins.filter((bin) => bin.harness === Harness.claude_code)
    const codex = bins.filter((bin) => bin.harness === Harness.codex)
    const claudeShort = pooledShare(claude, 0, 3_600)
    const claudeLong = pooledShare(claude, 3_600, Number.POSITIVE_INFINITY)
    const codexShort = pooledShare(codex, 0, 300)
    const codexMid = pooledShare(codex, 300, 3_600)
    /** Each agent gets its sentence only when the filters keep its bins: one agent alone gives no `NaN` share. */
    const sentences: string[] = []
    if (Number.isFinite(claudeShort.share))
      sentences.push(
        `Claude Code reads ${formatPercentWhole(claudeShort.share)} of its input from cache after an idle time under ${formatDuration(claudeShort.lastEnd)}` +
          (Number.isFinite(claudeLong.share)
            ? `, and ${formatPercentWhole(claudeLong.share)} after more than ${formatDuration(claudeLong.firstStart)}.`
            : '.'),
      )
    if (Number.isFinite(codexShort.share) && Number.isFinite(codexMid.share))
      sentences.push(
        `Codex falls from ${formatPercentWhole(codexShort.share)} under 5 min to ${formatPercentWhole(codexMid.share)} between 5 min and 1 h.`,
      )
    return sentences.join(' ') || 'Too few requests after an idle time for a comparison.'
  }, [bins])

  const longGapNote = useMemo(() => {
    const claude = bins.filter((bin) => bin.harness === Harness.claude_code)
    const long = pooledShare(claude, 3_600, Number.POSITIVE_INFINITY)
    const short = pooledShare(claude, 0, 300)
    const total = sum(claude.map((bin) => bin.notCached))
    if (long.requests === 0 || short.requests === 0 || total === 0) return null
    return (
      `A Claude Code request after more than ${formatDuration(long.firstStart)} idle wrote ${formatTokens(long.notCached / long.requests)} to the cache, against ${formatTokens(short.notCached / short.requests)} under 5 min. ` +
      `These ${formatCount(long.requests)} requests made ${formatPercent(long.notCached / total)} of all Claude Code cache writes.`
    )
  }, [bins])

  const insight = useMemo(() => {
    const long = bins.filter((bin) => bin.start >= 3_600)
    const requests = sum(long.map((bin) => bin.requests))
    if (requests === 0) return null
    const notCached = sum(long.map((bin) => bin.notCached))
    return {
      text:
        `Idle gaps over ${formatDuration(long[0]?.start ?? 3_600)} cost ${formatTokens(notCached)} of cache writes and uncached input in the range, ` +
        `${formatTokens(notCached / requests)} per request. Resume within the hour, or start a new session from a short summary.`,
    }
  }, [bins])

  const shareDefinition = useMemo(() => {
    const radius = scaleSqrt()
      .domain([0, Math.max(...bins.map((bin) => bin.requests))])
      .range([2.5, 11])
    const rScale = (value: number) => radius(value)
    const reliable = bins.map((bin) => ({ ...bin, share: bin.reliable ? bin.share : null }))
    return defineChart({
      marks: [
        decorative(ruleX(CACHE_RULES, { x: 'seconds', strokeDasharray: '4 4', strokeOpacity: 0.55 })),
        decorative(
          text(ruleLabels ? CACHE_RULES : [], {
            x: 'seconds',
            y: () => 0.04,
            text: 'label',
            anchor: 'end',
            dx: -6,
            fontSize: 12,
            fontWeight: 600,
          }),
        ),
        decorative(
          lineY(bins, {
            x: 'start',
            y: 'share',
            z: 'harness',
            color: 'harness',
            strokeWidth: 1.25,
            strokeOpacity: 0.35,
          }),
        ),
        decorative(lineY(reliable, { x: 'start', y: 'share', z: 'harness', color: 'harness', strokeWidth: 2 })),
        dot(
          bins.filter((bin) => !bin.reliable),
          {
            x: 'start',
            y: 'share',
            color: 'harness',
            r: 'requests',
            rScale,
            fillOpacity: 0.28,
            key: (bin) => `${bin.harness}:${bin.gap_s}`,
          },
        ),
        dot(
          bins.filter((bin) => bin.reliable),
          {
            x: 'start',
            y: 'share',
            color: 'harness',
            r: 'requests',
            rScale,
            stroke: 'var(--surface)',
            strokeWidth: 1.5,
            key: (bin) => `${bin.harness}:${bin.gap_s}`,
          },
        ),
      ],
      scales: {
        x: {
          scale: scaleLog().domain(X_DOMAIN),
          grid: true,
          axis: { label: 'Idle time before the request', ticks: { values: X_TICKS, format: durationTick } },
        },
        y: {
          scale: scaleLinear().domain([0, 1]),
          grid: true,
          axis: { label: 'Input read from cache', ticks: { format: formatPercentWhole } },
        },
      },
      color: HARNESS_COLOR,
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const bin = points[0]?.datum
          if (!bin) return { rows: [] }
          return {
            title: binTitle(bin),
            rows: [
              { label: 'Read from cache', value: formatPercent(bin.share) },
              { label: 'Requests', value: formatCount(bin.requests) },
              { label: 'Cache reads', value: formatTokens(bin.cache_read) },
              { label: 'Cache writes', value: formatTokens(bin.cache_write) },
              { label: 'Uncached input', value: formatTokens(bin.input_uncached) },
            ],
          }
        },
      },
    })
  }, [bins, ruleLabels])

  const costDefinition = useMemo(() => {
    const top = new Map<number, number>()
    const stacked = [...bins]
      .sort(
        (a, b) =>
          (a.harness === Harness.claude_code ? -1 : 1) - (b.harness === Harness.claude_code ? -1 : 1) ||
          a.start - b.start,
      )
      .map((bin) => {
        const key = Math.round(bin.start * 1000)
        const base = top.get(key) ?? 0
        top.set(key, base + bin.notCached)
        return { ...bin, y1: base, y2: base + bin.notCached }
      })
    return defineChart({
      marks: [
        decorative(ruleX(CACHE_RULES, { x: 'seconds', strokeDasharray: '4 4', strokeOpacity: 0.55 })),
        rect(stacked, {
          x1: 'start',
          x2: 'end',
          y1: 'y1',
          y2: 'y2',
          color: 'harness',
          inset: 0.6,
          radius: 1.5,
          key: (bin) => `${bin.harness}:${bin.gap_s}`,
        }),
      ],
      scales: {
        x: {
          scale: scaleLog().domain(X_DOMAIN),
          axis: { label: 'Idle time before the request', ticks: { values: X_TICKS, format: durationTick } },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          axis: { label: 'Tokens not read from cache', ticks: { format: formatCompact } },
        },
      },
      color: HARNESS_COLOR,
      tooltip: {
        use: tooltip,
        portal,
        content: (points) => {
          const bin = points[0]?.datum
          if (!bin) return { rows: [] }
          return {
            title: binTitle(bin),
            rows: [
              { label: 'Cache writes', value: formatTokens(bin.cache_write) },
              { label: 'Uncached input', value: formatTokens(bin.input_uncached) },
              { label: 'Per request', value: formatTokens(bin.notCached / bin.requests) },
              { label: 'Requests', value: formatCount(bin.requests) },
            ],
          }
        },
      },
    })
  }, [bins])

  return (
    <ChartCard
      span={CardSpan.full}
      question="Cache reads by idle time"
      takeaway={takeaway}
      insight={insight}
      legend={
        <Legend
          label="Harness"
          items={[
            { label: 'Claude Code', color: SERIES[0], shape: SwatchShape.line },
            { label: 'Codex', color: SERIES[1], shape: SwatchShape.line },
            { label: 'Antigravity', color: SERIES[2], shape: SwatchShape.line },
            { label: 'Pi', color: SERIES[3], shape: SwatchShape.line },
            { label: 'Cache lifetime', color: 'var(--fg-subtle)', shape: SwatchShape.dash },
          ]}
        />
      }
      note={
        <>
          Dot area shows the number of requests. Pale dots have fewer than {MIN_REQUESTS} requests. Each bin is one
          tenth of a power of ten wide, so a bin can hold idle times on both sides of a dashed line. {longGapNote}
        </>
      }
      table={
        <DataTable
          caption="Requests per harness and idle-time bin"
          rows={bins}
          rowKey={(bin) => `${bin.harness}:${bin.gap_s}`}
          columns={[
            { header: 'Harness and idle time', value: binTitle },
            { header: 'Requests', align: Align.num, value: (bin) => formatCount(bin.requests) },
            { header: 'Read from cache', align: Align.num, value: (bin) => formatPercent(bin.share) },
            { header: 'Cache reads', align: Align.num, value: (bin) => formatCount(bin.cache_read) },
            { header: 'Cache writes', align: Align.num, value: (bin) => formatCount(bin.cache_write) },
            { header: 'Uncached input', align: Align.num, value: (bin) => formatCount(bin.input_uncached) },
          ]}
        />
      }
    >
      <div className="pair">
        <figure className="chart-frame" ref={shareRef}>
          <h3>Share of input read from cache</h3>
          <Chart
            definition={shareDefinition}
            height={plotHeight}
            ariaLabel="Line chart. Share of input read from cache by idle time before the request, one line per harness, on a log time axis."
          />
        </figure>
        <figure className="chart-frame">
          <h3>Tokens not read from cache</h3>
          <Chart
            definition={costDefinition}
            height={plotHeight}
            ariaLabel="Bar chart. Cache writes plus uncached input tokens per idle-time bin, stacked by harness, on a log time axis."
          />
        </figure>
      </div>
    </ChartCard>
  )
}
