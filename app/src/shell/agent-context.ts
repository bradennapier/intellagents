import { useRouter, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { setShare, ShareKey } from './dock/dock-store'

/** What "Ask about this" points at. */
export const AgentFocusKind = {
  /** A chart on Home or Charts. */
  Chart: 'chart',
  /** A search result list or one result. */
  Search: 'search',
  /** A whole session. */
  Session: 'session',
  /** A data card, for example a table of top sessions. */
  Card: 'card',
} as const
export type AgentFocusKind = (typeof AgentFocusKind)[keyof typeof AgentFocusKind]

export interface AgentFocus {
  kind: AgentFocusKind
  title: string
  /** The saved query behind the card or chart, so the agent can run it again. */
  queryName?: string
  /** The params that query ran with, after filter projection. */
  params?: Readonly<Record<string, unknown>>
  /** A few lines about the rows on screen. Keep it short: the whole context is capped at 8 KB (U4). */
  summary?: string
}

/**
 * What the dock sends with every message (spec unified-explorer U4).
 * - `route` is always set. `sessionId` and `partUid` come from the view through {@link usePublishPageContext}.
 * - "Ask about this" adds or replaces `focus` ({@link useAskAbout}).
 */
export interface AgentContext {
  /** Path and search of the current page. */
  route: string
  sessionId?: string
  /** The part the user selected, else the part at the top of the reader viewport. */
  partUid?: string
  focus?: AgentFocus
}

/** What a view publishes about its screen. */
export interface PageContext {
  sessionId?: string
  partUid?: string
}

interface DockSnapshot {
  page: PageContext
  focus: AgentFocus | undefined
  /** The page path where "Ask about this" set the focus. On any other page the focus does not count: it must not tell the agent what "this" is on another page. */
  focusPath: string | undefined
  /** True while the dock is open (wide: the right column; narrow: the full-screen sheet). */
  dockOpen: boolean
}

/**
 * Module store for the page context, the focus and the dock open state.
 *
 * <agent>
 * - One store for the whole tab, read with `useSyncExternalStore`. No React context: the dock, the palette and every view read it without a provider.
 * - The dock open state is persisted by `src/shell/dock/dock-state.ts`, which calls {@link setDockOpen}. This file stays free of `localStorage`.
 * - Views publish, the dock reads (`dock/request-context.ts` builds the request; `dock/dock-store.ts` holds the share chips). Do not add view-specific fields here; put them in `focus.params`.
 * </agent>
 */
let snapshot: DockSnapshot = { page: {}, focus: undefined, focusPath: undefined, dockOpen: false }
const listeners = new Set<() => void>()

function update(patch: Partial<DockSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = () => snapshot

/** Runs a dock state change on screen. `apply` sets the state; it is safe to call when the state already equals `open`. */
export type DockTransition = (open: boolean, apply: () => void) => void
let dockTransition: DockTransition | undefined

/**
 * The dock registers how its open state changes on screen (`shell/dock/Dock.tsx`: the panel slides out before a close; an open cancels a pending close).
 * Without a registered runner (before the dock mounts) the change applies at once.
 */
export function registerDockTransition(run: DockTransition): () => void {
  dockTransition = run
  return () => {
    if (dockTransition === run) dockTransition = undefined
  }
}

/** Opens or closes the dock. The dock shell persists the value and shows or hides itself. */
export function setDockOpen(open: boolean): void {
  const apply = () => {
    if (snapshot.dockOpen !== open) update({ dockOpen: open })
  }
  if (dockTransition) dockTransition(open, apply)
  else apply()
}

export function useDockOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => snapshot.dockOpen,
    () => false,
  )
}

/** Clears the "Ask about this" focus, for example when the user removes its chip. */
export function clearAgentFocus(): void {
  if (snapshot.focus !== undefined) update({ focus: undefined, focusPath: undefined })
}

/**
 * A view calls this to publish what is on screen. The values clear when the view unmounts.
 * Pass primitives, not a new object per render: the effect runs when `sessionId` or `partUid` changes.
 */
export function usePublishPageContext({ sessionId, partUid }: PageContext): void {
  useEffect(() => {
    const page: PageContext = { ...(sessionId ? { sessionId } : {}), ...(partUid ? { partUid } : {}) }
    update({ page })
    return () => {
      if (snapshot.page === page) update({ page: {} })
    }
  }, [sessionId, partUid])
}

/** The context the dock sends with each message. */
export function usePageContext(): AgentContext {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const route = useRouterState({ select: (router) => `${router.location.pathname}${router.location.searchStr}` })
  const pathname = useRouterState({ select: (router) => router.location.pathname })
  const focus = state.focus && state.focusPath === pathname ? state.focus : undefined
  return useMemo(() => ({ route, ...state.page, ...(focus ? { focus } : {}) }), [route, state.page, focus])
}

/**
 * Returns a function that sets the focus and opens the dock: the "Ask about this" action of every card, chart and result.
 * It also turns the page chip on: the user asks about the page explicitly.
 */
export function useAskAbout(): (focus: AgentFocus) => void {
  const router = useRouter()
  return useCallback(
    (focus: AgentFocus) => {
      update({ focus, focusPath: router.state.location.pathname })
      setShare(ShareKey.Page, true)
      setDockOpen(true)
    },
    [router],
  )
}
