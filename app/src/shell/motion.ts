import type { AnyRouter } from '@tanstack/react-router'
import { type CSSProperties, useSyncExternalStore } from 'react'
import { stripBase } from './nav'

/** The shared elements that morph across a route change (spec "Motion rule"). */
export const SharedElement = {
  /** A session row's title, and the reader header (U2). The router arms it on the way back from a session. */
  SessionTitle: 'session-title',
  /** A chart card on Home, and its Compare or Trends view (U3, U7). */
  ChartCard: 'chart-card',
  /** A tag on the Saved page, and the header of its session list (`/sessions?tag=`, U2). */
  Tag: 'tag',
} as const
export type SharedElement = (typeof SharedElement)[keyof typeof SharedElement]

/** `view-transition-class` of every shared element, for the timing in `motion.css`. */
export const SHARED_CLASS = 'shared'

/**
 * The `view-transition-name` of one shared element: `<kind>-<id>`, with every character outside `[A-Za-z0-9-]` written as `_` plus 4 hex digits.
 * The encoding is one-to-one, so two ids never share a name, and the result is always a valid CSS identifier.
 */
export function transitionName(kind: SharedElement, id: string): string {
  let encoded = ''
  for (const char of id) {
    if (/[A-Za-z0-9-]/.test(char)) encoded += char
    else
      for (let index = 0; index < char.length; index += 1)
        encoded += `_${char.charCodeAt(index).toString(16).padStart(4, '0')}`
  }
  return `${kind}-${encoded}`
}

let armed: string | null = null
let armedElement: HTMLElement | null = null
const listeners = new Set<() => void>()

function setArmed(name: string | null): void {
  armed = name
  for (const listener of listeners) listener()
}

function disarm(): void {
  armedElement?.style.removeProperty('view-transition-name')
  armedElement?.style.removeProperty('view-transition-class')
  armedElement = null
  setArmed(null)
}

/**
 * Names one shared element pair for the next route transition only (modern-web-guidance "same-document-transitions": one element per name, cleaned up after `finished`).
 * - Call it in the click handler of the source, before the navigation. Pass the source element: its name is set at once, so the old snapshot has it.
 * - The destination reads the armed name with {@link useSharedElement}.
 * - The router clears it after the transition ({@link installSharedElements}).
 */
export function armSharedElement(kind: SharedElement, id: string, element?: HTMLElement | null): void {
  const name = transitionName(kind, id)
  if (element) {
    element.style.setProperty('view-transition-name', name)
    element.style.setProperty('view-transition-class', SHARED_CLASS)
    armedElement = element
  }
  setArmed(name)
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The style that names this element while its pair is armed, else `undefined`.
 * Use it on ONE element per page for an id: two elements with one name skip the whole transition.
 */
export function useSharedElement(kind: SharedElement, id: string | undefined): CSSProperties | undefined {
  const current = useSyncExternalStore(
    subscribe,
    () => armed,
    () => null,
  )
  if (!id || current !== transitionName(kind, id)) return undefined
  return { viewTransitionName: current, viewTransitionClass: SHARED_CLASS } as CSSProperties
}

const SESSION_PATH = /^\/session\/([^/]+)/

/**
 * Router glue for shared elements:
 * - Leaving `/session/<id>` for another path arms that session's title, so the row on the list page takes the morph back (the old `app.js` hashchange handler).
 * - After each navigation the armed name clears once the active view transition finishes. TanStack returns only `updateCallbackDone`, so this reads `document.activeViewTransition`, with a 1 s timer where the browser lacks it.
 */
export function installSharedElements(router: AnyRouter): () => void {
  const offBefore = router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation, pathChanged }) => {
    if (!pathChanged || !fromLocation) return
    const id = SESSION_PATH.exec(stripBase(fromLocation.pathname))?.[1]
    if (id && !SESSION_PATH.test(stripBase(toLocation.pathname)))
      armSharedElement(SharedElement.SessionTitle, decodeURIComponent(id))
  })
  const offResolved = router.subscribe('onResolved', () => {
    if (armed === null) return
    const active = (document as Document & { activeViewTransition?: ViewTransition | null }).activeViewTransition
    if (active) void active.finished.finally(disarm)
    else setTimeout(disarm, 1000)
  })
  return () => {
    offBefore()
    offResolved()
  }
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The view transition type of a switch between 2 views of one page. `motion.css` fades the page for this type only. */
export const VIEW_SWITCH_TYPE = 'view-switch'

/**
 * The `viewTransition` of a link that swaps one view of a page for another: the tabs of a session, the switch of the run trace.
 * - The path stays the same on such a link, so the router's default starts no transition (`router.tsx` `defaultViewTransition`).
 * - With this, the page fades to the new view in {@link VIEW_SWITCH_TYPE}, and an element with its own `view-transition-name` (the line under the current tab) moves to its new place.
 * - False with reduced motion: the view swaps at once.
 */
export const viewSwitchTransition = (): false | { types: string[] } =>
  reducedMotion() ? false : { types: [VIEW_SWITCH_TYPE] }

/**
 * Runs a component update inside a view transition scoped to `scope` (modern-web-guidance "scoped-component-transitions").
 * - The rest of the page stays usable, and two components can animate at once.
 * - No element-scoped transitions, or reduced motion: the update runs at once, with no animation. A document transition is not a fallback.
 * - Navigation and chart updates wait for two draw frames. Set `waitForPaint: false` when the callback commits synchronously.
 */
export function scopedTransition(
  scope: Element | null,
  update: () => unknown,
  { waitForPaint = true } = {},
): ViewTransition | null {
  if (!scope?.startViewTransition || reducedMotion()) {
    void update()
    return null
  }
  const transition = scope.startViewTransition(async () => {
    await update()
    if (waitForPaint)
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  transition.ready.catch(() => {})
  return transition
}
