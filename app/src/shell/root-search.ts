import { z } from 'zod'
import { globalFilterSchema } from './filters'

/** The global `ask` key: which Ask thread opens over the current page. */
export const AskParam = {
  /** A new thread. Any other value is a thread id. */
  New: 'new',
} as const

/**
 * Search params of the root route: the global filters plus `ask`.
 * - `ask` is a thread id or {@link AskParam.New}. The dock shows that thread expanded over the current page (`dock/Dock.tsx`).
 * - `ask` is NOT in the retained keys (`router.tsx` retains only `FILTER_KEYS`), so a link to another page drops it.
 */
export const rootSearchSchema = globalFilterSchema.extend({
  ask: z.string().trim().min(1).max(200).optional().catch(undefined),
})
export type RootSearch = z.infer<typeof rootSearchSchema>

/**
 * The search of the CURRENT route with `ask` set: the path, the filters and the view's own keys stay.
 * The rail "Ask" entry and the command palette navigate with `{ to: '.', search: (previous) => withAsk(previous, id) }`.
 */
export function withAsk<T extends Readonly<Record<string, unknown>>>(previous: T, thread: string): T & { ask: string } {
  return { ...previous, ask: thread }
}
