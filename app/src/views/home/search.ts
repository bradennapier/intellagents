import { z } from 'zod'
import { HomeErrors, HomeSessions } from './home-model'
import { HOME_METRICS, HOME_SPLITS } from './usage-model'

/**
 * Search params of `/` (Home). Never add a global filter key here (`src/shell/filters.ts` owns them).
 * - Absent keys take the defaults: fresh tokens, split by model, newest sessions, tool errors by tool.
 * - A value that is not valid now (cost without telemetry, token type for another metric) stays in the URL. `effectiveChoice` (usage-model.ts) picks what the page draws.
 */
export const homeSearchSchema = z.object({
  /** "Show": the metric of "Usage per day", the share cards and the heatmap. */
  metric: z.enum(HOME_METRICS).optional().catch(undefined),
  /** "Split by" of "Usage per day". */
  split: z.enum(HOME_SPLITS).optional().catch(undefined),
  /**
   * "Order" of the sessions card. Absent: {@link HomeSessions.Newest}.
   */
  sessions: z
    .enum(Object.values(HomeSessions) as [HomeSessions, ...HomeSessions[]])
    .optional()
    .catch(undefined),
  /**
   * "Split" of the "Tool errors" card. Absent: {@link HomeErrors.Tool}.
   */
  errors: z
    .enum(Object.values(HomeErrors) as [HomeErrors, ...HomeErrors[]])
    .optional()
    .catch(undefined),
})
export type HomeSearch = z.infer<typeof homeSearchSchema>
