/**
 * Small interface parts that several pages use: copy buttons, hint tooltips, text highlights and long-text folds.
 * Each one uses a new platform feature where the browser has it and a fallback where it does not.
 */
import { h, icon } from './core.js'

let uid = 0
export const nextId = (prefix) => `${prefix}-${++uid}`

/* ---------- Copy button: invoker command `--copy`, Async Clipboard ---------- */

const COPY_PATHS = ['M8 8h11v11H8z', 'M16 8V5H5v11h3']
const CHECK_PATHS = 'M5 12.5l4.5 4.5L19 7'
/** Full text to copy for a target whose visible text is folded. */
const copyText = new WeakMap()
const timers = new WeakMap()
let lastCopyMessage = ''

/**
 * A code block with a copy button. The button copies `text` (all of it, also the folded part).
 * Markup follows the copy-button guide: the `role="status"` bubble sits next to the button, not inside it.
 */
export function copyable(codeBlock, text, label) {
  const target = codeBlock.querySelector('code') ?? codeBlock
  target.id ||= nextId('code')
  copyText.set(target, text)
  const button = h(
    'button',
    { type: 'button', class: 'copy-button', command: '--copy', commandfor: target.id, 'aria-label': label },
    icon(COPY_PATHS, { cls: 'icon i-copy' }),
    icon(CHECK_PATHS, { cls: 'icon i-check' }),
  )
  return h(
    'div',
    { class: 'copyable' },
    h('span', { class: 'copy' }, button, h('span', { class: 'tip', role: 'status' })),
    codeBlock,
  )
}

/** Last resort for pages served over plain HTTP on the tailnet, where `navigator.clipboard` does not exist. */
function legacyCopy(text) {
  const field = h('textarea', { readonly: true, class: 'offscreen-field' })
  field.value = text
  document.body.append(field)
  field.select()
  try {
    return document.execCommand('copy')
  } finally {
    field.remove()
  }
}

function report(button, ok) {
  const tip = button.nextElementSibling
  clearTimeout(timers.get(button))
  button.removeAttribute('data-copied')
  button.removeAttribute('data-failed')
  let message = ok ? 'Copied' : 'Copy failed'
  if (message === lastCopyMessage) message += ' '
  lastCopyMessage = message
  tip.textContent = ''
  void button.offsetWidth
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '')
  requestAnimationFrame(() => {
    tip.textContent = message
  })
  timers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied')
      button.removeAttribute('data-failed')
      tip.textContent = ''
    }, 2000),
  )
}

async function copy(button, target) {
  const text = copyText.get(target) ?? target.innerText.trim()
  if (!text) return
  try {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      if (!legacyCopy(text)) throw new Error('Copy failed')
    }
    report(button, true)
  } catch {
    report(button, false)
  }
}

if ('CommandEvent' in window) {
  document.addEventListener(
    'command',
    (event) => {
      if (event.command === '--copy') copy(event.source, event.target)
    },
    true,
  )
} else {
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[command="--copy"]')
    if (!button) return
    const target = document.getElementById(button.getAttribute('commandfor'))
    if (target) copy(button, target)
  })
}

/* ---------- Hint tooltips: `interestfor` + `popover="hint"` ---------- */

const nativeInterest = 'interestForElement' in HTMLButtonElement.prototype

/**
 * Adds a hint popover to a link or button that has its own action (for example a permalink).
 * Returns the hint element; insert it right after the trigger.
 * - The trigger keeps its name; the hint becomes its description (`aria-describedby`) and gets `role="tooltip"`.
 * - Browsers without interest invokers get {@link installHintFallback}.
 */
export function hint(trigger, ...content) {
  const id = nextId('hint')
  const el = h('div', { id, class: 'hint' }, ...content)
  el.setAttribute('popover', 'hint')
  trigger.setAttribute('interestfor', id)
  const name = (trigger.getAttribute('aria-label') ?? trigger.textContent).replace(/\s+/g, ' ').trim()
  if (el.textContent.replace(/\s+/g, ' ').trim() !== name) {
    if (!el.hasAttribute('role')) el.setAttribute('role', 'tooltip')
    if (!trigger.hasAttribute('aria-describedby')) trigger.setAttribute('aria-describedby', id)
  }
  return el
}

