/**
 * intellagents explorer: one page with hash routes `#/`, `#/sessions`, `#/session/<id>`, `#/compare`, `#/search`,
 * `#/query/<name>` and `#/sql`. Each route draws into its own view element under `<main>`.
 * - List pages (Sessions, Search) stay cached while a session is open: going back shows them again at once,
 *   at the same scroll position (`content-visibility: hidden` + `inert`, at most one cached view per page).
 * - Going between a list and a session runs a same-document view transition; the session title is the shared element.
 * <agent>Pages are in pages.js (lists, dashboards) and reader.js (session). Shared helpers are in core.js.</agent>
 */
import {
  DEFAULT_RANGE,
  FILTER_KEYS,
  ORIGINS,
  RANGES,
  currentFilters,
  fill,
  h,
  label,
  link,
  main,
  navState,
  nextPage,
  parseHash,
  runQuery,
  setParams,
  useView,
} from './core.js'
import { destroyCharts } from './chart.js'
import { leaveSession, pageSession, readerHandlesHash } from './reader.js'
import { tip, wireToggletips } from './glossary.js'
import { pageCompare, pageHome, pageQuery, pageSearch, pageSessions, pageSql, pageTrends } from './pages.js'

const filtersForm = document.getElementById('filters')
const CACHEABLE = { sessions: 'Sessions', search: 'Search results' }
/** Cached list views by page name: `{ el, key, scrollY, onShow }`. */
const cached = new Map()
let active = null

/* ---------------------------------------------------------------- filter bar */

let filterValuesCache = { key: null, promise: null }

async function renderFilters(show) {
  filtersForm.closest('search').hidden = !show
  if (!show) return
  const f = currentFilters()
  const change = (key) => (e) => setParams({ [key]: e.target.value })
  /** A filter field. A glossary term gets its "?" toggletip next to the label, outside the `<label>` element. */
  const fieldWithTip = (key, text, control) => {
    control.id = `f-${key}`
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, h('label', { for: control.id }, text), tip(key)),
      control,
    )
  }
  const select = (key, text, options) => {
    const values = options.slice()
    if (f[key] && !values.some((o) => o.value === f[key])) values.unshift({ value: f[key], parts: 0 })
    return fieldWithTip(
      key,
      text,
      h(
        'select',
        { name: key, onchange: change(key) },
        h('option', { value: '' }, 'All'),
        values.map((o) => h('option', { value: o.value, selected: o.value === f[key] }, o.value)),
      ),
    )
  }
  const datalistInput = (key, text, options, placeholder) => {
    const id = `dl-${key}`
    return h(
      'div',
      {},
      fieldWithTip(
        key,
        text,
        h('input', { type: 'search', name: key, value: f[key], list: id, placeholder, onchange: change(key) }),
      ),
      h(
        'datalist',
        { id },
        options.map((o) => h('option', { value: o.value })),
      ),
    )
  }
  const originSel = fieldWithTip(
    'origin',
    'Origin',
    h(
      'select',
      { name: 'origin', onchange: change('origin') },
      ORIGINS.map(([v, t]) =>
        h(
          'option',
          { value: v, selected: v === f.origin || (v === '' && !['automated', 'all'].includes(f.origin)) },
          t,
        ),
      ),
    ),
  )
  const rangeSel = h(
    'label',
    { class: 'field' },
    h('span', {}, 'Time'),
    h(
      'select',
      { name: 'range', onchange: (e) => setParams({ range: e.target.value === DEFAULT_RANGE ? '' : e.target.value }) },
      RANGES.map(([k, t]) => h('option', { value: k, selected: k === f.range }, t)),
    ),
  )
  const custom =
    f.range === 'custom'
      ? [
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'From'),
            h('input', { type: 'datetime-local', value: f.from, onchange: change('from') }),
          ),
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'To'),
            h('input', { type: 'datetime-local', value: f.to, onchange: change('to') }),
          ),
        ]
      : []
  const cacheKey = `${f.range}|${f.from}|${f.to}|${Math.floor(Date.now() / 300000)}`
  if (filterValuesCache.key !== cacheKey)
    filterValuesCache = { key: cacheKey, promise: runQuery('filter_values', {}, { filters: f }) }
  let byDim = {}
  try {
    const res = await filterValuesCache.promise
    for (const r of res.rows) (byDim[r.dim] ??= []).push({ value: r.value, parts: r.parts })
  } catch (error) {
    filterValuesCache.key = null
    byDim = {}
    console.error(error)
  }
  const anyFilter = FILTER_KEYS.some((k) => k !== 'range' && f[k]) || f.range !== DEFAULT_RANGE
  fill(
    filtersForm,
    rangeSel,
    ...custom,
    originSel,
    select('project', 'Project', byDim.project ?? []),
    select('host', 'Host', byDim.host ?? []),
    select('harness', 'Harness', byDim.harness ?? []),
    select('client', 'Client', byDim.client ?? []),
    select('model', 'Model', byDim.model ?? []),
    datalistInput('ticket', 'Ticket', byDim.ticket ?? [], 'ENG-1234'),
    datalistInput('pr', 'Pull request', byDim.pr ?? [], 'owner/repo#123'),
    anyFilter
      ? h(
          'button',
          {
            type: 'button',
            class: 'reset link',
            onclick: () => setParams(Object.fromEntries(FILTER_KEYS.map((k) => [k, '']))),
          },
          'Clear filters',
        )
      : null,
  )
}
filtersForm.addEventListener('submit', (e) => e.preventDefault())

