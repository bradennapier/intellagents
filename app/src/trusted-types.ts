import DOMPurify, { type Config } from 'dompurify'

/**
 * DOMPurify settings for the Trusted Types `default` policy.
 *
 * - The SVG profiles match the explorer's vendored DOMPurify use.
 * - The HTML and MathML profiles cover KaTeX: `rehype-katex` parses KaTeX's HTML and MathML string through `template.innerHTML`. With SVG only, DOMPurify removed every `span` and `math`, and no formula showed.
 * - `role` is added because the SVG profile drops it, and TanStack Charts puts `role="img"` on each chart root.
 * - The MathML profile removes `semantics` and `annotation` on purpose. `annotation` holds the TeX source, so its text goes too: kept, a screen reader could read the raw TeX after each formula.
 * - `FORBID_TAGS`: the HTML profile allows forms and their controls, and no caller (charts, KaTeX, Mermaid) needs them. Forbidden, so no rendered string can show a fake input box.
 * - `style` stays allowed on purpose: Mermaid puts its theme in a `<style>` inside each SVG. Diagram text cannot change that theme (`MERMAID_SECURE` in `shell/markdown/streamdown-setup.ts` locks `themeCSS`).
 */
const SANITIZE_CONFIG: Config & { RETURN_TRUSTED_TYPE: false } = {
  USE_PROFILES: { svg: true, svgFilters: true, html: true, mathMl: true },
  ADD_ATTR: ['role'],
  ADD_FORBID_CONTENTS: ['annotation'],
  FORBID_TAGS: ['form', 'input', 'button', 'select', 'textarea'],
  RETURN_TRUSTED_TYPE: false,
}

/**
 * Most characters of input markup kept in {@link sanitizedCache}: about 48 MB of UTF-16 for inputs and outputs together.
 * Sized so the largest gallery chart ("How fast do big sessions grow?", about 4.2 M characters, 18,000 circles) caches at two widths.
 */
const CACHE_MAX_CHARS = 12_000_000

/**
 * Sanitized output by input markup, oldest first (a Map keeps insertion order).
 * - DOMPurify is deterministic for one config, so the same input always gives the same output.
 * - A dock toggle or a window resize returns charts to widths they already rendered at; a hit skips about 400 ms of DOMPurify per chart in production (trace of `/app/charts`, spec unified-explorer U1).
 */
const sanitizedCache = new Map<string, string>()
let cachedChars = 0
let matchesPanelTemplate: ((input: string) => boolean) | undefined

/** Panel templates contain static controls and comment markers. Load their exact bytes only when someone opens Devtools. */
export async function enablePanelTemplates(): Promise<void> {
  if (window.trustedTypes) {
    matchesPanelTemplate = (await import('virtual:idb-devtools-templates')).isPanelTemplate
  }
}

function remember(input: string, clean: string): void {
  if (input.length > CACHE_MAX_CHARS / 2) return
  sanitizedCache.set(input, clean)
  cachedChars += input.length
  for (const [key] of sanitizedCache) {
    if (cachedChars <= CACHE_MAX_CHARS) break
    sanitizedCache.delete(key)
    cachedChars -= key.length
  }
}

/**
 * Registers the Trusted Types `default` policy. Import this module before React mounts.
 *
 * <agent>
 * - The production CSP has `require-trusted-types-for 'script'`. TanStack Charts 1.5.0 assigns a plain string to `template.innerHTML` (`dist/reconcile.js`) and creates no policy, so the browser routes that string through this `default` policy. `rehype-katex` does the same with each formula's KaTeX markup.
 * - The policy name `default` and DOMPurify's own `dompurify` policy must both be in the CSP `trusted-types` list. `scripts/serve-csp.mjs` holds the working CSP.
 * - A console warning lists each node or attribute that DOMPurify removed. A chart that loses an attribute it needs shows up there first. A cache hit repeats no warning.
 *   - Each new formula warns `semantics, annotation`: expected, see {@link SANITIZE_CONFIG}. The formula and its MathML still show.
 * - Every chart redraw passes through here in production (the Vite dev server sends no CSP, so dev never runs this policy). Sanitizing dominates a redraw: profile before changing the config or the cache.
 * </agent>
 */
export function registerDefaultPolicy(): void {
  const factory = window.trustedTypes
  if (!factory) return
  factory.createPolicy('default', {
    createHTML(input: string): string {
      if (matchesPanelTemplate?.(input) && document.querySelector('dialog.idb-devtools:modal')) return input
      const hit = sanitizedCache.get(input)
      if (hit !== undefined) {
        sanitizedCache.delete(input)
        sanitizedCache.set(input, hit)
        return hit
      }
      const clean = DOMPurify.sanitize(input, SANITIZE_CONFIG)
      remember(input, clean)
      const removed = DOMPurify.removed.flatMap((entry) => {
        if (!('element' in entry))
          return [`attribute ${entry.attribute?.name ?? 'unknown'} on ${entry.from.nodeName.toLowerCase()}`]
        /** DOMPurify parses the string into a `<body>` and reports that wrapper as removed under the SVG profile. The markup inside it stays. */
        return entry.element.nodeName === 'BODY' ? [] : [`element ${entry.element.nodeName.toLowerCase()}`]
      })
      if (removed.length > 0)
        console.warn(`Trusted Types default policy: DOMPurify removed ${[...new Set(removed)].join(', ')}.`)
      return clean
    },
  })
}

registerDefaultPolicy()
