/**
 * @packageDocumentation
 * The text tooltip of the app: one HTML tooltip that takes the place of every native `title` tooltip.
 * - Owner rule (2026-11-19): only HTML tooltips show. A native tooltip opened on top of a hover card and covered it.
 * - Call sites keep the plain `title` attribute. While the pointer or keyboard focus is on an element, this module holds back its `title` and shows the text in the tooltip. It gives the `title` back when the pointer has left the element and interest ends, so assistive technology still reads it.
 * - An SVG `<title>` child (Mermaid writes them) is held back the same way: it leaves the DOM during the hover and goes back to its old place.
 * - An element inside a hover card trigger (`interestfor`) or a `DetailsTooltip` gets no text tooltip: the card is its tooltip.
 *
 * <agent>Do not add a tooltip component for plain text: write `title="…"` and this module shows it. Use `HoverCard` for structured content and `Tip` for a glossary term. Prefer a `title` attribute and an `aria-label` on an `<svg>` (see `AgentMarks.tsx`) to a `<title>` child: a `<title>` child is covered only while the pointer or focus is on it.</agent>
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

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * A title that this module holds back from the browser: a `title` attribute, or an SVG `<title>` child.
 * - `child`: the `<title>` element, out of the DOM, and the node before which it goes back (null: last).
 */
interface Withheld {
  text: string
  child?: { node: Element; before: Node | null }
}

/**
 * The element with interest, its tooltip text, and the titled elements from it up to the root, each held back ({@link Withheld}).
 */
interface Interest {
  element: Element
  text: string
  chain: Element[]
}

/** The direct SVG `<title>` child of an element, or undefined. */
function svgTitle(element: Element): Element | undefined {
  for (const child of element.children) if (child.localName === 'title' && child.namespaceURI === SVG_NS) return child
  return undefined
}

let installed = false

