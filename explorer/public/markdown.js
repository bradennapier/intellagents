/**
 * Markdown for assistant replies: `marked` makes HTML, then a sanitizer with a fixed allowlist inserts it.
 * - Native `Element.setHTML()` when the browser has it. Else DOMPurify, loaded on demand, with the same allowlist.
 * - Raw HTML inside the Markdown shows as text: the `html` renderer escapes it.
 * - Sanitized nodes are never serialized and parsed again (mutation XSS). DOMPurify returns a DOM fragment.
 * <agent>Transcripts hold arbitrary HTML and secrets. Never assign transcript text to innerHTML; call {@link renderMarkdown}.</agent>
 */
import { Marked } from './vendor/marked.esm.js'

/** Elements that Markdown needs. No img, style, iframe, form or input. */
const ELEMENTS = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'em',
  'strong',
  'del',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]
const ATTRIBUTES = ['href']

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const md = new Marked({ gfm: true, breaks: false, async: false })
md.use({ renderer: { html: ({ text }) => escapeHtml(text) } })

const nativeSanitizer = 'setHTML' in Element.prototype
let purify = null

/**
 * Resolves when Markdown can render. It loads DOMPurify only in browsers without `setHTML()` (Safari).
 * <agent>Await this once before a page renders Markdown; {@link renderMarkdown} is then synchronous.</agent>
 */
export const markdownReady = nativeSanitizer
  ? Promise.resolve()
  : import('./vendor/purify.es.mjs').then((m) => {
      purify = m.default ?? m
    })

/** Keeps http and https links only; opens them in a new tab without an opener or referrer. */
function fixLinks(root) {
  for (const a of root.querySelectorAll('a')) {
    let ok = false
    try {
      ok = ['http:', 'https:'].includes(new URL(a.getAttribute('href') ?? '', 'invalid:/').protocol)
    } catch {
      ok = false
    }
    if (!ok) {
      a.removeAttribute('href')
      continue
    }
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
  }
}

/**
 * Renders Markdown into a new `<div class="md">`. Falls back to plain text when no sanitizer is ready.
 */
export function renderMarkdown(text) {
  const el = document.createElement('div')
  el.className = 'md'
  const html = md.parse(String(text ?? ''))
  if (nativeSanitizer) {
    el.setHTML(html, { sanitizer: { elements: ELEMENTS, attributes: ATTRIBUTES } })
  } else if (purify) {
    el.append(
      purify.sanitize(html, {
        ALLOWED_TAGS: [...ELEMENTS, '#text'],
        ALLOWED_ATTR: ATTRIBUTES,
        ALLOW_ARIA_ATTR: false,
        ALLOW_DATA_ATTR: false,
        KEEP_CONTENT: false,
        RETURN_DOM_FRAGMENT: true,
      }),
    )
  } else {
    el.classList.add('plain')
    el.textContent = text
    return el
  }
  fixLinks(el)
  return el
}
