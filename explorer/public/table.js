/**
 * Data tables for query results.
 * - Sorting follows the sortable-table guide: a button in each `<th scope="col">`, `aria-sort` on the sorted header only,
 *   one status message per sort, and the existing `<tr>` elements move (they are not built again).
 * - Layout follows the responsive-table guide: a focusable, named scroll region with sticky headers. The wrapper is a
 *   size container; below 560 px each row becomes a block with a label in front of each value (`data-label`).
 */
import {
  NUMERIC,
  announce,
  columnKind,
  fmtAgo,
  fmtTime,
  fmtValue,
  h,
  fill,
  icon,
  label,
  nf,
  none,
  prUrl,
  shortId,
  sessionLink,
} from './core.js'
import { hasTip, tip } from './glossary.js'
import { nextId } from './widgets.js'

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const move = (parent, node) =>
  node.isConnected && node.parentNode === parent && Object.hasOwn(Element.prototype, 'moveBefore')
    ? parent.moveBefore(node, null)
    : parent.append(node)
export const sortIcon = () => icon(['M8 9l4-4 4 4', 'M8 15l4 4 4-4'], { size: 14, cls: 'icon sort-icon' })

/** Builds the contents of one cell (`td`, or `th` for the row header). */
export function cell(row, col, kind, { group = null, split = null, tag = 'td' } = {}) {
  const v = row[col.name]
  const td = h(tag, tag === 'th' ? { scope: 'row' } : {})
  td.dataset.label = label(col.name === 'key2' && split ? 'key' : col.name, col.name === 'key2' ? split : group)
  if (NUMERIC.has(kind)) {
    td.classList.add('num')
    if (v === null || v === undefined) return td
    td.dataset.value = v
    td.textContent = fmtValue(v, kind)
    return td
  }
  if (kind === 'time') {
    if (!v) return td
    td.dataset.value = Date.parse(v)
    td.append(h('time', { datetime: v }, fmtTime(v)))
    return td
  }
  if (kind === 'array') {
    if (!v?.length) return td
    for (const item of v) {
      const url = col.name === 'pr_refs' || col.name === 'pr' ? prUrl(item) : null
      td.append(
        url
          ? h('a', { class: 'chip', href: url, target: '_blank', rel: 'noreferrer noopener' }, item)
          : h('span', { class: 'chip' }, item),
      )
    }
    return td
  }
  if (v === '' || v === null || v === undefined) {
    if (col.name === 'title') td.append(none('(no prompt)'))
    else if (col.name === 'key' || col.name === 'key2' || col.name === 'agent_type' || label(col.name) !== col.name)
      td.append(none())
    return td
  }
  if (col.name === 'session_id') {
    td.append(h('a', { href: sessionLink(v), class: 'mono' }, shortId(v)))
    return td
  }
  if (col.name === 'pr' && prUrl(v)) {
    td.append(h('a', { href: prUrl(v), target: '_blank', rel: 'noreferrer noopener' }, v))
    return td
  }
  if (col.name === 'title') {
    td.classList.add('wrap')
    td.textContent = v
    return td
  }
  if (col.name === 'cwd') {
    td.classList.add('path', 'mono')
    td.textContent = v.replace(/^\/(home|Users)\/[^/]+/, '~')
    return td
  }
  td.textContent = v
  return td
}

