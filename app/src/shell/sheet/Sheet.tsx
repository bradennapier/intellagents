import './sheet.css'
import { useRouterState } from '@tanstack/react-router'
import { ChevronLeftIcon, XIcon } from 'lucide-react'
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLightDismiss } from '../phone'

/** How tall a sheet is. */
export const SheetSize = {
  /** The content height, up to 85 dvh. Then the body scrolls. For lists, filters and card content. */
  Content: 'content',
  /** The full visible height (100 dvh). For a search, a long list or a page-like flow. */
  Full: 'full',
} as const
export type SheetSize = (typeof SheetSize)[keyof typeof SheetSize]

export interface SheetProps {
  /** Open state. The sheet opens with `showModal()` when it becomes true. */
  open: boolean
  /** Called once for each close: the close button, a tap on the scrim, Escape, a browser close request, or a change of the page path. Set `open` to false in it. */
  onClose: () => void
  /** The text of the title row. Also the accessible name of the dialog. */
  title: string
  size?: SheetSize
  /** Shows a back button before the title. Use it for a second level of content in the same sheet. */
  onBack?: (() => void) | undefined
  /** Controls in the title row, between the title and the close button. Give each one a 44 px target (`icon-button`). */
  actions?: ReactNode
  /** An extra class on the `<dialog>`, for content rules of one sheet. Do not change the size or the motion with it. */
  className?: string
  children: ReactNode
}

/**
 * The one bottom sheet of the app (mobile/MOBILE.md "Shell" item 4). A modal `<dialog>` from the bottom edge with a title row, a close button, its own scroll, the bottom safe area and a scrim.
 * - Closes with the close button, a tap on the scrim ({@link useLightDismiss}, on `click`, so the tap does not reach the page below), Escape, the browser close request (the Android Back gesture) and a change of the page path (the iOS Back swipe goes back in history).
 * - Focus moves into the sheet (the browser's dialog focus rules) and returns to the control that had it at open.
 * - 180 ms slide and scrim fade, none under `prefers-reduced-motion: reduce`.
 * - Use it for local state: render `<Sheet open={…}>` next to the button that opens it. For content that needs no caller state, {@link openSheet} is shorter.
 *
 * <agent>
 * - Every lane uses this component. Do not build a second sheet, drawer or bottom panel (MOBILE.md rule 3). The command palette, the Ask dock and the session tree drawer keep their own dialogs, with the sheet look on a phone. All of them close on the scrim through {@link useLightDismiss}.
 * - Nesting: a `<Sheet>` inside a `<Sheet>` opens a second modal dialog over the first. To replace the content in place with a back button, use `onBack`, or {@link pushSheet} with the imperative API.
 * - The page behind keeps its scroll position: no `overflow: hidden` on the root (modern-web-guidance "prevent-page-scroll-under-modal-dialog"). `sheet.css` contains the scroll.
 * - Tall content: the body scrolls, never the dialog. Sticky parts inside the body stick to the body top.
 * </agent>
 */
export function Sheet({
  open,
  onClose,
  title,
  size = SheetSize.Content,
  onBack,
  actions,
  className,
  children,
}: SheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const openRef = useRef(open)
  openRef.current = open
  const titleId = useId()
  const dismiss = useLightDismiss()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const pathRef = useRef(pathname)
  pathRef.current = pathname
  /** The page path at open. A different path closes the sheet: the user went to another page. */
  const openedAt = useRef(pathname)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      opener.current =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : null
      openedAt.current = pathRef.current
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (open && pathname !== openedAt.current) closeRef.current()
  }, [open, pathname])

  useEffect(
    () => () => {
      if (dialogRef.current?.open) dialogRef.current.close()
    },
    [],
  )

  return (
    <dialog
      ref={dialogRef}
      className={className ? `sheet ${className}` : 'sheet'}
      data-size={size}
      aria-labelledby={titleId}
      {...dismiss}
      onClose={(event) => {
        if (event.currentTarget.open) return
        const target = opener.current
        opener.current = null
        if (target?.isConnected) target.focus({ preventScroll: true })
        if (openRef.current) closeRef.current()
      }}
    >
      <div className="sheet-panel">
        <header className="sheet-head">
          {onBack ? (
            <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
              <ChevronLeftIcon aria-hidden />
            </button>
          ) : null}
          <h2 id={titleId} className="sheet-title" tabIndex={-1}>
            {title}
          </h2>
          {actions}
          <button
            type="button"
            className="icon-button"
            aria-label={`Close ${title}`}
            onClick={() => dialogRef.current?.close()}
          >
            <XIcon aria-hidden />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </dialog>
  )
}

