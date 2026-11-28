import { type MouseEvent, type PointerEvent, useRef } from 'react'
import { useMediaQuery } from './useMediaQuery'

/**
 * The phone condition: a viewport narrower than 720 px. The same value as the `@media (width < 720px)` rules and the phone token block in `ui.css`.
 */
export const PHONE_QUERY = '(width < 720px)'

/**
 * The condition where the shared hover cards render (`HoverCard.tsx`): a pointer that can hover with fine precision.
 * - Where it does not match, the touch form applies: an info button opens the card content in the sheet ({@link HOVER_CARD_QUERY} is false).
 */
export const HOVER_CARD_QUERY = '(hover: hover) and (pointer: fine)'

/** True on a phone ({@link PHONE_QUERY}). Follows a resize or a rotation. */
export const usePhone = (): boolean => useMediaQuery(PHONE_QUERY)

/** True where hover cards render ({@link HOVER_CARD_QUERY}). False means: give the content a tap path, for example `HoverInfoButton`. */
export const useHoverCards = (): boolean => useMediaQuery(HOVER_CARD_QUERY)

/** True when the pointer is outside the dialog box. The dialog is also the target of its own padding and of its `::backdrop`, so a target check is not enough. */
function outsideBox(dialog: HTMLElement, event: { clientX: number; clientY: number }): boolean {
  const box = dialog.getBoundingClientRect()
  return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
}

/**
 * Handlers that close a modal `<dialog>` on a tap or a click on its scrim (a press and a click outside its box).
 * - Spread them on the `<dialog>`. Do not also set `closedby="any"` on it: the native light dismiss closes before the `click`, and WebKit then sends the tap to the page below.
 * - `onDismiss` runs in place of `dialog.close()` when the owner must do more, for example change a URL first.
 * - A dialog that has its own `onClick` calls `onClick` of this hook from it.
 * <agent>
 * - Users: {@link Sheet}, the command palette, the expanded Ask dock, the session tree drawer and the "top sessions and tools" panel. Do not write another copy.
 * - Why `click` and not `pointerup`: after a close on `pointerup`, WebKit hit-tests the `click` of the same tap again and activates the control under the scrim (review M1, `/sessions` "More" sheet). A close in the `click` handler uses that `click`.
 * - Escape and the Android Back gesture still close a modal dialog without `closedby` (the default close request).
 * - A press inside and a release outside (a text selection drag) does not close: the press must be outside too.
 * </agent>
 */
export function useLightDismiss(onDismiss?: (dialog: HTMLDialogElement) => void) {
  const pressedOutside = useRef(false)
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  return {
    onPointerDown: (event: PointerEvent<HTMLDialogElement>) => {
      pressedOutside.current = event.target === event.currentTarget && outsideBox(event.currentTarget, event)
    },
    onClick: (event: MouseEvent<HTMLDialogElement>) => {
      const dialog = event.currentTarget
      const pressed = pressedOutside.current
      pressedOutside.current = false
      if (!pressed || event.target !== dialog || !outsideBox(dialog, event)) return
      event.preventDefault()
      if (dismiss.current) dismiss.current(dialog)
      else dialog.close()
    },
  }
}
