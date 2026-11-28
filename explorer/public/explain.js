/**
 * The "why" panel: what happened in one slice (a dimension value, a time range and the global filters).
 * - A modal `<dialog closedby="any">` opened with `showModal()`: Escape and a click on the backdrop close it,
 *   and the Close button is always visible (light-dismiss-a-dialog guide). Browsers without `closedby` get the
 *   guide's click-outside fallback.
 * - Data: the saved query `explain_slice`. It returns every tree of the slice; this file ranks them and groups their first prompts.
 */
import {
  GROUP_LABELS,
  TOKEN_PARTS,
  cf,
  fill,
  fmtTime,
  h,
  link,
  nf,
  oneLine,
  runQuery,
  sessionLink,
  shortId,
} from './core.js'
import { tip, wireToggletips } from './glossary.js'
import { flagChips, originChip, tokenBar } from './tokens.js'

let dialog = null
let seq = 0

function ensureDialog() {
  if (dialog) return dialog
  dialog = h('dialog', { class: 'side-panel', 'aria-labelledby': 'explain-h' })
  dialog.setAttribute('closedby', 'any')
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return
      const r = dialog.getBoundingClientRect()
      const inside =
        r.top <= event.clientY && event.clientY <= r.bottom && r.left <= event.clientX && event.clientX <= r.right
      if (!inside) dialog.close()
    })
  }
  document.body.append(dialog)
  return dialog
}

/**
 * Opens the panel for one slice.
 * @param {object} slice
 * @param {string} slice.dim - a group column of explain_slice (project, model, tool, program, agent_type, origin, day, …)
 * @param {string} slice.value - the dimension value ('' = empty value)
 * @param {object} [slice.extra] - parameter overrides, for example `{ from, to }` of the previous period
 * @param {string} [slice.when] - text for the time range
 */
export async function openExplain({ dim, value, extra = {}, when = '' }) {
  const d = ensureDialog()
  const mine = ++seq
  const body = h('div', { class: 'panel-body' }, h('p', { class: 'muted' }, 'Loading what happened in this slice…'))
  fill(
    d,
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { id: 'explain-h' }, `Why: ${GROUP_LABELS[dim] ?? dim} ${value === '' ? '(none)' : value}`),
      h('form', { method: 'dialog' }, h('button', { type: 'submit', class: 'close' }, 'Close')),
    ),
    when ? h('p', { class: 'muted panel-when' }, when) : null,
    body,
  )
  if (!d.open) d.showModal()
  try {
    const res = await runQuery('explain_slice', { group: dim, value, ...extra })
    if (mine !== seq) return
    fill(
      body,
      ...renderSections(res.rows),
      h('p', { class: 'muted' }, `${(res.elapsedMs / 1000).toFixed(1)} s in ClickHouse.`),
    )
    wireToggletips(d)
  } catch (error) {
    if (mine === seq) fill(body, h('div', { class: 'error' }, error.message))
  }
}

function renderSections(rows) {
  const by = (s) => rows.filter((r) => r.section === s)
  const trees = by('session').sort(
    (a, b) =>
      b.input_tokens +
      b.cache_write_tokens +
      b.output_tokens -
      (a.input_tokens + a.cache_write_tokens + a.output_tokens),
  )
  const out = []
  out.push(h('p', { class: 'panel-sum' }, `${nf.format(trees.length)} session trees in this slice.`))

  out.push(
    h(
      'section',
      { class: 'panel-sec' },
      h('h3', {}, 'Top sessions by fresh tokens ', ...(tip('fresh_tokens') ?? [])),
      trees.length
        ? h(
            'ol',
            { class: 'panel-list' },
            trees
              .slice(0, 10)
              .map((t) =>
                h(
                  'li',
                  {},
                  h('a', { href: sessionLink(t.key) }, t.label ? oneLine(t.label, 110) : `Session ${shortId(t.key)}`),
                  h(
                    'div',
                    { class: 'panel-meta' },
                    originChip(t.origin, t.automation),
                    `${nf.format(t.requests)} requests, ${cf.format(t.avg_context_tokens)} average context, ${nf.format(t.calls)} tool calls, ${nf.format(t.errors)} errors`,
                  ),
                  flagChips(t, t.key),
                  tokenBar(t, { compact: true }),
                ),
              ),
          )
        : h('p', { class: 'muted' }, 'No sessions.'),
    ),
  )

  const prompts = new Map()
  for (const t of trees) {
    const key = oneLine(t.label || '(no prompt)', 90)
    const e = prompts.get(key) ?? { text: key, trees: 0, fresh: 0, cache: 0 }
    e.trees += 1
    e.fresh += t.input_tokens + t.cache_write_tokens + t.output_tokens
    e.cache += t.cache_read_tokens
    prompts.set(key, e)
  }
  const topPrompts = [...prompts.values()].sort((a, b) => b.trees - a.trees || b.fresh - a.fresh).slice(0, 10)
  out.push(
    h(
      'section',
      { class: 'panel-sec' },
      h('h3', {}, 'Most common first prompts'),
      h(
        'ol',
        { class: 'panel-list' },
        topPrompts.map((p) =>
          h(
            'li',
            {},
            h('a', { href: link('/search', { q: p.text.replace(/…$/, '').slice(0, 60), kind: 'prompt' }) }, p.text),
            h(
              'div',
              { class: 'panel-meta' },
              `${nf.format(p.trees)} ${p.trees === 1 ? 'tree' : 'trees'}, ${cf.format(p.fresh)} fresh tokens, ${cf.format(p.cache)} cache reads`,
            ),
          ),
        ),
      ),
    ),
  )

  const simple = (title, section, href, tipKey) => {
    const list = by(section)
    return h(
      'section',
      { class: 'panel-sec' },
      h('h3', {}, `${title} `, ...(tip(tipKey) ?? [])),
      list.length
        ? h(
            'ol',
            { class: 'panel-list' },
            list.map((r) =>
              h(
                'li',
                {},
                h('a', { href: href(r) }, r.label || '(none)'),
                h(
                  'div',
                  { class: 'panel-meta' },
                  `${nf.format(r.calls)} ${section === 'agent_type' ? 'subagents' : 'calls'} in ${nf.format(r.sessions)} ${r.sessions === 1 ? 'tree' : 'trees'}`,
                  section === 'agent_type'
                    ? `, ${cf.format(r.cache_read_tokens)} cache reads, ${cf.format(r.avg_context_tokens)} average context`
                    : '',
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'None in this slice.'),
    )
  }
  out.push(simple('Top tools', 'tool', (r) => link('/search', { q: r.key, kind: 'tool_input' }), 'tool_calls'))
  out.push(
    simple('Top shell programs', 'program', (r) => link('/query/shell_commands', { 'p.program': r.key }), 'program'),
  )
  out.push(
    simple(
      'Top subagent types',
      'agent_type',
      () => link('/compare', { metric: 'subagents', dim: 'agent_type' }),
      'subagents',
    ),
  )
  return out
}

export { fmtTime, TOKEN_PARTS }
