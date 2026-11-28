import { z } from 'zod'
import {
  COMPARE_TOP_OPTIONS,
  type CompareTop,
  DIMENSIONS,
  type Dimension,
  METRIC_QUERY,
  type Metric,
  NO_SPLIT,
} from '../../data/metrics'
import { DistMetric } from './distributions-model'

const metrics = Object.keys(METRIC_QUERY) as [Metric, ...Metric[]]
const dimensions = DIMENSIONS as [Dimension, ...Dimension[]]

/**
 * Search params of `/compare`: the old Compare page's keys (`explorer/public/pages.js:312-315`). U7a owns this file. Never add a global filter key here.
 * - Absent keys take the old defaults: metric `token_parts`, dim `project`, no split, top 30.
 * - Whether a dimension fits the metric is checked at run time against the query's `group.options`.
 */
export const compareSearchSchema = z.object({
  metric: z.enum(metrics).optional().catch(undefined),
  /** "Compare by". */
  dim: z.enum(dimensions).optional().catch(undefined),
  /** "Split each bar by". Absent or `none`: no split. */
  split: z
    .enum([NO_SPLIT, ...dimensions])
    .optional()
    .catch(undefined),
  /** "Values": keys to keep. `0` keeps all. */
  top: z
    .enum(COMPARE_TOP_OPTIONS.map((option) => option.value) as [CompareTop, ...CompareTop[]])
    .optional()
    .catch(undefined),
  /** "Count by" of the token histogram under Distributions. Absent: fresh tokens (the first choice of the card). */
  dist: z.enum([DistMetric.FreshTokens, DistMetric.CacheReadTokens]).optional().catch(undefined),
})
export type CompareSearch = z.infer<typeof compareSearchSchema>

/**
 * The shared-element id of the Compare result card (`SharedElement.ChartCard`, `shell/motion.ts`).
 * A Home chart card that links here arms the same id before the navigation, so the card morphs into this view.
 */
export const chartCardId = (metric: Metric, dim: Dimension): string => `compare-${metric}-${dim}`
