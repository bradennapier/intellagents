/**
 * @packageDocumentation
 * The text tooltip of the app: one HTML tooltip that takes the place of every native `title` tooltip.
 * - Owner rule (2026-11-19): only HTML tooltips show. A native tooltip opened on top of a hover card and covered it.
 * - Call sites keep the plain `title` attribute. While the pointer or keyboard focus is on an element, this module removes its `title` and shows the text in the tooltip. It puts the `title` back when interest ends, so assistive technology still reads it.
 * - An element inside a hover card trigger (`interestfor`) or a `DetailsTooltip` gets no text tooltip: the card is its tooltip.
 *
 * <agent>Do not add a tooltip component for plain text: write `title="…"` and this module shows it. Use `HoverCard` for structured content and `Tip` for a glossary term. An SVG `<title>` child is not covered and makes a native tooltip: give the `<svg>` a `title` attribute and an `aria-label` (see `AgentMarks.tsx`).</agent>
 */
import './text-tip.css'

/**
 * The delay before the tooltip opens for a pointer, in milliseconds: the `interest-delay-start` of the hover cards (`hovercard.css`).
 */
const SHOW_MS = 350
/**
 * The delay before the tooltip closes after the pointer leaves, in milliseconds.
 * - It gives time to move the pointer onto the tooltip (WCAG 1.4.13 "hoverable").
 */
const HIDE_MS = 120
/**
 * After a tooltip closes, the next one opens with no delay for this long, in milliseconds.
 * - A reader who moves along a row of icon buttons does not wait at each.
 */
const WARM_MS = 400
/**
 * The space between the tooltip and its element, in CSS pixels.
 */
const GAP = 6
/**
 * The least space between the tooltip and the window edge, in CSS pixels.
 */
const EDGE = 8
/**
 * An element wider than this, in CSS pixels, puts the tooltip at the pointer, not at its own center: a table row or a long line.
 */
const WIDE = 260

/**
 * The elements that have a rich HTML tooltip of their own: the trigger wrapper and the content of `DetailsTooltip`, and the trigger of `components/ui/tooltip`.
 * - A `title` at or inside one of them gets no text tooltip.
 */
const RICH_TOOLTIP = '.details-tooltip-anchor, .details-tooltip, [data-slot="tooltip-trigger"]'

/**
 * A box in window coordinates.
 */
export interface TipBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Where the tooltip goes: below the element and centered on it, or centered on the pointer for an element wider than {@link WIDE}.
 * - It goes above the element when it does not fit below and it fits above.
 * - It always stays {@link EDGE} pixels inside the window.
 * - `pointerX` is null for keyboard focus.
 */
export function tipPosition(
  anchor: TipBox,
  tip: { width: number; height: number },
  view: { width: number; height: number },
  pointerX: number | null,
): { left: number; top: number } {
  const center = pointerX !== null && anchor.width > WIDE ? pointerX : anchor.left + anchor.width / 2
  const left = Math.max(EDGE, Math.min(center - tip.width / 2, view.width - tip.width - EDGE))
  const below = anchor.top + anchor.height + GAP
  const above = anchor.top - GAP - tip.height
  const fitsBelow = below + tip.height <= view.height - EDGE
  const top = fitsBelow || above < EDGE ? Math.max(EDGE, Math.min(below, view.height - tip.height - EDGE)) : above
  return { left, top }
}

/**
 * True when the tooltip text only repeats the text on screen of the element ({@link visibleText}), with any white space.
 * - Such a tooltip shows only while the element is cut ({@link isCut}): text that is fully on screen needs no copy.
 */
export function repeatsText(tipText: string, elementText: string): boolean {
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
  return oneLine(tipText) === oneLine(elementText)
}

/**
 * The text of the element that a sighted reader sees: its text without the parts for screen readers only (`.visually-hidden`, `.sr-only`, `[hidden]`).
 * - The transcript heading reads "Transcript: Main session" to a screen reader and shows "Main session".
 */
function visibleText(element: Element): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const hidden = node.parentElement?.closest('.visually-hidden, .sr-only, [hidden]')
    if (!hidden || !element.contains(hidden)) text += node.nodeValue ?? ''
  }
  return text
}

/**
 * True when the element, or one of its 2 nearest ancestors, clips content that does not fit.
 */
function isCut(element: Element): boolean {
  let box: Element | null = element
  for (let level = 0; box && level < 3; level += 1, box = box.parentElement) {
    if (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1) {
      const style = getComputedStyle(box)
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return true
    }
  }
  return false
}

/**
 * The element with interest, its tooltip text, and each `title` that this module removed for the time of the interest.
 */
interface Interest {
  element: Element
  text: string
  removed: { element: Element; title: string }[]
}

let installed = false

