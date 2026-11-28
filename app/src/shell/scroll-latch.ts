/**
 * @packageDocumentation The inner-scroll latch: one wheel gesture scrolls one scroll container.
 *
 * <agent>
 * - The owner's rule (REQUEST.md, "inner-scroll aware"): a wheel gesture is a run of wheel events with gaps under {@link LATCH_DELAY_MS}.
 *   - At the first event, the innermost container under the pointer that can scroll in the wheel direction is latched.
 *   - While the gesture lasts, a nested container under the pointer never takes the scroll, and the latched one never passes it to its parent at its edge.
 *   - After the delay, a new gesture picks again: a nested container at its edge in the wheel direction passes the scroll to its parent, and scrolls itself in the other direction.
 * - Native scrolling stays on the compositor thread: the wheel listener is passive. The latch only sets 2 attributes, and CSS (`shell.css` "Inner-scroll latch") does the rest:
 *   - `data-wheel-latched="x|y"` on the latched element: `overscroll-behavior-<axis>: contain`, so the browser does not chain the scroll to the parent.
 *   - Its children get `pointer-events: none` (inherited), so the browser hit-tests the latched element itself and scrolls it, whatever nested container is under the pointer.
 * - A pointer move of {@link POINTER_RELEASE_PX} or more ends the gesture at once, so hover and clicks come back as soon as the user moves the mouse to act.
 * - Ctrl or Cmd with the wheel (zoom) ends the gesture and is never latched. An element with `data-wheel-latch="off"` (a zoomable timeline) is never latched.
 * </agent>
 */

/** The pause in ms that ends a wheel gesture. A mouse wheel sends a notch about every 16 to 80 ms, and momentum events keep coming while a trackpad glides. */
export const LATCH_DELAY_MS = 250

/** A pointer move of this many CSS px from where the gesture started ends it, so the next click reaches its target. */
export const POINTER_RELEASE_PX = 6

/** The attribute that marks the latched element. Its value is the latched {@link ScrollAxis}. */
export const LATCHED_ATTR = 'data-wheel-latched'

/** The opt-out attribute: `data-wheel-latch="off"` on an element that handles the wheel itself. */
export const LATCH_OPT_OUT_ATTR = 'data-wheel-latch'

/** The direction a wheel event scrolls. */
export const ScrollAxis = {
  /** Up and down. */
  Y: 'y',
  /** Sideways: a horizontal wheel, a sideways trackpad swipe, or Shift with a vertical wheel. */
  X: 'x',
} as const
export type ScrollAxis = (typeof ScrollAxis)[keyof typeof ScrollAxis]

/** What the latch needs to know about one scroll container. The DOM form is {@link domScroller}. Tests use plain objects. */
export interface Scroller<T> {
  node: T
  /** True when the container can still move in this direction on this axis (it is not at that edge). */
  canScroll(axis: ScrollAxis, sign: 1 | -1): boolean
  /** True when the author set `overscroll-behavior` contain or none on this axis: the browser does not chain past it. */
  containsChain(axis: ScrollAxis): boolean
}

/**
 * The container that the browser scrolls for the first wheel event of a gesture: the innermost one that can move in the wheel direction.
 * - The chain stops at a container that contains its overscroll (its own `overscroll-behavior`), as the browser chain does.
 * - When no container can move, the outermost one is latched: the gesture then moves nothing, as natively, but a reversal inside the gesture moves it.
 * @param chain scroll containers from the innermost (under the pointer) to the outermost (the document).
 */
export function pickLatch<T>(chain: readonly Scroller<T>[], axis: ScrollAxis, sign: 1 | -1): T | null {
  for (const scroller of chain) {
    if (scroller.canScroll(axis, sign)) return scroller.node
    if (scroller.containsChain(axis)) return scroller.node
  }
  return chain.at(-1)?.node ?? null
}

/** One wheel event, as the gesture controller sees it. */
export interface WheelStep<T> {
  axis: ScrollAxis
  sign: 1 | -1
  /** Ctrl or Cmd is down: a zoom, not a scroll. */
  zoom: boolean
  /** The event target is inside an element with `data-wheel-latch="off"`. */
  optedOut: boolean
  /** The pointer position in CSS px, for {@link POINTER_RELEASE_PX}. */
  x: number
  y: number
  /** The scroll containers under the pointer, innermost first. Called only when a gesture starts. */
  chain: () => readonly Scroller<T>[]
}

/** The calls that apply a latch. The DOM installer marks elements. Tests record the calls. */
export interface LatchEffects<T> {
  latch(node: T, axis: ScrollAxis): void
  release(node: T): void
}

