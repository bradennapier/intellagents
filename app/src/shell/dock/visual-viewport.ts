import { type RefObject, useEffect } from 'react'

/** Height that the layout viewport must lose before the panel counts as "keyboard open". The iOS toolbar alone changes less than this. */
const KEYBOARD_MIN_PX = 120

/**
 * Fits a full-height panel to the visible area, so its bottom row (the Ask composer) stays above the on-screen keyboard.
 * - Writes `--vv-top` and `--vv-height` (px) on the element. CSS places the panel with them (`dock.css`, "Phone and narrow sheet").
 * - Sets `data-keyboard` while the keyboard covers the bottom edge. CSS then drops the bottom safe-area padding, which the keyboard covers.
 * - With the page zoomed (`visualViewport.scale` not 1) it writes nothing: the panel keeps its full layout height.
 *
 * <agent>
 * - iOS Safari 27.2 does not resize the layout viewport for the keyboard and has no `interactive-widget` (mobile/compat/COMPAT.md). `100dvh` stays the full screen, so only `visualViewport` gives the visible box.
 * - iOS also pans the visual viewport (`offsetTop` > 0) to show a focused field. The panel follows that pan, so its header stays in view.
 * - Chrome emulation has no keyboard. Test with a script that fakes a smaller `visualViewport`; a real iPhone test is still necessary.
 * </agent>
 */
export function useVisualViewportBox(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const element = ref.current
    const viewport = window.visualViewport
    if (!active || !element || !viewport) return
    let frame = 0
    const clear = () => {
      element.style.removeProperty('--vv-top')
      element.style.removeProperty('--vv-height')
      delete element.dataset.keyboard
    }
    const write = () => {
      frame = 0
      if (Math.abs(viewport.scale - 1) > 0.01) {
        clear()
        return
      }
      element.style.setProperty('--vv-top', `${viewport.offsetTop}px`)
      element.style.setProperty('--vv-height', `${viewport.height}px`)
      if (window.innerHeight - viewport.height > KEYBOARD_MIN_PX) element.dataset.keyboard = ''
      else delete element.dataset.keyboard
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(write)
    }
    write()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      clear()
    }
  }, [ref, active])
}