/**
 * Starts the text tooltip for the whole document. Call it one time, before the app renders.
 * - It adds listeners to `document` only: no element needs its own wiring, and content from a library is covered too.
 * - The tooltip is one `popover="hint"` element: it never closes a menu or a dialog popover. A browser without `hint` reads it as `manual`, which is correct here, because this module opens and closes the tooltip itself.
 * - The tooltip has `aria-hidden`: the `title` is back on the element when interest ends, and that is what assistive technology reads.
 * - The tooltip moves into the open modal `<dialog>` of its element. A modal dialog makes the rest of the page inert, and an inert tooltip cannot take the pointer.
 * - No text tooltip for an element with a rich tooltip ({@link RICH_TOOLTIP}), or inside a hover card trigger when the browser has native interest invokers. Without them no card opens (project rule: no polyfill), so the `title` shows.
 * - Escape, a press and any scroll close the tooltip but keep the interest: the `title` stays removed, so no native tooltip follows.
 */
export function installTextTips(): void {
  if (installed || typeof document === 'undefined' || !('showPopover' in HTMLElement.prototype)) return
  installed = true

  const cardsOpen = 'interestForElement' in HTMLButtonElement.prototype
  const tip = document.createElement('div')
  tip.className = 'text-tip'
  tip.setAttribute('popover', 'hint')
  tip.setAttribute('role', 'tooltip')
  tip.setAttribute('aria-hidden', 'true')

  let interest: Interest | null = null
  let showTimer = 0
  let hideTimer = 0
  let closedAt = 0
  let pointerX: number | null = null

  const isOpen = () => tip.isConnected && tip.matches(':popover-open')

  const close = () => {
    window.clearTimeout(showTimer)
    window.clearTimeout(hideTimer)
    if (!isOpen()) return
    tip.hidePopover()
    closedAt = performance.now()
  }

  /**
   * Ends the interest: closes the tooltip and puts each removed `title` back, unless React set a new one in the meantime.
   */
  const end = () => {
    close()
    for (const { element, title } of interest?.removed ?? [])
      if (element.isConnected && !element.hasAttribute('title')) element.setAttribute('title', title)
    interest = null
  }

  /**
   * Shows the tooltip of the current interest and places it.
   * - It measures the tooltip at the window's start corner first. At its previous `left`, the shrink-to-fit width is cut to the space up to the window edge, so a tip near the edge wrapped early ("Clos" / "e") and touched the edge.
   * - The window size is the client size of the root, so a scrollbar never covers the tip.
   */
  const open = () => {
    if (!interest?.element.isConnected) return end()
    const host = interest.element.closest('dialog[open]') ?? document.body
    if (tip.parentElement !== host) host.append(tip)
    tip.textContent = interest.text
    tip.style.left = '0px'
    tip.style.top = '0px'
    if (!isOpen()) tip.showPopover()
    const root = document.documentElement
    const place = tipPosition(
      interest.element.getBoundingClientRect(),
      tip.getBoundingClientRect(),
      { width: root.clientWidth, height: root.clientHeight },
      pointerX,
    )
    tip.style.left = `${place.left}px`
    tip.style.top = `${place.top}px`
  }

  /**
   * Starts interest in the nearest element with a `title` at or above `target`.
   * - Removes the `title` of that element and of each ancestor, so the browser has no native tooltip to show.
   * - Opens no tooltip for empty text, for an element with a card, or for text that only repeats text that is fully on screen.
   */
  const begin = (target: Element, delay: number) => {
    const removed: Interest['removed'] = []
    for (
      let element = target.closest('[title]');
      element;
      element = element.parentElement?.closest('[title]') ?? null
    ) {
      removed.push({ element, title: element.getAttribute('title') ?? '' })
      element.removeAttribute('title')
    }
    const first = removed[0]
    if (!first) return
    const text = first.title.trim()
    interest = { element: first.element, text, removed }
    const hasCard = target.closest(RICH_TOOLTIP) !== null || (cardsOpen && target.closest('[interestfor]') !== null)
    if (!text || hasCard || (repeatsText(text, visibleText(first.element)) && !isCut(first.element))) return
    window.clearTimeout(showTimer)
    showTimer = window.setTimeout(open, isOpen() || performance.now() - closedAt < WARM_MS ? 0 : delay)
  }

  document.addEventListener(
    'pointerover',
    (event) => {
      const target = event.target
      if (!(target instanceof Element) || event.pointerType === 'touch') return
      pointerX = event.clientX
      if (tip.contains(target) || (interest?.element.contains(target) && !target.closest('[title]'))) {
        window.clearTimeout(hideTimer)
        return
      }
      if (interest) end()
      begin(target, SHOW_MS)
    },
    { passive: true },
  )

  document.addEventListener(
    'pointerout',
    (event) => {
      if (!interest || event.pointerType === 'touch') return
      const next = event.relatedTarget
      if (next instanceof Node && (interest.element.contains(next) || tip.contains(next))) return
      window.clearTimeout(showTimer)
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(end, HIDE_MS)
    },
    { passive: true },
  )

  document.addEventListener('focusin', (event) => {
    const target = event.target
    if (!(target instanceof Element) || !target.hasAttribute('title') || !target.matches(':focus-visible')) return
    if (interest) end()
    pointerX = null
    begin(target, 0)
  })
  document.addEventListener('focusout', (event) => {
    if (interest && event.target === interest.element) end()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close()
  })
  document.addEventListener('pointerdown', close, { passive: true })
  document.addEventListener('scroll', close, { capture: true, passive: true })
}