/* ---------------------------------------------------------------- views */

const pageOf = (hash) => parseHash(hash).parts[0] ?? ''

function hideView(el) {
  el.classList.add('inactive')
  el.inert = true
  el.setAttribute('aria-hidden', 'true')
}
function showView(el) {
  el.classList.remove('inactive')
  el.inert = false
  el.removeAttribute('aria-hidden')
}

/**
 * Draws the page of the current hash. `oldHash` is the hash before the change: a list page that opens a session
 * is cached under it, so the back link and the browser back button find it again.
 */
function render(oldHash = '', { leaveScroll = scrollY } = {}) {
  nextPage()
  destroyCharts()
  leaveSession()
  const { parts } = parseHash()
  const page = parts[0] ?? ''
  for (const a of document.querySelectorAll('[data-nav]')) {
    const on = a.dataset.nav === ({ '': 'home', session: 'sessions' }[page] ?? page)
    a.classList.toggle('active', on)
    if (on) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
    a.href = link(a.getAttribute('href').replace(/^#/, '').split('?')[0])
  }
  renderFilters(!['session', 'sql'].includes(page))
  document.title = `${{ '': 'Overview', sessions: 'Sessions', session: 'Session', compare: 'Compare', trends: 'Trends', search: 'Search', query: 'Queries', sql: 'SQL' }[page] ?? 'intellagents'} · intellagents`

  if (active) {
    if (CACHEABLE[active.page] && page === 'session') {
      hideView(active.el)
      for (const [p, entry] of cached)
        if (p !== active.page) {
          entry.el.remove()
          cached.delete(p)
        }
      const inner = [...active.el.querySelectorAll('.table-wrap')].map((el) => [el, el.scrollTop, el.scrollLeft])
      cached.set(active.page, { el: active.el, key: oldHash, scrollY: leaveScroll, inner, onShow: active.onShow })
      navState.listHash = oldHash
      navState.listLabel = CACHEABLE[active.page]
    } else {
      active.el.remove()
    }
    active = null
  }
  const hit = cached.get(page)
  if (hit && hit.key === location.hash) {
    cached.delete(page)
    showView(hit.el)
    useView(hit.el)
    active = { page, el: hit.el, onShow: hit.onShow }
    const restore = () => {
      scrollTo({ top: hit.scrollY, behavior: 'instant' })
      for (const [el, top, left] of hit.inner) {
        el.scrollTop = top
        el.scrollLeft = left
      }
    }
    restore()
    hit.onShow?.()
    return { restored: true, restore }
  }
  if (hit) {
    hit.el.remove()
    cached.delete(page)
  }
  if (page !== 'session') {
    navState.listHash = ''
    navState.listLabel = ''
  }

  const el = h('div', { class: 'spa-view' })
  main.append(el)
  useView(el)
  active = { page, el, onShow: null }
  scrollTo({ top: 0, behavior: 'instant' })
  const done = (out) => {
    if (active?.el === el && out?.onShow) active.onShow = out.onShow
  }
  try {
    if (page === '') pageHome()
    else if (page === 'sessions') pageSessions()
    else if (page === 'session' && parts[1]) pageSession(parts[1])
    else if (page === 'compare') pageCompare().catch(showError)
    else if (page === 'trends') pageTrends().catch(showError)
    else if (page === 'search') done(pageSearch())
    else if (page === 'query') pageQuery(parts[1]).catch(showError)
    else if (page === 'sql') pageSql()
    else fill(el, h('p', {}, 'This page does not exist. ', h('a', { href: '#/' }, 'Go to the overview.')))
  } catch (error) {
    showError(error)
  }
  return { restored: false }
}

function showError(error) {
  if (active) fill(active.el, h('div', { class: 'error' }, error.message))
}

/** Removes the temporary `view-transition-name` of the shared title after a transition. */
function clearTransitionNames() {
  for (const el of document.querySelectorAll('.session-title, .title-link, .card-link'))
    el.style.removeProperty('view-transition-name')
}

/** After a page change, focus goes to the session row that the user came back to, else to the page heading. */
function routeFocus(fromSession) {
  const back =
    fromSession &&
    active?.el.querySelector(
      `[data-session-id="${CSS.escape(fromSession)}"] a, a.card-link[href*="${CSS.escape(fromSession)}"]`,
    )
  const target = back || active?.el.querySelector('#page-title') || main
  target.focus({ preventScroll: Boolean(back) })
}

window.addEventListener('hashchange', (e) => {
  const oldHash = new URL(e.oldURL).hash
  if (readerHandlesHash(oldHash, location.hash)) return
  const from = pageOf(oldHash)
  const to = pageOf(location.hash)
  const fromSession = from === 'session' ? parseHash(oldHash).parts[1] : null
  const pageChange = from !== to
  const leaveScroll = scrollY
  let restore = null
  const update = () => {
    const out = render(oldHash, { leaveScroll })
    restore = out.restore ?? null
    if (out.restored && fromSession) {
      const row = active.el.querySelector(`[data-session-id="${CSS.escape(fromSession)}"] .title-link`)
      if (row) row.style.viewTransitionName = 'session-title'
    }
  }
  if (pageChange && (from === 'session' || to === 'session') && document.startViewTransition) {
    const t = document.startViewTransition(update)
    t.finished.finally(() => {
      restore?.()
      requestAnimationFrame(() => restore?.())
      clearTransitionNames()
      routeFocus(fromSession)
    })
  } else {
    update()
    clearTransitionNames()
    if (pageChange) routeFocus(fromSession)
  }
})

/** Keeps `--top-h` equal to the height of the sticky top bar, for the sticky reader bar and `scroll-padding-top`. */
const topBar = document.querySelector('.top')
new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${topBar.offsetHeight}px`)).observe(
  topBar,
)

/** Wires toggletips (glossary.js) in content that pages add later, once per frame. */
let wirePending = false
new MutationObserver(() => {
  if (wirePending) return
  wirePending = true
  requestAnimationFrame(() => {
    wirePending = false
    wireToggletips(document)
  })
}).observe(document.body, { childList: true, subtree: true })

document.getElementById('skip').addEventListener('click', () => {
  const target = active?.el.querySelector('#page-title') ?? main
  target.focus()
})

render()
wireToggletips(document)
export { label }