/**
 * Shows hints on hover and focus where `interestfor` does not exist (Safari, Firefox).
 * - Hoverable: moving the pointer from the trigger into the hint keeps it open. Escape closes it.
 * - Positions the hint under the trigger with fixed coordinates, because there is no implicit anchor.
 * - `popover="hint"` falls back to `manual` in these browsers, so this code closes the previous hint itself.
 */
function installHintFallback() {
  let current = null
  let showTimer = 0
  let hideTimer = 0
  const hintOf = (trigger) => document.getElementById(trigger.getAttribute('interestfor'))
  const place = (trigger, el) => {
    const r = trigger.getBoundingClientRect()
    Object.assign(el.style, { positionArea: 'none', inset: 'auto', margin: '0', position: 'fixed' })
    const w = el.offsetWidth
    const hgt = el.offsetHeight
    const top = r.bottom + 6 + hgt > innerHeight ? Math.max(4, r.top - hgt - 6) : r.bottom + 6
    const left = Math.min(Math.max(4, r.left), Math.max(4, innerWidth - w - 4))
    Object.assign(el.style, { top: `${top}px`, left: `${left}px` })
  }
  const hide = () => {
    clearTimeout(showTimer)
    if (current?.hint.matches(':popover-open')) current.hint.hidePopover()
    current = null
  }
  const show = (trigger) => {
    const el = hintOf(trigger)
    if (!el || !el.isConnected) return
    if (current && current.hint !== el) hide()
    try {
      if (!el.matches(':popover-open')) el.showPopover()
    } catch {
      return
    }
    place(trigger, el)
    current = { trigger, hint: el }
  }
  const later = (fn, ms) => {
    clearTimeout(hideTimer)
    hideTimer = setTimeout(fn, ms)
  }
  document.addEventListener('pointerover', (e) => {
    const trigger = e.target.closest?.('[interestfor]')
    if (trigger) {
      clearTimeout(hideTimer)
      clearTimeout(showTimer)
      showTimer = setTimeout(() => show(trigger), 350)
      return
    }
    if (current && e.target.closest?.('[popover]') === current.hint) clearTimeout(hideTimer)
  })
  document.addEventListener('pointerout', (e) => {
    const from = e.target.closest?.('[interestfor], [popover]')
    if (!from) return
    clearTimeout(showTimer)
    const to = e.relatedTarget
    if (current && to && (current.hint.contains(to) || current.trigger.contains(to))) return
    if (current) later(hide, 250)
  })
  document.addEventListener('focusin', (e) => {
    const trigger = e.target.closest?.('[interestfor]')
    if (trigger) show(trigger)
  })
  document.addEventListener('focusout', (e) => {
    if (current && e.target.closest?.('[interestfor]') === current.trigger) later(hide, 100)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current) hide()
  })
  addEventListener(
    'scroll',
    () => {
      if (current) hide()
    },
    { passive: true },
  )
}
if (!nativeInterest) installHintFallback()

/* ---------- Highlights: CSS Custom Highlight API, `<mark>` fallback ---------- */

export const nativeHighlights = Boolean(globalThis.CSS?.highlights && globalThis.Highlight)
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Finds every case-insensitive match of `needle` in the text nodes under `root`, as Range objects.
 * Skips text inside elements that match `skip` (hint popovers, buttons). A match must sit inside one text node.
 */
export function findRanges(root, needle, skip = '[popover], button, .visually-hidden') {
  if (!needle) return []
  const re = new RegExp(escapeRe(needle), 'giu')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const ranges = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data
    re.lastIndex = 0
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0].length) {
        re.lastIndex += 1
        continue
      }
      const range = new Range()
      range.setStart(node, m.index)
      range.setEnd(node, m.index + m[0].length)
      ranges.push(range)
    }
  }
  return ranges
}

/** Wraps each range in `<mark class="cls">`, last first so the earlier offsets stay valid. Returns the marks in order. */
function markRanges(ranges, cls) {
  const marks = []
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const mark = document.createElement('mark')
    mark.className = cls
    try {
      ranges[i].surroundContents(mark)
      marks.unshift(mark)
    } catch {
      /* range crosses elements */
    }
  }
  return marks
}