/**
 * Starts the text tooltip for the whole document. Call it one time, before the app renders.
 * - It adds listeners to `document` only: no element needs its own wiring, and content from a library is covered too.
 * - The tooltip is one `popover="hint"` element: it never closes a menu or a dialog popover. A browser without `hint` reads it as `manual`, which is correct here, because this module opens and closes the tooltip itself.
 * - The tooltip has `aria-hidden`: the `title` is back on the element when interest ends and the pointer has left it, and that is what assistive technology reads.
 * - The tooltip moves into the open modal `<dialog>` of its element. A modal dialog makes the rest of the page inert, and an inert tooltip cannot take the pointer.
 * - No text tooltip for an element with a rich tooltip ({@link RICH_TOOLTIP}), or inside a hover card trigger when the browser has native interest invokers. Without them no card opens (project rule: no polyfill), so the `title` shows.
 * - Escape, a press and any scroll close the tooltip but keep the interest: the `title` stays held back, so no native tooltip follows. A title stays held back while the pointer is on its element, also after `focusin` or `focusout` ends the interest.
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
  /** Each title that this module holds back now. An element stays here while the pointer is on it, also after interest ends. */
  const withheld = new Map<Element, Withheld>()

  /**
   * Removes a title that React sets again on a held element at once, and keeps the new text for the give-back.
   * - A native tooltip follows the next pointer move, and an observer callback runs before the next event.
   */
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const element = record.target
      const entry = element instanceof Element ? withheld.get(element) : undefined
      if (!entry || !(element instanceof Element)) continue
      if (element.hasAttribute('title')) {
        entry.text = element.getAttribute('title') ?? ''
        element.removeAttribute('title')
      }
      const child = svgTitle(element)
      if (child && entry.child) {
        entry.child = { node: child, before: child.nextSibling }
        entry.text = child.textContent ?? ''
        child.remove()
      }
      if (interest?.element === element) {
        interest.text = entry.text.trim()
        if (isOpen()) tip.textContent = interest.text
      }
    }
  })
  const watch = (element: Element) =>
    observer.observe(element, { attributes: true, attributeFilter: ['title'], childList: true })

  /** The title text of an element: its `title` attribute, its held-back title, or its SVG `<title>` child. Null when it has none. */
  const titleOf = (element: Element): string | null =>
    element.getAttribute('title') ?? withheld.get(element)?.text ?? svgTitle(element)?.textContent ?? null

  /** The titled elements from `target` up to the root, the nearest first. */
  const titledChain = (target: Element): Element[] => {
    const chain: Element[] = []
    for (let element: Element | null = target; element; element = element.parentElement)
      if (titleOf(element) !== null) chain.push(element)
    return chain
  }

  /** Takes the title of an element from the browser: the attribute goes, or the SVG `<title>` child leaves the DOM. */
  const withhold = (element: Element) => {
    if (withheld.has(element)) return
    const attribute = element.getAttribute('title')
    const child = attribute === null ? svgTitle(element) : undefined
    if (attribute !== null) {
      withheld.set(element, { text: attribute })
      element.removeAttribute('title')
    } else if (child) {
      withheld.set(element, { text: child.textContent ?? '', child: { node: child, before: child.nextSibling } })
      child.remove()
    } else return
    watch(element)
  }

  /** Gives the held-back titles of these elements back, unless React set a new `title` in the meantime. */
  const giveBack = (elements: Element[]) => {
    if (!elements.length) return
    for (const element of elements) {
      const entry = withheld.get(element)
      withheld.delete(element)
      if (!entry) continue
      if (entry.child) {
        const { node, before } = entry.child
        if (!svgTitle(element)) element.insertBefore(node, before?.parentNode === element ? before : null)
      } else if (!element.hasAttribute('title')) element.setAttribute('title', entry.text)
    }
    observer.disconnect()
    for (const element of withheld.keys()) watch(element)
  }

  /** Gives back each held title that is not part of the interest and not at or above `next`, the element that the pointer is on now. */
  const sweep = (next: Node | null) =>
    giveBack(
      [...withheld.keys()].filter(
        (element) => !interest?.chain.includes(element) && !(next instanceof Node && element.contains(next)),
      ),
    )

  const isOpen = () => tip.isConnected && tip.matches(':popover-open')

  const close = () => {
    window.clearTimeout(showTimer)
    window.clearTimeout(hideTimer)
    if (!isOpen()) return
    tip.hidePopover()
    closedAt = performance.now()
  }

  /**
   * Ends the interest: closes the tooltip and gives back each held title of an element that the pointer is not on.
   * - The title of an element under the pointer stays held until the pointer leaves it ({@link sweep}): `focusin`, `focusout` and Escape never put a `title` under the pointer.
   */
  const end = () => {
    close()
    interest = null
    giveBack([...withheld.keys()].filter((element) => !element.matches(':hover')))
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
   * Starts interest in the nearest titled element at or above `target` ({@link titleOf}).
   * - Holds back the title of that element and of each titled ancestor, so the browser has no native tooltip to show.
   * - Opens no tooltip for empty text, for an element with a card, or for text that only repeats text that is fully on screen.
   */
  const begin = (target: Element, delay: number) => {
    const chain = titledChain(target)
    const first = chain[0]
    if (!first) return
    const text = (titleOf(first) ?? '').trim()
    for (const element of chain) withhold(element)
    interest = { element: first, text, chain }
    const hasCard = target.closest(RICH_TOOLTIP) !== null || (cardsOpen && target.closest('[interestfor]') !== null)
    if (!text || hasCard || (repeatsText(text, visibleText(first)) && !isCut(first))) return
    window.clearTimeout(showTimer)
    showTimer = window.setTimeout(open, isOpen() || performance.now() - closedAt < WARM_MS ? 0 : delay)
  }

  document.addEventListener(
    'pointerover',
    (event) => {
      const target = event.target
      if (!(target instanceof Element) || event.pointerType === 'touch') return
      pointerX = event.clientX
      sweep(target)
      if (tip.contains(target) || (interest && titledChain(target)[0] === interest.element)) {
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
      if (event.pointerType === 'touch') return
      const next = event.relatedTarget
      sweep(next instanceof Node ? next : null)
      if (!interest) return
      if (next instanceof Node && (interest.element.contains(next) || tip.contains(next))) return
      window.clearTimeout(showTimer)
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(end, HIDE_MS)
    },
    { passive: true },
  )

  document.addEventListener('focusin', (event) => {
    const target = event.target
    if (!(target instanceof Element) || titleOf(target) === null || !target.matches(':focus-visible')) return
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
