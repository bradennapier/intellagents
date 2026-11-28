import { settleDrift } from './transcript-model'

/** The inputs that end {@link settleAt}. */
const USER_INPUT = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const

/** Scroll padding at the top of the page: the top bar plus the reader bar (`session.css`). */
export const scrollTop = () =>
  Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockStart) || 0

/** How long a settle step holds its target, in ms. */
export const SETTLE_MS = 1500

/**
 * Keeps a target at its wanted top for up to {@link SETTLE_MS}, while the rows above it get their final height (trace F3). Returns the function that stops it.
 * - `top` reads the target's top now; `wanted` gives the top it must have. The target is a part ({@link settlePart}) or the current find match.
 * - `content-visibility: auto` rows, code colors, clamps and Markdown that replaces plain text change heights after the jump. A `ResizeObserver` on `root` (the transcript) re-aligns the target after each change.
 * - It stops at the first wheel, key, pointer or touch input, so it never fights the user.
 * <agent>Only one settle step may run: the reader keeps its stop function in `settling` and calls it before it starts another. Two steps with two targets cancel each other's scrolls (review B M2).</agent>
 */
export function settleAt(
  root: HTMLElement,
  top: () => number,
  wanted: () => number,
  { duration = SETTLE_MS, onStop }: { duration?: number; onStop?: () => void } = {},
): () => void {
  const align = () => {
    if (!root.isConnected) return
    const drift = settleDrift(top(), wanted())
    if (drift) scrollBy({ top: drift, behavior: 'instant' })
  }
  const observer = new ResizeObserver(align)
  const stop = () => {
    observer.disconnect()
    clearTimeout(timer)
    for (const type of USER_INPUT) removeEventListener(type, stop, true)
    onStop?.()
  }
  const timer = setTimeout(stop, duration)
  for (const type of USER_INPUT) addEventListener(type, stop, { capture: true, passive: true })
  observer.observe(root)
  align()
  return stop
}