/** Removes the `<mark class="cls">` elements under `root` and joins the split text nodes again. */
function unmark(root, cls) {
  const parents = new Set()
  for (const mark of root.querySelectorAll(`mark.${cls}`)) {
    parents.add(mark.parentNode)
    mark.replaceWith(...mark.childNodes)
  }
  for (const p of parents) p.normalize()
}

/**
 * A named set of highlighted matches under one root.
 * - Native: a `Highlight` in `CSS.highlights` under `name` (styled with `::highlight(name)`), plus `<name>-current`.
 * - Fallback: `<mark>` elements with classes `name` and `current`.
 * Each match is `{ range, el }`: `el` is the element to scroll to.
 */
export class Highlights {
  constructor(name) {
    this.name = name
    this.root = null
    this.matches = []
  }

  set(root, needle) {
    this.clear()
    this.root = root
    const ranges = findRanges(root, needle)
    if (nativeHighlights) {
      this.matches = ranges.map((range) => ({ range, el: range.startContainer.parentElement }))
      if (ranges.length) CSS.highlights.set(this.name, new Highlight(...ranges))
    } else {
      this.matches = markRanges(ranges, this.name).map((el) => ({ range: null, el }))
    }
    return this.matches
  }

  current(match) {
    if (nativeHighlights) {
      if (match) CSS.highlights.set(`${this.name}-current`, new Highlight(match.range))
      else CSS.highlights.delete(`${this.name}-current`)
    } else {
      for (const m of this.root?.querySelectorAll(`mark.${this.name}.current`) ?? []) m.classList.remove('current')
      match?.el.classList.add('current')
    }
  }

  clear() {
    if (nativeHighlights) {
      CSS.highlights.delete(this.name)
      CSS.highlights.delete(`${this.name}-current`)
    } else if (this.root) {
      unmark(this.root, this.name)
    }
    this.matches = []
  }
}

/* ---------- Folds: `<details>` and `hidden="until-found"` ---------- */

const untilFound = 'onbeforematch' in HTMLElement.prototype
/** Opens a fold from code (search) the same way a find-in-page match opens it. */
const openers = new WeakMap()

/**
 * Text in a `<pre><code>` block. Past `keep` lines, the rest goes into a `hidden="until-found"` block:
 * find-in-page still finds it and opens it. Browsers without `until-found` (Safari) show all lines.
 */
export function foldedCode(text, { keep = 30, cls = '' } = {}) {
  const lines = String(text).split('\n')
  const pre = (t) => h('pre', { class: cls || null }, h('code', {}, t))
  if (lines.length <= keep + 8) return pre(text)
  const head = pre(lines.slice(0, keep).join('\n'))
  const rest = h('div', { class: 'fold-rest', id: nextId('fold') }, pre(lines.slice(keep).join('\n')))
  const more = lines.length - keep
  const button = h(
    'button',
    { type: 'button', class: 'link fold-toggle', 'aria-controls': rest.id, 'aria-expanded': 'false' },
    `Show ${more.toLocaleString()} more lines`,
  )
  const setOpen = (open) => {
    if (open) rest.removeAttribute('hidden')
    else rest.setAttribute('hidden', 'until-found')
    button.setAttribute('aria-expanded', String(open))
    button.textContent = open ? 'Show fewer lines' : `Show ${more.toLocaleString()} more lines`
  }
  button.addEventListener('click', () => setOpen(rest.hasAttribute('hidden')))
  rest.addEventListener('beforematch', () => setOpen(true))
  openers.set(rest, () => setOpen(true))
  if (untilFound) setOpen(false)
  else {
    setOpen(true)
    button.hidden = true
  }
  return h('div', { class: 'fold' }, head, rest, button)
}

/** Opens every closed `<details>` and `until-found` block around `node`, so a match in it can show. */
export function unfold(node) {
  for (let el = node instanceof Element ? node : node?.parentElement; el; el = el.parentElement) {
    if (el.tagName === 'DETAILS' && !el.open) el.open = true
    if (el.hasAttribute?.('hidden') && openers.has(el)) openers.get(el)()
  }
}
