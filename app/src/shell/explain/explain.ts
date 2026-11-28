import { useSyncExternalStore } from 'react'
import type { ParamValue } from '../../data/catalog'

/**
 * One slice for the "why" panel (the old `openExplain`, `explorer/public/explain.js`).
 *
 * <agent>
 * - U3 (Home) and U7 (Compare, Trends) call {@link useExplain} from bars and table rows. `ExplainPanel.tsx` runs `queries/explain_slice.sql` with `group: dim`, `value` and `extra`; keep this type stable for the callers.
 * - `dim` is an `explain_slice` group column: project, model, tool, program, agent_type, origin, day, week, …
 * </agent>
 */
export interface ExplainSlice {
  dim: string
  /** The dimension value. `''` is the empty value, which the panel shows as "(none)". */
  value: string
  /** Param overrides for `explain_slice`, for example `{ from, to }` of the previous period on Trends. */
  extra?: Readonly<Record<string, ParamValue>>
  /** Text for the time range, for example "On 2026-11-16, Last 30 days, all projects, interactive sessions only." */
  when?: string
}

let slice: ExplainSlice | null = null
const listeners = new Set<() => void>()

function set(next: ExplainSlice | null): void {
  slice = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Opens the "why" panel for a slice. Calling it again while the panel is open replaces the slice. */
export const openExplain = (next: ExplainSlice): void => set(next)

/** Clears the slice. The panel calls it when its dialog closes. */
export const closeExplain = (): void => set(null)

/** Returns {@link openExplain}: the action of every bar and row that "selects to see why". */
export function useExplain(): (slice: ExplainSlice) => void {
  return openExplain
}

/** The open slice, or null. Only the panel reads it. */
export function useExplainSlice(): ExplainSlice | null {
  return useSyncExternalStore(
    subscribe,
    () => slice,
    () => null,
  )
}
