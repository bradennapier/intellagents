import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'
import { type SavedQueryOptions, useSavedQuery } from '../../data/client'

/**
 * The saved-query runs of Home in load order: the cards at the top of the page first.
 * - Two cards that read the same query with the same params share one slot (TanStack Query runs it once).
 */
export const HomeSlot = {
  Totals: 'totals',
  Usage: 'usage',
  CostTotals: 'cost-totals',
  /** `home_cost`: only while the page shows cost. */
  CostUsage: 'cost-usage',
  Origins: 'origins',
  TotalsBefore: 'totals-before',
  CostBefore: 'cost-before',
  Tools: 'tools',
  Sessions: 'sessions',
  /**
   * `shell_failures` for the "Shell commands" view of the "Tool errors" card. Off in the default view.
   * - Last, so the other cards never wait for it: it reads every tool result of the history (about 0.5 GiB and 3 to 6 s on a large install).
   */
  ShellErrors: 'shell-errors',
} as const
export type HomeSlot = (typeof HomeSlot)[keyof typeof HomeSlot]

const ORDER: readonly HomeSlot[] = Object.values(HomeSlot)

/**
 * Queries of Home that run at one time. The filter bar's `filter_values` can run next to them, so the page never has more than 6 (U20 HOME.md "Load cost").
 * <agent>Each heavy query scans `idb.parts FINAL`. More of them at one time make each one slower and can exceed the memory limit of the database.</agent>
 */
export const HOME_QUERY_LIMIT = 5

/**
 * The gate behind {@link useQueuedQuery}: a slot may run when fewer than {@link HOME_QUERY_LIMIT} slots before it still wait or run.
 * - A slot that has not reported yet counts as waiting, so the first render never starts every query at once.
 * - So every slot must have a mounted user on Home, also when its query is off. An off query reports "not pending".
 */
export class QueryQueue {
  private readonly pending = new Map<HomeSlot, boolean>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = () => this.version

  report(slot: HomeSlot, pending: boolean) {
    if (this.pending.get(slot) === pending) return
    this.pending.set(slot, pending)
    this.version += 1
    for (const listener of this.listeners) listener()
  }

  allowed(slot: HomeSlot): boolean {
    let ahead = 0
    for (const before of ORDER) {
      if (before === slot) break
      if (this.pending.get(before) ?? true) ahead += 1
    }
    return ahead < HOME_QUERY_LIMIT
  }
}

const QueueContext = createContext<QueryQueue | null>(null)
export const QueryQueueProvider = QueueContext.Provider

/**
 * {@link useSavedQuery} behind the Home gate ({@link QueryQueue}). Outside a provider it runs at once.
 * - `enabled: false` takes the slot out of the queue: a card that does not need its query now.
 */
export function useQueuedQuery(slot: HomeSlot, name: string, options: SavedQueryOptions = {}) {
  const queue = useContext(QueueContext)
  useSyncExternalStore(queue?.subscribe ?? noSubscribe, queue?.snapshot ?? zero)
  const wanted = options.enabled ?? true
  const allowed = queue ? queue.allowed(slot) : true
  const state = useSavedQuery(name, { ...options, enabled: wanted && allowed })
  const settled =
    Boolean(state.error ?? state.catalogError) ||
    state.missing ||
    (state.data !== undefined && !state.isPlaceholderData && !state.isFetching)
  const pending = wanted && !settled
  useEffect(() => {
    queue?.report(slot, pending)
  }, [queue, slot, pending])
  useEffect(() => () => queue?.report(slot, false), [queue, slot])
  return state
}

const noSubscribe = () => () => undefined
const zero = () => 0
