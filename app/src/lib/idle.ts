/** Delay of the timer form of {@link whenIdle}, in ms. A short wait lets the current frame paint before the work starts. */
const FALLBACK_DELAY_MS = 1

/**
 * Runs `work` when the main thread is idle, and returns a function that cancels it.
 * - Uses `requestIdleCallback` where it exists, else a timer.
 * - Use it in place of a direct `requestIdleCallback` call everywhere in the app.
 *
 * <agent>
 * - iOS Safari 27.2 has no `requestIdleCallback`. A direct call throws a `ReferenceError`, and the route error boundary replaces the whole page (the session page broke this way). See `mobile/compat/COMPAT.md`, fault 1.
 * - The timer form ignores `timeoutMs`: it already runs within one task.
 * </agent>
 *
 * @param timeoutMs the longest wait before `requestIdleCallback` runs the work anyway.
 * @returns a cancel function. Return it from a `useEffect`.
 */
export function whenIdle(work: () => void, timeoutMs?: number): () => void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const id = globalThis.requestIdleCallback(
      () => work(),
      timeoutMs === undefined ? undefined : { timeout: timeoutMs },
    )
    return () => globalThis.cancelIdleCallback(id)
  }
  const id = setTimeout(work, FALLBACK_DELAY_MS)
  return () => clearTimeout(id)
}
