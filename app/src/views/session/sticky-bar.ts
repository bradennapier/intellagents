import { type RefObject, useEffect } from 'react'

/**
 * Keeps `--reader-bar-h` on the root element equal to the height of the sticky bar in `barRef`, while the bar is mounted.
 * - `session.css` places the elements that stick under the bar with it: the turn headers, the timeline rail, the workflow Gantt's time axis, and the scroll padding.
 * - The reader and the workflow view each own one bar, and only one of them is on the page at a time.
 */
export function useStickyBarHeight(barRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const root = document.documentElement
    const observer = new ResizeObserver(() => root.style.setProperty('--reader-bar-h', `${bar.offsetHeight}px`))
    observer.observe(bar)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--reader-bar-h')
    }
  }, [barRef])
}