/** One level of the imperative sheet ({@link openSheet}). */
export interface SheetEntry {
  title: string
  size?: SheetSize
  /**
   * The body. Rendered inside the shell, under the router, so a component in it can read the URL, queries and stores with hooks.
   * - It does not see the caller's local React state: pass values in props at open time, or use a `<Sheet>` next to the caller.
   */
  content: ReactNode
}

let stack: readonly SheetEntry[] = []
let opening = 0
const listeners = new Set<() => void>()
const setStack = (next: readonly SheetEntry[]) => {
  if (!stack.length && next.length) opening++
  stack = next
  for (const listener of listeners) listener()
}

/** Opens the shared sheet with one level of content. It replaces any open content. */
export const openSheet = (entry: SheetEntry): void => setStack([entry])
/** Adds a level over the open content, with a back button to the level below. Opens the sheet when it is closed. */
export const pushSheet = (entry: SheetEntry): void => setStack([...stack, entry])
/** Replaces the top level and keeps the levels below it. */
export const replaceSheet = (entry: SheetEntry): void => setStack([...stack.slice(0, -1), entry])
/** Goes back one level, or closes the sheet from the first level. */
export const popSheet = (): void => setStack(stack.slice(0, -1))
/** Closes the shared sheet and drops every level. */
export const closeSheet = (): void => setStack([])

const useSheetStack = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => stack,
    () => stack,
  )

/**
 * The host of the imperative sheet ({@link openSheet}). `AppShell` mounts it once.
 * - The `key` of the body changes per level, so a push or a pop starts the new level at its top and with fresh state.
 */
export function SheetHost() {
  const entries = useSheetStack()
  const top = entries.at(-1)
  const session = opening
  const last = useRef({ entry: top, depth: entries.length, opening: session })
  const levelRef = useRef<HTMLDivElement>(null)
  const [exited, setExited] = useState(-1)
  const previousDepth = last.current.depth
  const depth = top ? entries.length : previousDepth
  const direction =
    top && session === last.current.opening && previousDepth > 0 && depth !== previousDepth
      ? depth > previousDepth
        ? 'forward'
        : 'backward'
      : undefined
  const shown = top ?? (exited === session ? undefined : last.current.entry)
  useLayoutEffect(() => {
    const level = levelRef.current
    const dialog = level?.closest('dialog')
    if (top) {
      const newLevel = direction || session !== last.current.opening
      last.current = { entry: top, depth, opening: session }
      if (newLevel && level?.parentElement) level.parentElement.scrollTop = 0
      if (direction) dialog?.querySelector<HTMLElement>('.sheet-title')?.focus({ preventScroll: true })
      return
    }

    // Keep the subtree mounted while the dialog leaves the top layer. A reopen cancels this cleanup.
    if (!last.current.entry) return
    let live = true
    const release = () => {
      if (!live || stack.length) return
      last.current = { entry: undefined, depth: 0, opening: session }
      setExited(session)
    }
    const transitions = dialog?.getAnimations().filter((animation) => 'transitionProperty' in animation) ?? []
    if (transitions.length) void Promise.allSettled(transitions.map((animation) => animation.finished)).then(release)
    else release()
    return () => {
      live = false
    }
  }, [top, depth, direction, session])
  return (
    <Sheet
      open={top !== undefined}
      onClose={closeSheet}
      title={shown?.title ?? ''}
      size={shown?.size ?? SheetSize.Content}
      onBack={entries.length > 1 ? popSheet : undefined}
    >
      <div ref={levelRef} key={`${session}-${depth}`} className="sheet-level" data-direction={direction}>
        {shown?.content}
      </div>
    </Sheet>
  )
}
