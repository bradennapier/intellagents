import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { type SavedQueryOptions, useGlobalFilters, useSavedQuery } from '../../data/client'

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

/** The gate order of Home: {@link HomeSlot} in declaration order. */
export const HOME_SLOTS: readonly HomeSlot[] = Object.values(HomeSlot)

/**
 * Queries of Home that run at one time. The filter bar's `filter_values` can run next to them, so the page never has more than 6 (U20 HOME.md "Load cost").
 * <agent>Each heavy query scans `idb.parts FINAL`. More of them at one time make each one slower and can exceed the memory limit of the database.</agent>
 */
export const HOME_QUERY_LIMIT = 5

/**
 * The gate behind {@link useQueuedQuery}: a slot may run when fewer than `limit` slots before it in `order` still wait or run.
 * - Home ({@link HOME_SLOTS}, {@link HOME_QUERY_LIMIT}) and Charts (`gallery/data.ts` `ChartQuery`, `CHART_QUERY_LIMIT`) each make one for each filter state ({@link useFilterQueue}).
 * - A slot that has not reported yet counts as waiting, so the first render never starts every query at once.
 * - So every slot must have a mounted user on its page, also when its query is off. An off query reports "not pending".
 */
export class QueryQueue<Slot extends string = string> {
  private readonly pending = new Map<Slot, boolean>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  /**
   * @param order The slots in load order. A page passes its own list ({@link HOME_SLOTS} on Home).
   * @param limit The slots that may wait or run before a slot starts ({@link HOME_QUERY_LIMIT} on Home).
   */
  constructor(
    private readonly order: readonly Slot[],
    private readonly limit: number,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = () => this.version

  report(slot: Slot, pending: boolean) {
    if (this.pending.get(slot) === pending) return
    this.pending.set(slot, pending)
    this.version += 1
    for (const listener of this.listeners) listener()
  }

  allowed(slot: Slot): boolean {
    let ahead = 0
    for (const before of this.order) {
      if (before === slot) break
      if (this.pending.get(before) ?? true) ahead += 1
    }
    return ahead < this.limit
  }
}

/** What the gate reads of one slot in a render: its wish, its place in the queue and the state of its query. */
export interface SlotState {
  /** The page wants the query now (`enabled`). */
  wanted: boolean
  /** The queue lets the slot run ({@link QueryQueue.allowed}). */
  allowed: boolean
  /** The query or the query catalog failed. */
  failed: boolean
  /** The catalog has no such query. */
  missing: boolean
  /** The query has data. */
  data: boolean
  /** The data is the previous key's data (`keepPreviousData`). */
  placeholder: boolean
  /** A fetch runs. */
  fetching: boolean
}

/**
 * True while a slot holds a place in its queue: it waits or runs. A failed, missing or settled query holds no place.
 * - A wanted slot that the queue does not allow yet waits, also with cached data: when it is allowed, stale data refetches. So gated slots with stale cache do not all start at once on a revisit (spec follow-ups-and-hook-hardening, item D).
 */
export function slotPending(slot: SlotState): boolean {
  const settled = slot.failed || slot.missing || (slot.data && !slot.placeholder && !slot.fetching)
  return slot.wanted && (!slot.allowed || !settled)
}

/**
 * A {@link QueryQueue} for each state of the global filters (the URL filters), for a page provider.
 * - A filter change changes the keys of the queries. A new queue counts each slot as waiting again, so the page starts at most `limit` queries, as on a first load. A queue that lives as long as the page keeps the "settled" reports of the old filters, and each slot starts at once.
 * - <agent>`filterState` is the cache key of the `useMemo`, although the factory does not read it. Keep it in the dependency list, also when a lint rule calls it unnecessary.</agent>
 * - The key is the JSON of the filters, not the minute-rounded bounds, so the queue stays the same while the URL stays the same.
 */
export function useFilterQueue<Slot extends string>(order: readonly Slot[], limit: number): QueryQueue<Slot> {
  const filterState = JSON.stringify(useGlobalFilters())
  return useMemo(() => new QueryQueue(order, limit), [filterState, order, limit])
}

const QueueContext = createContext<QueryQueue | null>(null)
export const QueryQueueProvider = QueueContext.Provider

/**
 * {@link useSavedQuery} behind the gate of its page ({@link QueryQueue}). Outside a provider it runs at once.
 * - `enabled: false` takes the slot out of the queue: a card that does not need its query now.
 */
export function useQueuedQuery(slot: string, name: string, options: SavedQueryOptions = {}) {
  const queue = useContext(QueueContext)
  useSyncExternalStore(queue?.subscribe ?? noSubscribe, queue?.snapshot ?? zero)
  const wanted = options.enabled ?? true
  const allowed = queue ? queue.allowed(slot) : true
  const state = useSavedQuery(name, { ...options, enabled: wanted && allowed })
  const pending = slotPending({
    wanted,
    allowed,
    failed: Boolean(state.error ?? state.catalogError),
    missing: state.missing,
    data: state.data !== undefined,
    placeholder: state.isPlaceholderData,
    fetching: state.isFetching,
  })
  useEffect(() => {
    queue?.report(slot, pending)
  }, [queue, slot, pending])
  useEffect(() => () => queue?.report(slot, false), [queue, slot])
  return state
}

const noSubscribe = () => () => undefined
const zero = () => 0
