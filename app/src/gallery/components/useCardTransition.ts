import { type RefObject, useCallback, useRef } from 'react'
import { scopedTransition } from '../../shell/motion'

/** Scope a chart update to its own card so other controls stay available. */
export function useCardTransition<T extends Element>(): [
  RefObject<T | null>,
  (update: () => Promise<unknown> | void) => void,
] {
  const ref = useRef<T | null>(null)
  const run = useCallback((update: () => Promise<unknown> | void) => {
    scopedTransition(ref.current, update)
  }, [])
  return [ref, run]
}