/** The timer functions of the controller, so tests can pass fake ones. */
export interface LatchTimers {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const browserTimers: LatchTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** The state of the gesture controller that tests and diagnostics can read. */
export interface LatchState<T> {
  /** The latched container, or null between gestures. */
  latched: T | null
  axis: ScrollAxis | null
}

/**
 * The wheel gesture state machine. It owns one timer: each wheel event restarts it, and its end releases the latch.
 * @param effects what to do when a container is latched or released.
 */
export function createWheelLatch<T>(
  effects: LatchEffects<T>,
  timers: LatchTimers = browserTimers,
  delay = LATCH_DELAY_MS,
) {
  let latched: T | null = null
  let axis: ScrollAxis | null = null
  let timer: unknown = null
  let origin = { x: 0, y: 0 }

  const release = () => {
    if (timer !== null) timers.clear(timer)
    timer = null
    if (latched !== null) effects.release(latched)
    latched = null
    axis = null
  }

  return {
    /** Handles one wheel event. Returns the latched container after the event (null when the event is not latched). */
    wheel(step: WheelStep<T>): T | null {
      if (step.zoom) {
        release()
        return null
      }
      if (latched === null) {
        if (step.optedOut) return null
        const node = pickLatch(step.chain(), step.axis, step.sign)
        if (node === null) return null
        latched = node
        axis = step.axis
        origin = { x: step.x, y: step.y }
        effects.latch(node, step.axis)
      }
      if (timer !== null) timers.clear(timer)
      timer = timers.set(release, delay)
      return latched
    },
    /** Ends the gesture when the pointer moved far enough from where it started. */
    pointerMove(x: number, y: number) {
      if (latched !== null && Math.hypot(x - origin.x, y - origin.y) >= POINTER_RELEASE_PX) release()
    },
    /** Ends the gesture now (a pointer press, a key, a lost window focus). */
    release,
    state(): LatchState<T> {
      return { latched, axis }
    },
  }
}

/** The axis and sign of a wheel event. A sideways delta larger than the vertical one, or Shift with only a vertical delta, scrolls sideways. */
export function wheelDirection(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'shiftKey'>): {
  axis: ScrollAxis
  sign: 1 | -1
} {
  const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY) || (event.shiftKey && event.deltaX === 0)
  const delta = sideways ? (event.deltaX === 0 ? event.deltaY : event.deltaX) : event.deltaY
  return { axis: sideways ? ScrollAxis.X : ScrollAxis.Y, sign: delta < 0 ? -1 : 1 }
}

const SCROLLING = new Set(['auto', 'scroll', 'overlay'])
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta'])
const CONTAINING = new Set(['contain', 'none'])

/** The DOM form of a {@link Scroller}. The document scroller (`document.scrollingElement`) always counts as a container. */
export function domScroller(element: Element): Scroller<Element> {
  const style = getComputedStyle(element)
  return {
    node: element,
    canScroll(axis, sign) {
      if (axis === ScrollAxis.Y)
        return sign < 0 ? element.scrollTop > 0 : element.scrollTop + element.clientHeight < element.scrollHeight - 1
      return sign < 0 ? element.scrollLeft > 0 : element.scrollLeft + element.clientWidth < element.scrollWidth - 1
    },
    containsChain(axis) {
      return CONTAINING.has(axis === ScrollAxis.Y ? style.overscrollBehaviorY : style.overscrollBehaviorX)
    },
  }
}

/** True for an element that scrolls its overflow on this axis and has overflow to scroll. */
function isScrollContainer(element: Element, axis: ScrollAxis): boolean {
  const style = getComputedStyle(element)
  if (axis === ScrollAxis.Y) return SCROLLING.has(style.overflowY) && element.scrollHeight > element.clientHeight + 1
  return SCROLLING.has(style.overflowX) && element.scrollWidth > element.clientWidth + 1
}

/** The scroll containers on the event path on one axis, innermost first, ending with the document scroller. */
export function scrollChain(path: readonly EventTarget[], axis: ScrollAxis, root: Element | null): Scroller<Element>[] {
  const chain: Scroller<Element>[] = []
  for (const target of path) {
    if (!(target instanceof Element) || target === root) continue
    if (isScrollContainer(target, axis)) chain.push(domScroller(target))
  }
  if (root) chain.push(domScroller(root))
  return chain
}

/**
 * Installs the latch on a window. Call once (`AppShell`). Returns the uninstall function.
 * - Every listener is passive and on the capture phase: the latch never delays or cancels a scroll.
 */
export function installScrollLatch(view: Window = window): () => void {
  const doc = view.document
  const controller = createWheelLatch<Element>({
    latch: (node, axis) => node.setAttribute(LATCHED_ATTR, axis),
    release: (node) => node.removeAttribute(LATCHED_ATTR),
  })
  const onWheel = (event: WheelEvent) => {
    const { axis, sign } = wheelDirection(event)
    const target = event.target instanceof Element ? event.target : null
    controller.wheel({
      axis,
      sign,
      zoom: event.ctrlKey || event.metaKey,
      optedOut: target?.closest(`[${LATCH_OPT_OUT_ATTR}="off"]`) != null,
      x: event.clientX,
      y: event.clientY,
      chain: () => scrollChain(event.composedPath(), axis, doc.scrollingElement),
    })
  }
  const onPointerMove = (event: PointerEvent) => controller.pointerMove(event.clientX, event.clientY)
  const release = () => controller.release()
  /** A key ends the gesture, except a modifier held for the wheel (Shift scrolls sideways, and the key repeats while it is held). */
  const onKeyDown = (event: KeyboardEvent) => {
    if (!MODIFIER_KEYS.has(event.key)) release()
  }
  const options = { capture: true, passive: true } as const
  view.addEventListener('wheel', onWheel, options)
  view.addEventListener('pointermove', onPointerMove, options)
  view.addEventListener('pointerdown', release, options)
  view.addEventListener('keydown', onKeyDown, options)
  view.addEventListener('blur', release)
  return () => {
    release()
    view.removeEventListener('wheel', onWheel, options)
    view.removeEventListener('pointermove', onPointerMove, options)
    view.removeEventListener('pointerdown', release, options)
    view.removeEventListener('keydown', onKeyDown, options)
    view.removeEventListener('blur', release)
  }
}
