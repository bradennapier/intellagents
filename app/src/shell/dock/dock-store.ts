import { useSyncExternalStore } from 'react'

/** How the dock dialog is shown. {@link applyDockMode} in `Dock.tsx` is the one place that opens and switches it. */
export const DockMode = {
  /** Not shown. */
  Closed: 'closed',
  /** 900 px and wider: `show()`, non-modal, in the shell's third grid column. */
  Docked: 'docked',
  /** Narrower: `showModal()`, a full-screen sheet. */
  Sheet: 'sheet',
  /** `?ask=` is in the URL: `showModal()`, large, over the current page, with the thread list beside the thread. Under 900 px it is full screen. */
  Expanded: 'expanded',
} as const
export type DockMode = (typeof DockMode)[keyof typeof DockMode]

/** The two share toggles of the composer. */
export const ShareKey = {
  /** The effective global filters. Off: the request has no `filters`, and the filter keys leave `context.route` and `focus.params`. */
  Filters: 'filters',
  /** The page: route, session, part and focus. Off: the request has no `context`. */
  Page: 'page',
} as const
export type ShareKey = (typeof ShareKey)[keyof typeof ShareKey]

/** True: the agent receives that part. */
export type ShareState = Readonly<Record<ShareKey, boolean>>

const SHARE_DEFAULT: ShareState = { [ShareKey.Filters]: true, [ShareKey.Page]: true }

/**
 * Share toggle store, for this tab only. It is not persisted, so a reload or a new thread shows both chips on again.
 * <agent>A module store read with `useSyncExternalStore`, as in `../agent-context.ts`. `useAskAbout()` there calls {@link setShare} for the page chip.</agent>
 */
let share: ShareState = SHARE_DEFAULT
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emit(next: ShareState): void {
  if (next[ShareKey.Filters] === share[ShareKey.Filters] && next[ShareKey.Page] === share[ShareKey.Page]) return
  share = next
  for (const listener of listeners) listener()
}

export const getShare = (): ShareState => share

export function setShare(key: ShareKey, on: boolean): void {
  emit({ ...share, [key]: on })
}

export function toggleShare(key: ShareKey): void {
  setShare(key, !share[key])
}

/** Both chips on. The dock calls it when the open thread changes. */
export function resetShare(): void {
  emit(SHARE_DEFAULT)
}

export function useShare(): ShareState {
  return useSyncExternalStore(subscribe, getShare, getShare)
}

const THREAD_KEY = 'idb.dock.thread'

/**
 * The thread that the dock shows. The dock body sets it; the dock head reads it when the user expands the dock.
 * `undefined` is a new thread.
 */
let dockThread: string | undefined

export const getDockThread = (): string | undefined => dockThread

/**
 * Sets the dock thread. `persist` also writes it to `localStorage`, so a reload reopens it. Demo mode passes `false`: its fixture ids do not exist on the server.
 * Storage can be missing or throw (private window, blocked site data): the id then lasts for this page only.
 */
export function setDockThread(threadId: string | undefined, persist: boolean): void {
  dockThread = threadId
  if (!persist) return
  try {
    if (threadId) window.localStorage.setItem(THREAD_KEY, threadId)
    else window.localStorage.removeItem(THREAD_KEY)
  } catch {
    /* Storage is blocked. */
  }
}

export function loadDockThread(): string | undefined {
  try {
    return window.localStorage.getItem(THREAD_KEY) || undefined
  } catch {
    return undefined
  }
}