/** Wraps a table in a named, keyboard-scrollable region (responsive-table guide). */
export function tableRegion(table, captionText) {
  const caption = h('caption', { id: nextId('cap'), class: 'visually-hidden' }, captionText)
  table.prepend(caption)
  return h('div', { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-labelledby': caption.id }, table)
}

/**
 * A sortable table of a query result.
 * @param {object} opts
 * @param {string} opts.caption - accessible name of the table
 * @param {(row) => void} [opts.onRow] - called on a row click (a link in the row still works on its own)
 * @param {string[]} [opts.columns] - columns to show, in order (default: all)
 */
export function dataTable(
  result,
  { caption = 'Query result', group = null, split = null, onRow = null, columns = null, limit = 500 } = {},
) {
  const cols = columns ? columns.map((n) => result.columns.find((c) => c.name === n)).filter(Boolean) : result.columns
  const kinds = cols.map(columnKind)
  const rows = result.rows.slice()
  const table = h('table', { id: nextId('tbl') })
  const tbody = h('tbody')
  const trOf = new Map()
  let shown = 0
  const addRows = (upTo) => {
    const frag = document.createDocumentFragment()
    for (const r of rows.slice(shown, upTo)) {
      const tr = h(
        'tr',
        { class: onRow ? 'click' : null },
        cols.map((c, i) => cell(r, c, kinds[i], { group, split, tag: i === 0 ? 'th' : 'td' })),
      )
      if (onRow)
        tr.addEventListener('click', (e) => {
          if (!e.target.closest('a, button')) onRow(r)
        })
      trOf.set(r, tr)
      frag.append(tr)
    }
    tbody.append(frag)
    shown = Math.min(upTo, rows.length)
  }
  addRows(limit)
  const headRow = h(
    'tr',
    {},
    cols.map((c, i) =>
      h(
        'th',
        {
          scope: 'col',
          class: NUMERIC.has(kinds[i]) ? 'num' : null,
          dataset: { type: NUMERIC.has(kinds[i]) || kinds[i] === 'time' ? 'number' : 'text', name: c.name },
        },
        h(
          'button',
          { type: 'button', class: 'sort-btn', command: '--sort', commandfor: table.id },
          label(c.name === 'key2' && split ? 'key' : c.name, c.name === 'key2' ? split : group),
          sortIcon(),
        ),
        (() => {
          const key = c.name === 'key' ? group : c.name === 'key2' ? split : c.name
          return key && hasTip(key) ? tip(key) : null
        })(),
      ),
    ),
  )
  table.append(h('thead', {}, headRow), tbody)

  const sortBy = (button) => {
    const th = button.closest('th')
    const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending'
    for (const header of headRow.cells) header.removeAttribute('aria-sort')
    th.setAttribute('aria-sort', direction)
    const { name, type } = th.dataset
    const factor = direction === 'ascending' ? 1 : -1
    const value = (r) => {
      const v = r[name]
      return Array.isArray(v) ? v.join(' ') : v
    }
    const empty = (v) => v === null || v === undefined || v === ''
    rows.sort((a, b) => {
      const x = value(a)
      const y = value(b)
      if (empty(x) || empty(y)) return empty(x) - empty(y)
      if (type === 'number')
        return factor * ((typeof x === 'string' ? Date.parse(x) : x) - (typeof y === 'string' ? Date.parse(y) : y))
      return factor * collator.compare(String(x), String(y))
    })
    for (const r of rows.slice(0, shown)) if (trOf.has(r)) move(tbody, trOf.get(r))
    if (rows.slice(0, shown).some((r) => !trOf.has(r))) {
      fill(tbody)
      trOf.clear()
      const n = shown
      shown = 0
      addRows(n)
    }
    announce(`Sorted by ${button.textContent.trim()}, ${direction}, ${nf.format(rows.length)} rows`)
  }
  if ('CommandEvent' in window) {
    table.addEventListener('command', (e) => {
      if (e.command === '--sort') sortBy(e.source)
    })
  } else {
    headRow.addEventListener('click', (e) => {
      const b = e.target.closest('button.sort-btn')
      if (b) sortBy(b)
    })
  }

  const wrap = h('div', {}, tableRegion(table, caption))
  if (rows.length > shown) {
    const more = h(
      'button',
      {
        type: 'button',
        onclick: () => {
          addRows(rows.length)
          more.remove()
        },
      },
      `Show all ${nf.format(rows.length)} rows`,
    )
    wrap.append(more)
  }
  return wrap
}

export function csvButton(result, filename) {
  return h(
    'button',
    {
      type: 'button',
      onclick: () => {
        const esc = (v) => {
          const s = Array.isArray(v) ? v.join(' ') : v === null || v === undefined ? '' : String(v)
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        }
        const text = [
          result.columns.map((c) => esc(c.name)).join(','),
          ...result.rows.map((r) => result.columns.map((c) => esc(r[c.name])).join(',')),
        ].join('\n')
        const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
        const a = h('a', { href: url, download: `${filename}.csv` })
        document.body.append(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      },
    },
    'Download CSV',
  )
}

/** Row count, cut warning and run time, as separate items of a flex row. */
export function resultMeta(result) {
  return [
    h('span', {}, `${nf.format(result.rows.length)} rows`),
    result.truncated ? h('strong', {}, `cut at ${nf.format(result.rowCap)} rows`) : null,
    h('span', {}, `${(result.elapsedMs / 1000).toFixed(2)} s in ClickHouse`),
    result.rowsRead !== null ? h('span', {}, `${nf.format(result.rowsRead)} rows read`) : null,
  ]
}

/** "3 days ago" with the exact time in a `<time>` element for assistive tech and copy. */
export const agoCell = (iso) => (iso ? h('time', { datetime: iso }, fmtAgo(iso)) : '')
