import { z } from 'zod'
import { formatCompact, formatNumber, formatTime } from '../../data/format'

const count = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? 0)
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')

/** One bar of `queries/session_timeline.sql`: neighbouring model requests, with the token parts as averages per request. */
export const binSchema = z.object({
  first_n: count,
  last_n: count,
  requests: count,
  input_tokens: count,
  cache_write_tokens: count,
  cache_read_tokens: count,
  output_tokens: count,
  max_context_tokens: count,
  first_ts: text,
})
export type Bin = z.infer<typeof binSchema>

/** `kind` values of `queries/session_anatomy.sql`. */
export const AnatomyKind = {
  /** An Agent or Task call started a subagent. */
  Spawn: 'spawn',
  /** A tool result with the error flag. */
  Error: 'error',
  /** Claude Code summarized the conversation, or the context fell by more than 40% ({@link findContextDrops}). */
  Compaction: 'compaction',
  /** One of the 20 tool results with the most text. */
  Contributor: 'contributor',
} as const
export type AnatomyKind = (typeof AnatomyKind)[keyof typeof AnatomyKind]

export const anatomyRowSchema = z.object({
  kind: z.enum(Object.values(AnatomyKind) as [AnatomyKind, ...AnatomyKind[]]),
  n: count,
  label: text,
  chars: count,
})
export type AnatomyRow = z.infer<typeof anatomyRowSchema>

/** A marker above the bars. */
export type AnatomyMark = Pick<AnatomyRow, 'kind' | 'n' | 'label'>

/** The bars: at least 60, at most 600, about one per 2 px of the box width (the old `mountTimeline`). */
export const barCount = (width: number): number => Math.max(60, Math.min(600, Math.floor((width || 800) / 2)))

/** The index of the bar that holds part `n`. Bars are sorted by `last_n`. */
export function binOfN(bins: readonly Bin[], n: number): number {
  let lo = 0
  let hi = bins.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bins[mid]!.last_n < n) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo)
}

/** Input + cache writes + cache reads of a bar: the context size. */
export const contextOf = (bin: Bin): number => bin.input_tokens + bin.cache_write_tokens + bin.cache_read_tokens

/** Context above this size can mark a drop. */
const DROP_MIN_CONTEXT = 50_000
/** A drop to below this share of the previous bar's largest context marks a compaction. */
const DROP_SHARE = 0.6

/**
 * Compaction markers for context drops that no summary prompt marks: the largest context of a bar falls from more than 50,000 tokens to below 60% of it.
 * A drop within one bar of a compaction marker from the query adds nothing.
 */
export function findContextDrops(bins: readonly Bin[], marks: readonly AnatomyMark[]): AnatomyMark[] {
  const compactionBins = marks
    .filter((mark) => mark.kind === AnatomyKind.Compaction)
    .map((mark) => binOfN(bins, mark.n))
  const drops: AnatomyMark[] = []
  for (let index = 1; index < bins.length; index += 1) {
    const before = bins[index - 1]!.max_context_tokens
    const bin = bins[index]!
    if (before <= DROP_MIN_CONTEXT || bin.max_context_tokens >= before * DROP_SHARE) continue
    if (compactionBins.some((at) => at >= index - 1 && at <= index)) continue
    drops.push({
      kind: AnatomyKind.Compaction,
      n: bin.first_n,
      label: `context fell from ${formatCompact(before)} to ${formatCompact(bin.max_context_tokens)}`,
    })
  }
  return drops
}

/** The readout of one bar, for the slider value text and the line under the chart. */
export function describeBin(bin: Bin | undefined): string {
  if (!bin) return ''
  const requests = bin.requests === 1 ? 'Request' : `${formatNumber(bin.requests)} requests (average per request)`
  return `${requests} from part ${formatNumber(bin.first_n)}, ${formatTime(bin.first_ts)}: context ${formatCompact(contextOf(bin))} (input ${formatCompact(bin.input_tokens)}, cache writes ${formatCompact(bin.cache_write_tokens)}, cache reads ${formatCompact(bin.cache_read_tokens)}), output ${formatCompact(bin.output_tokens)}.`
}
