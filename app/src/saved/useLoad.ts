import { useCallback, useEffect, useState } from 'react'
import { describeError } from './api'

/** State of one read on the Saved page. */
export const LoadStatus = {
  /** The read has not answered yet, or it is not enabled yet. */
  Loading: 'loading',
  Ready: 'ready',
  Failed: 'failed',
} as const
export type LoadStatus = (typeof LoadStatus)[keyof typeof LoadStatus]

export type Loaded<T> =
  | { status: typeof LoadStatus.Loading }
  | { status: typeof LoadStatus.Ready; data: T }
  | { status: typeof LoadStatus.Failed; error: string }

/**
 * Runs `load` when `enabled` turns true, and again after `retry()`. An answer that arrives after unmount or after a newer run is dropped.
 * @param load Must keep its identity between renders (wrap it in `useCallback`), or every render starts a new read.
 */
export function useLoad<T>(load: () => Promise<T>, enabled = true): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ status: LoadStatus.Loading })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let live = true
    setState({ status: LoadStatus.Loading })
    load().then(
      (data) => live && setState({ status: LoadStatus.Ready, data }),
      (reason: unknown) => live && setState({ status: LoadStatus.Failed, error: describeError(reason) }),
    )
    return () => {
      live = false
    }
  }, [load, enabled, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return [state, retry]
}
