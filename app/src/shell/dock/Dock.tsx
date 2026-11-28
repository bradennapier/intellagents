import './dock.css'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { Maximize2Icon, PanelRightIcon, RotateCwIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import {
  type CSSProperties,
  type KeyboardEvent,
  lazy,
  type PointerEvent,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { registerDockTransition, setDockOpen, useDockOpen } from '../agent-context'
import { announce } from '../announce'
import { AskParam, withAsk } from '../root-search'
import { useLightDismiss, usePhone } from '../phone'
import { useMediaQuery } from '../useMediaQuery'
import { DockMode, getDockThread } from './dock-store'
import { clampDockWidth, DOCK_SHEET_MAX_VIEWPORT, DOCK_WIDTH_PRESETS, maxDockWidth, nextPreset } from './dock-state'
import { isChunkLoadError, reloadPage, RenderBoundary, type RenderFailure } from './render-boundary'
import { useVisualViewportBox } from './visual-viewport'

export { DockMode } from './dock-store'

/**
 * The Ask body loads on the first open, so pages without the dock never download assistant-ui, Streamdown, Shiki or Mermaid.
 * <agent>A {@link RenderBoundary} with {@link DockProblem} wraps it: a failed import or a render error stays in the dock and never reaches the route error view.</agent>
 */
const AskDock = lazy(() => import('../../ask/AskDock').then((module) => ({ default: module.AskDock })))

export const DOCK_ID = 'agent-dock'

const KEY_STEP = 24
/** Pointer travel before a press counts as a drag and not a click (modern-web-guidance "drag"). */
const DRAG_THRESHOLD = 4

const presetName = (width: number) => {
  const index = DOCK_WIDTH_PRESETS.findIndex((preset) => Math.abs(preset - width) < 4)
  return index === 0 ? 'narrow' : index === 1 ? 'medium' : index === 2 ? 'wide' : 'custom'
}

interface ResizeHandleProps {
  width: number
  onWidth: (width: number) => void
}

interface DragState {
  startX: number
  startWidth: number
  moved: boolean
  /** The shell grid: the drag writes `--dock-width` and `data-resizing` on it directly, with no React render per move. */
  shell: HTMLElement
  /** The dock dialog. It needs its own `--dock-width` when it floats over the page: the shell's property does not inherit. */
  dialog: HTMLElement | null
  /** The latest clamped width, applied at most once per animation frame. */
  pending: number
  frame: number
  /** The top bar and the main area, held at their pre-drag width with an inline size until pointer-up. */
  frozen: HTMLElement[]
}

/**
 * The dock's resize handle on its start edge.
 * - A drag sets the width live. A click without a drag steps through three presets: the single-pointer alternative.
 * - Left and Right arrow keys widen and narrow it. The shell's live region names the result, never the pixel value.
 *
 * <agent>
 * - During a drag, `pointermove` only stores the width; one `requestAnimationFrame` writes `--dock-width` (modern-web-guidance "performance": throttle rapid listeners).
 * - The drag freezes the top bar and the main area at their pre-drag width (inline `inline-size`; `data-resizing` clips them in shell.css), so chart containers keep their size and TanStack Charts and `useElementWidth` do not redraw per frame. Never set an inherited property on `.app-shell` here: it restyles every chart node.
 * - Pointer-up removes the freeze and commits the width to React once: the main area lays out once and every chart redraws once.
 * </agent>
 */
function ResizeHandle({ width, onWidth }: ResizeHandleProps) {
  const drag = useRef<DragState | null>(null)
  /** The click event that follows a drag's pointerup must not also step the preset. */
  const suppressClick = useRef(false)

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    const shell = event.currentTarget.closest<HTMLElement>('.app-shell')
    if (event.button !== 0 || !shell) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const shown = clampDockWidth(width)
    drag.current = {
      startX: event.clientX,
      startWidth: shown,
      moved: false,
      shell,
      dialog: event.currentTarget.closest('dialog'),
      pending: shown,
      frame: 0,
      frozen: [],
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current
    if (!state || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const delta = state.startX - event.clientX
    if (!state.moved && Math.abs(delta) < DRAG_THRESHOLD) return
    if (!state.moved) {
      state.moved = true
      event.currentTarget.dataset.dragging = ''
      const body = state.shell.querySelector<HTMLElement>('.shell-body')
      const frozen = `${body?.getBoundingClientRect().width ?? 0}px`
      state.frozen = body
        ? [...body.children].filter((child): child is HTMLElement => child instanceof HTMLElement)
        : []
      for (const child of state.frozen) child.style.inlineSize = frozen
      state.shell.dataset.resizing = ''
    }
    state.pending = clampDockWidth(state.startWidth + delta)
    if (state.frame) return
    state.frame = requestAnimationFrame(() => {
      state.frame = 0
      state.shell.style.setProperty('--dock-width', `${state.pending}px`)
      state.dialog?.style.setProperty('--dock-width', `${state.pending}px`)
    })
  }
  const finish = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current
    drag.current = null
    delete event.currentTarget.dataset.dragging
    if (!state?.moved) return
    cancelAnimationFrame(state.frame)
    state.shell.style.setProperty('--dock-width', `${state.pending}px`)
    state.dialog?.style.setProperty('--dock-width', `${state.pending}px`)
    delete state.shell.dataset.resizing
    for (const child of state.frozen) child.style.removeProperty('inline-size')
    onWidth(state.pending)
    suppressClick.current = true
    announce('Ask resized.')
  }
  const onClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    const max = maxDockWidth()
    const next = nextPreset(Math.min(width, max), max)
    onWidth(next)
    announce(`Ask ${presetName(next)}.`)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowLeft' ? KEY_STEP : event.key === 'ArrowRight' ? -KEY_STEP : 0
    if (!step) return
    event.preventDefault()
    const shown = clampDockWidth(width)
    const next = clampDockWidth(shown + step)
    onWidth(next)
    announce(
      next === shown ? `Ask at its ${step > 0 ? 'widest' : 'narrowest'}.` : step > 0 ? 'Ask wider.' : 'Ask narrower.',
    )
  }

  return (
    <button
      type="button"
      className="dock-resize"
      aria-label="Resize Ask"
      aria-description="Use the Left and Right arrow keys. A click selects the next of 3 widths."
      title="Drag or click to resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onClick={onClick}
      onKeyDown={onKeyDown}
    />
  )
}

/**
 * Remembers what each `[data-keep-scroll]` element shows and returns a function that shows it again.
 * - The attribute value is a selector for the items, for example `.ask-message`. The first item at the top edge keeps the same share of its height above the edge. A pixel offset is not enough: the column width, and so every item height, changes between modes.
 * - Without a matching item, the pixel offset comes back.
 */
function keepScroll(dialog: HTMLDialogElement): () => void {
  const saved = [...dialog.querySelectorAll<HTMLElement>('[data-keep-scroll]')].map((scroller) => {
    const edge = scroller.getBoundingClientRect().top
    const selector = scroller.dataset.keepScroll
    const anchor = selector
      ? [...scroller.querySelectorAll<HTMLElement>(selector)].find((item) => item.getBoundingClientRect().bottom > edge)
      : undefined
    const box = anchor?.getBoundingClientRect()
    return {
      scroller,
      top: scroller.scrollTop,
      anchor,
      hidden: box && box.height > 0 ? (edge - box.top) / box.height : 0,
    }
  })
  return () => {
    for (const { scroller, top, anchor, hidden } of saved) {
      scroller.scrollTop = top
      if (!anchor?.isConnected) continue
      const box = anchor.getBoundingClientRect()
      scroller.scrollTop += box.top - scroller.getBoundingClientRect().top + hidden * box.height
    }
  }
}

/**
 * The one place that opens, closes and switches the dock dialog. Switching modes reopens the same element, so the body keeps its React state.
 * - Docked uses `show()`. Sheet and Expanded use `showModal()`; a switch between those two only changes `data-mode`.
 * - A reopen reads the computed style between `close()` and `showModal()`, so the dialog starts from `display: none` and its `@starting-style` entry runs. The reopen also restores the thread and list scroll positions, which the closed state drops.
 * - Focus: the `[data-autofocus]` control (the composer) after a user action or in a modal mode, else the close button while the body loads. A dock restored at page load (focus on `<body>`) does not take focus.
 */
function applyDockMode(dialog: HTMLDialogElement, mode: DockMode): void {
  if (mode === DockMode.Closed) {
    if (dialog.open) dialog.close()
    return
  }
  const modal = mode !== DockMode.Docked
  if (dialog.open && dialog.matches(':modal') === modal) return
  const userOpened = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
  const restore = keepScroll(dialog)
  if (dialog.open) {
    dialog.close()
    void getComputedStyle(dialog).display
  }
  if (modal) dialog.showModal()
  else dialog.show()
  restore()
  if (modal || userOpened)
    (
      dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog.querySelector<HTMLElement>('[data-dock-close]')
    )?.focus()
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

interface HistoryIndex {
  /** `__TSR_index` of the newest entry without `ask`. */
  plain: number
  /** True when the current `ask` entry was pushed right after {@link HistoryIndex.plain}. Dismissing it then goes back instead of adding an entry. */
  pushed: boolean
}

/**
 * The URL side of the expanded dock: whether `?ask=` is set, and how to remove it.
 * - `dock()` goes back when the app pushed the `ask` entry over the same page, so Back after a dismiss does not land on a copy of the page. Otherwise (a pasted URL) it replaces the entry.
 */
function useAskParam() {
  const router = useRouter()
  const navigate = useNavigate()
  const ask = useRouterState({ select: (state) => (state.location.search as { ask?: string }).ask })
  const index = useRouterState({ select: (state) => state.location.state.__TSR_index })
  const history = useRef<HistoryIndex>({ plain: -1, pushed: false })
  const hadAsk = useRef(false)
  useEffect(() => {
    if (!ask) history.current = { plain: index, pushed: false }
    else if (!hadAsk.current) history.current = { ...history.current, pushed: index === history.current.plain + 1 }
    hadAsk.current = ask !== undefined
  }, [ask, index])

  const dock = useCallback(() => {
    if (history.current.pushed && router.history.canGoBack()) {
      history.current.pushed = false
      router.history.back()
      return
    }
    void navigate({
      to: '.',
      search: ({ ask: _ask, ...rest }: Record<string, unknown>) => rest as never,
      replace: true,
      resetScroll: false,
    })
  }, [navigate, router])

  const expand = useCallback(() => {
    void navigate({
      to: '.',
      search: (previous) => withAsk(previous, getDockThread() ?? AskParam.New) as never,
      resetScroll: false,
    })
  }, [navigate])

  return { expanded: ask !== undefined, dock, expand }
}

function DockLoading() {
  return (
    <div className="dock-loading" role="status">
      Loading Ask.
    </div>
  )
}

/**
 * The dock body when Ask failed to load or to render. The rail and the page stay usable.
 * - A failed chunk (the network dropped, or a deploy removed the old file) needs a page reload: React keeps the failed import ({@link isChunkLoadError}).
 * - Any other error can render again with "Try again".
 */
function DockProblem({ error, reset }: RenderFailure) {
  const chunk = isChunkLoadError(error)
  return (
    <div className="dock-problem" role="alert">
      <TriangleAlertIcon aria-hidden className="dock-problem-icon" />
      <p className="dock-problem-text">
        {chunk
          ? 'Ask did not load. The network dropped, or the app changed on the server. Reload the page to load Ask again. Your threads and replies are saved.'
          : 'Ask stopped because of an error. Your threads and replies are saved.'}
      </p>
      <button type="button" className="dock-problem-action" onClick={chunk ? reloadPage : reset}>
        <RotateCwIcon aria-hidden />
        {chunk ? 'Reload the page' : 'Try again'}
      </button>
    </div>
  )
}

/**
 * The right dock slot of the shell: one `<dialog>` in four modes ({@link DockMode}).
 * - 900 px and wider: a non-modal dialog opened with `show()`; the page stays usable (modern-web-guidance "dialog", Rule 2). From 1280 px it sits in the shell's third grid column, below that it floats over the page.
 * - Narrower: the same element opened with `showModal()`: a full-screen sheet with Esc and back-gesture dismissal (Rule 1).
 * - `?ask=` on any route: the same element, `showModal()` at a large size over the current page, a backdrop tap through {@link useLightDismiss}. Esc, Back, a backdrop click and "Dock to side" return it to the docked state.
 *
 * <agent>
 * - One header row: "Ask", then `.dock-head-slot`, which the lazy body fills through a portal (thread list toggle, thread title, demo badge).
 * - Width: CSS caps the docked column at 35 % of the viewport and floats the panel over the page from 900 to 1280 px (shell.css). Never clamp the stored width on a window resize: it is the user's choice.
 * - Open state lives in `agent-context.ts` (`setDockOpen`), so `useAskAbout()` can open it. Width and open state persist in `dock-state.ts`; the thread id and the share chips live in `dock-store.ts`.
 * - Expanded is derived from `?ask=`, never stored: the rail, the palette, the Saved links and the answer links set `ask` on the current route (`withAsk`). The shell's `?ask=` effect (`AppShell.tsx`) opens the dock.
 * - Focus on open: the `[data-autofocus]` control (the composer). React's `autoFocus` writes no `autofocus` attribute, so `show()` alone would focus the resize handle.
 * - Open and close on wide screens change the layout ONCE; the main area lays out once, so charts redraw once. Never animate `width` or `grid-template-columns`.
 *   - Open: the column appears at once and the panel slides in with a compositor-only `translate` (`@starting-style`, shell.css).
 *   - Close: the panel slides out, then the column goes in one change.
 *   - Expanded: a top-layer entry (scale and opacity from the dock edge, `dock.css`). The docked column stays reserved under it, so the page does not lay out again.
 *   - Not a view transition: traced on `/charts`, an element-scoped transition on `.app-shell` added two full style passes and a capture (about 600 ms) per toggle, and every close aborted ("Prepaint layout check failed", Chrome 147).
 * - Reduced motion closes the dock immediately. Under 900 px the sheet stays in the top layer through its exit.
 * - Under 900 px the modal box follows `visualViewport` ({@link useVisualViewportBox}), so the composer stays above the iOS keyboard. On a phone (`usePhone`) the expanded mode has no "Dock to the side" button: it looks the same as the sheet, and "Close Ask" also removes `?ask=`.
 * - Esc: docked closes through a keydown handler (a non-modal dialog gets no close request; a child that needs Esc calls `preventDefault()`). Sheet closes through `cancel`. Expanded docks through `cancel`, and through `close` when the browser closes it anyway (a repeated Esc without user activation cannot be prevented).
 * </agent>
 */
export function Dock({ width, onWidth }: ResizeHandleProps) {
  const open = useDockOpen()
  const sheet = useMediaQuery(`(width < ${DOCK_SHEET_MAX_VIEWPORT}px)`)
  const phone = usePhone()
  const { expanded, dock, expand } = useAskParam()
  const mode: DockMode = !open
    ? DockMode.Closed
    : expanded
      ? DockMode.Expanded
      : sheet
        ? DockMode.Sheet
        : DockMode.Docked
  const modeRef = useRef(mode)
  modeRef.current = mode
  const [loaded, setLoaded] = useState(open)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [headSlot, setHeadSlot] = useState<HTMLDivElement | null>(null)
  const titleId = useId()
  const closeExpanded = useRef(false)

  useEffect(() => {
    if (open) setLoaded(true)
  }, [open])

  useEffect(() => {
    let request = 0
    const unregister = registerDockTransition((open, apply) => {
      const dialog = dialogRef.current
      if (!open && dialog?.hasAttribute('data-closing')) return
      const current = ++request
      if (open) closeExpanded.current = false
      delete dialog?.dataset.closing
      if (open || !dialog?.open || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        apply()
        return
      }

      dialog.dataset.closing = ''
      const surface = dialog.matches(':modal') ? dialog : dialog.querySelector('.dock-panel')
      const transitions = surface?.getAnimations().filter((animation) => 'transitionProperty' in animation) ?? []
      if (transitions.length === 0) {
        apply()
        return
      }
      void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
        if (current === request) apply()
      })
    })
    return () => {
      request++
      unregister()
    }
  }, [])

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    applyDockMode(dialog, mode)
    if (mode === DockMode.Closed) {
      delete dialog.dataset.closing
      if (closeExpanded.current) dock()
    }
    closeExpanded.current = false
  }, [mode, dock])

  useVisualViewportBox(dialogRef, open && sheet)

  const close = () => {
    closeExpanded.current = expanded
    setDockOpen(false)
  }
  /** Expanded mode only: a tap or a click on the backdrop docks the panel. */
  const dismiss = useLightDismiss(() => {
    if (modeRef.current === DockMode.Expanded) dock()
  })

  return (
    <dialog
      ref={dialogRef}
      id={DOCK_ID}
      className="dock"
      data-mode={mode}
      aria-labelledby={titleId}
      style={{ '--dock-width': `${width}px` } as CSSProperties}
      {...dismiss}
      onCancel={(event) => {
        if (modeRef.current === DockMode.Expanded) {
          event.preventDefault()
          dock()
          return
        }
        event.preventDefault()
        setDockOpen(false)
      }}
      onClose={(event) => {
        if (event.currentTarget.open) return
        if (modeRef.current === DockMode.Expanded) dock()
        else if (modeRef.current !== DockMode.Closed) setDockOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.currentTarget.matches(':modal'))
          setDockOpen(false)
      }}
    >
      <div className="dock-panel">
        <ResizeHandle width={width} onWidth={onWidth} />
        <div className="dock-head">
          <h2 id={titleId}>Ask</h2>
          <div ref={setHeadSlot} className="dock-head-slot" />
          {mode === DockMode.Expanded && !phone ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Dock to the side"
              title="Dock to the side"
              onClick={dock}
            >
              <PanelRightIcon aria-hidden />
            </button>
          ) : mode === DockMode.Docked ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Expand over the page"
              title="Expand over the page"
              onClick={expand}
            >
              <Maximize2Icon aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button"
            aria-label="Close Ask"
            title="Close Ask"
            data-dock-close=""
            onClick={close}
          >
            <XIcon aria-hidden />
          </button>
        </div>
        {loaded ? (
          <RenderBoundary fallback={DockProblem}>
            <Suspense fallback={<DockLoading />}>
              <AskDock mode={mode} headSlot={headSlot} />
            </Suspense>
          </RenderBoundary>
        ) : null}
      </div>
    </dialog>
  )
}
