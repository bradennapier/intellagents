/**
 * Shared token and session labels: the four-part token bar, the origin label and the outlier flags.
 * The four parts always show side by side with equal weight, in the fixed order and colors of `TOKEN_PARTS`.
 */
import { TOKEN_PARTS, cf, h, nf, sessionLink } from './core.js'
import { tip } from './glossary.js'

/**
 * A stacked bar of the four token parts with a legend of their values. No total of the four is shown:
 * cache reads are most of it, and the sum misleads.
 */
export function tokenBar(row, { compact = false } = {}) {
  const sum = TOKEN_PARTS.reduce((t, p) => t + (row[p.key] ?? 0), 0)
  const bar = h(
    'span',
    { class: 'tok-bar', 'aria-hidden': 'true' },
    TOKEN_PARTS.map((p) => {
      const seg = h('span', { class: 'tok-seg' })
      seg.style.setProperty('--w', `${sum ? ((row[p.key] ?? 0) / sum) * 100 : 0}%`)
      seg.style.setProperty('--c', `var(${p.color})`)
      return seg
    }),
  )
  const legend = h(
    'ul',
    { class: 'tok-legend' },
    TOKEN_PARTS.map((p) => {
      const sw = h('span', { class: 'tok-swatch', 'aria-hidden': 'true' })
      sw.style.setProperty('--c', `var(${p.color})`)
      return h(
        'li',
        {},
        sw,
        h('span', { class: 'tok-name' }, p.text),
        compact ? null : tip(p.key),
        ' ',
        h('span', { class: 'tok-val' }, cf.format(row[p.key] ?? 0)),
      )
    }),
  )
  return h('div', { class: `tok${compact ? ' compact' : ''}` }, bar, legend)
}

/** "Interactive", or "Automated: security review" / "Automated: script". */
export function originChip(origin, automation) {
  if (!origin) return null
  const text =
    origin === 'automated' ? `Automated${automation ? `: ${automation.replace('-', ' ')}` : ''}` : 'Interactive'
  return h('span', { class: `chip origin ${origin}` }, text)
}

const FLAG_TEXT = {
  avg_context: (r) => `context ${cf.format(r.avg_context_tokens)} avg`,
  requests: (r) => `${nf.format(r.requests)} requests`,
  cache_reads: (r) => `${cf.format(r.cache_read_tokens)} cache reads`,
  tool_errors: (r) => `${nf.format(r.tool_errors ?? r.errors)} tool errors`,
}

/** Outlier flags (above the 95th percentile of the trees in the range). Each one links to the session anatomy. */
export function flagChips(row, sessionId) {
  if (!row.flags?.length) return null
  return h(
    'span',
    { class: 'flags' },
    h('span', { class: 'visually-hidden' }, 'Above the 95th percentile: '),
    row.flags.map((f) =>
      h('a', { class: 'chip flag', href: sessionLink(sessionId, { view: 'anatomy' }) }, FLAG_TEXT[f]?.(row) ?? f),
    ),
  )
}
