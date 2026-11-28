import { type RefObject, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { scopedTransition } from '../../shell/motion'

/**
 * The value a card shows: the last complete `next`, swapped in by a view transition scoped to `scope` (modern-web-guidance "scoped-component-transitions").
 * - Pass `null` while the data for new settings loads: the card keeps the old value, so it never shows numbers from mixed settings.
 * - With a settings key, refreshes of that selection appear at once. New settings cross-fade after their data arrives.
 * - No element-scoped transitions, or reduced motion: the value swaps at once.
 *
 * <agent>Used by Trends and Queries (U7b). A candidate for `shell/motion.ts` if another lane needs it.</agent>
 */
export function useShownValue<T>(next: T | null, scope: RefObject<Element | null>, key?: string): T | null {
  const [shown, setShown] = useState<T | null>(next)
  const committed = useRef({ value: next, key })

  useEffect(() => {
    if (next === null) return
    const previous = committed.current
    const element = scope.current
    if (next === previous.value && key === previous.key) return
    const show = () => {
      committed.current = { value: next, key }
      setShown(next)
    }
    const sameSelection = key !== undefined && key === previous.key
    if (
      previous.value === null ||
      next === previous.value ||
      sameSelection ||
      !element?.startViewTransition ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      show()
      return
    }
    // A skipped transition can still call its update function. Keep the latest complete result.
    let superseded = false
    const transition = scopedTransition(element, () => {
      if (!superseded) flushSync(show)
    })
    return () => {
      superseded = true
      transition?.skipTransition()
    }
  }, [next, scope, key])

  return shown ?? next
}
