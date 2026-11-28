import { type RefObject, useLayoutEffect, useRef, useState } from 'react'

/** Quiet time after the last size change before the width is committed. */
const SETTLE_MS = 150
/** Smaller changes (sub-pixel layout noise) never re-render the chart. */
const MIN_CHANGE_PX = 1

/**
 * Content width of an element, from a ResizeObserver. Use it where chart height depends on width (facets, rows of a swarm).
 * - The first width is measured at once. Later changes commit 150 ms after the last one (modern-web-guidance "performance": debounce rapid listeners), so a resize or a dock animation re-renders the chart once, not per frame.
 * - Changes under 1 px are ignored.
 *
 * <agent>Users: `ContextGrowthCard`, `IdleGapCard`, `ask/tools/RunQueryCard`, `views/dashboards/WidgetCard`. TanStack Charts also observes its own container (`renderer.js`), so a chart with no width option redraws on its own; the dock drag freezes the main column to stop that (`shell/dock/Dock.tsx`).</agent>
 */
export function useElementWidth<T extends HTMLElement>(initial = 640): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(initial)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    let committed = element.getBoundingClientRect().width
    setWidth(committed)
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const next = entry.contentRect.width
      clearTimeout(timer)
      if (Math.abs(next - committed) < MIN_CHANGE_PX) return
      timer = setTimeout(() => {
        committed = next
        setWidth(next)
      }, SETTLE_MS)
    })
    observer.observe(element)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [])
  return [ref, width]
}
