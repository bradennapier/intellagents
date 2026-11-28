import { z } from 'zod'
import {
  type Dimension,
  METRIC_QUERY,
  type Metric,
  MOVER_DIMENSIONS,
  NO_SPLIT,
  TREND_SPLIT_DIMENSIONS,
  TrendBucket,
} from '../../data/metrics'

const metrics = Object.keys(METRIC_QUERY) as [Metric, ...Metric[]]

/**
 * Search params of `/trends`: the old Trends page's keys (`explorer/public/pages.js:459-462`). U7b owns this file. Never add a global filter key here.
 * Absent keys take the old defaults: metric `token_parts`, per day, no split, movers by project.
 */
export const trendsSearchSchema = z.object({
  metric: z.enum(metrics).optional().catch(undefined),
  /** "Per": day (absent) or week. */
  bucket: z
    .enum(Object.values(TrendBucket) as [TrendBucket, ...TrendBucket[]])
    .optional()
    .catch(undefined),
  /** "Split by": one of the 14 non-time dimensions. Absent or `none`: no split. */
  split: z
    .enum([NO_SPLIT, ...(TREND_SPLIT_DIMENSIONS as [Dimension, ...Dimension[]])])
    .optional()
    .catch(undefined),
  /** "Largest changes by": one of the 14 non-time dimensions. */
  movers: z
    .enum(MOVER_DIMENSIONS as [Dimension, ...Dimension[]])
    .optional()
    .catch(undefined),
})
export type TrendsSearch = z.infer<typeof trendsSearchSchema>
