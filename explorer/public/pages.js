/**
 * The list and dashboard pages: Overview, Sessions (leaderboard), Compare (with distributions), Search, Queries and SQL.
 * The session page is in reader.js.
 */
import {
  GROUP_LABELS,
  IDENTIFIERS,
  NUMERIC,
  announce,
  api,
  card,
  cf,
  columnKind,
  currentFilters,
  fill,
  filterParams,
  fmtSeconds,
  fmtTime,
  fmtValue,
  getQueries,
  h,
  label,
  link,
  navState,
  nf,
  none,
  oneLine,
  pageSeq,
  parseHash,
  pf,
  runQuery,
  section,
  sessionLink,
  setParams,
  shortId,
  tile,
  view,
  TOKEN_PARTS,
} from './core.js'
import { chartCard, tokenPartsGrid } from './chart.js'
import { openExplain } from './explain.js'
import { tip, wireToggletips } from './glossary.js'
import { setPendingTitle } from './reader.js'
import { flagChips, originChip, tokenBar } from './tokens.js'
import { agoCell, csvButton, dataTable, resultMeta, sortIcon, tableRegion } from './table.js'
import { Highlights } from './widgets.js'

export function filterDescription(f = currentFilters()) {
  const RANGE_TEXT = {
    '24h': 'Last 24 hours',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
    '90d': 'Last 90 days',
    '365d': 'Last year',
    all: 'All time',
  }
  const parts = [
    f.range === 'custom' ? `${f.from || '…'} to ${f.to || 'now'}` : (RANGE_TEXT[f.range] ?? 'Last 30 days'),
  ]
  for (const k of ['project', 'host', 'harness', 'client', 'model', 'ticket', 'pr'])
    if (f[k]) parts.push(`${k === 'pr' ? 'PR' : label(k)} ${f[k]}`)
  if (!f.project) parts.push('all projects')
  return parts.join(', ')
}

const pageHead = (title, sub) =>
  h(
    'header',
    { class: 'page-head' },
    h('h1', { id: 'page-title', tabindex: '-1' }, title),
    sub ? h('p', { class: 'muted' }, sub) : null,
  )

/**
 * Opens a session from a list row with a shared-element view transition of its title (see app.js).
 * The title element gets `view-transition-name: session-title` until the transition ends.
 */
export function openSession(href, title, titleEl) {
  setPendingTitle(title)
  if (titleEl) titleEl.style.viewTransitionName = 'session-title'
  location.hash = href
}
const plainClick = (e) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey

/* ---------------------------------------------------------------- Overview */

const TOKEN_COLS = [
  'input_tokens',
  'cache_write_tokens',
  'cache_read_tokens',
  'output_tokens',
  'requests',
  'avg_context_tokens',
]

/** All input the model read in a request: uncached input, cache writes and cache reads. */
const inputTotal = (r) => r.input_tokens + r.cache_write_tokens + r.cache_read_tokens

/** Legend names in the Overview input chart, which splits input into cached and uncached. */
const INPUT_SPLIT_TEXT = {
  cache_read_tokens: 'Cache reads (cached)',
  cache_write_tokens: 'Cache writes (uncached, saved to the cache)',
  input_tokens: 'Input (uncached, not saved)',
}

export function pageHome() {
  const tiles = h('div', { class: 'tiles' })
  const originNote = h('div')
  const daily = h('div')
  const byProject = h('div')
  const tools = h('div')
  const recent = h('div')
  const params = parseHash().params
  const f = currentFilters()
  fill(
    view,
    pageHead('Overview', `${filterDescription()}, ${originText(f)}.`),
    originNote,
    tiles,
    card([h('h2', {}, 'Tokens per day'), h('span', { class: 'muted card-note' }, 'Select a day to see why.')], daily),
    h(
      'div',
      { class: 'grid-2' },
      card('By project', byProject),
      card(
        [
          h('h2', {}, 'Top tools'),
          h('a', { href: link('/compare', { metric: 'tool_calls', dim: 'tool' }) }, 'Compare tools'),
        ],
        tools,
      ),
    ),
    card([h('h2', {}, 'Recent sessions'), h('a', { href: link('/sessions') }, 'All sessions')], recent),
  )
  section(
    tiles,
    () => runQuery('overview_totals', { group: 'harness' }),
    (res) => {
      const sum = (k) => res.rows.reduce((t, r) => t + (r[k] ?? 0), 0)
      const parts = Object.fromEntries(TOKEN_PARTS.map((p) => [p.key, sum(p.key)]))
      const ctx = sum('requests')
        ? (parts.input_tokens + parts.cache_read_tokens + parts.cache_write_tokens) / sum('requests')
        : 0
      return [
        tile('Sessions', sum('sessions'), `${nf.format(sum('subagents'))} subagents`, 'session'),
        tile('Prompts', sum('prompts')),
        tile('Tool calls', sum('tool_calls'), `${nf.format(sum('tool_errors'))} errors`, 'tool_calls'),
        tile('Requests', sum('requests'), `average context ${cf.format(ctx)} tokens`, 'requests'),
        h(
          'article',
          { class: 'tile wide' },
          h('p', { class: 'label' }, 'Tokens, four parts'),
          tokenBar(parts),
          h(
            'p',
            { class: 'sub' },
            `Cached input ${pf.format(inputTotal(parts) ? parts.cache_read_tokens / inputTotal(parts) : 0)} `,
            tip('cache_hit_rate'),
            ` Fresh tokens ${cf.format(sum('fresh_tokens'))} `,
            tip('fresh_tokens'),
          ),
        ),
      ]
    },
  )
  if (f.origin !== 'all') {
    runQuery('session_origins')
      .then((res) => {
        const auto = res.rows.filter((r) => r.origin === 'automated')
        const inter = res.rows.filter((r) => r.origin === 'interactive').reduce((t, r) => t + r.sessions, 0)
        const hidden = f.origin === 'automated' ? inter : auto.reduce((t, r) => t + r.sessions, 0)
        if (!hidden) return
        const kinds =
          f.origin === 'automated'
            ? ''
            : ` (${auto.map((r) => `${nf.format(r.sessions)} ${r.automation === 'security-review' ? 'security reviews' : 'scripts'}`).join(', ')})`
        fill(
          originNote,
          h(
            'p',
            { class: 'origin-note' },
            `The Origin filter hides ${nf.format(hidden)} ${f.origin === 'automated' ? 'interactive' : 'automated'} sessions${kinds} in this time range. `,
            ...(tip('origin') ?? []),
            ' ',
            h('a', { href: link('/', { origin: 'all' }) }, 'Show all sessions'),
          ),
        )
      })
      .catch(() => {})
  }
  section(
    daily,
    () => runQuery('overview_daily', { group: 'project' }),
    (res) => {
      const days = new Map()
      for (const r of res.rows) {
        const d = days.get(r.day) ?? { day: r.day, ...Object.fromEntries(TOKEN_PARTS.map((p) => [p.key, 0])) }
        for (const p of TOKEN_PARTS) d[p.key] += r[p.key] ?? 0
        days.set(r.day, d)
      }
      const rows = [...days.values()]
      for (const d of rows) d.cache_hit_rate = inputTotal(d) ? d.cache_read_tokens / inputTotal(d) : null
      const result = {
        columns: [
          { name: 'day', type: 'Date' },
          ...TOKEN_PARTS.map((p) => ({ name: p.key, type: 'UInt64' })),
          { name: 'cache_hit_rate', type: 'Float64' },
        ],
        rows,
      }
      const part = Object.fromEntries(TOKEN_PARTS.map((p) => [p.key, p]))
      const sum = Object.fromEntries(TOKEN_PARTS.map((p) => [p.key, rows.reduce((t, r) => t + r[p.key], 0)]))
      const onPick = ({ label: day }) =>
        openExplain({ dim: 'day', value: day, when: `On ${day}, ${filterDescription()}` })
      const opts = { sortX: true, showSelect: false, height: 260, onPick }
      const figure = (title, tipKey, note, chart, cls = '') =>
        h(
          'figure',
          { class: `part-chart ${cls}` },
          h(
            'figcaption',
            {},
            h('span', { class: 'part-name' }, title),
            ' ',
            ...(tip(tipKey) ?? []),
            h('span', { class: 'part-total' }, note),
          ),
          chart,
        )
      const uncached = sum.input_tokens + sum.cache_write_tokens
      return h(
        'div',
        { class: 'daily-grid' },
        figure(
          'Input tokens, cached and uncached',
          'input_side',
          `${cf.format(sum.cache_read_tokens)} cached, ${cf.format(uncached)} uncached`,
          chartCard(
            result,
            { kind: 'bar', x: ['day'] },
            {
              ...opts,
              parts: [part.cache_read_tokens, part.cache_write_tokens, part.input_tokens].map((p) => ({
                ...p,
                text: INPUT_SPLIT_TEXT[p.key],
              })),
            },
          ),
        ),
        figure(
          'Output tokens',
          'output_tokens',
          cf.format(sum.output_tokens),
          chartCard(result, { kind: 'bar', x: ['day'] }, { ...opts, parts: [part.output_tokens] }),
        ),
        figure(
          'Cached input %',
          'cache_hit_rate',
          `${pf.format(inputTotal(sum) ? sum.cache_read_tokens / inputTotal(sum) : 0)} over the range`,
          chartCard(
            result,
            { kind: 'line', x: ['day'], y: ['cache_hit_rate'] },
            { ...opts, height: 220, metric: 'cache_hit_rate', color: '--tok-cread', axis: { zero: false, max: 1 } },
          ),
          'span-all',
        ),
      )
    },
  )
  section(
    byProject,
    () => runQuery('overview_totals', { group: 'project' }),
    (res) =>
      res.rows.length
        ? dataTable(res, {
            caption: 'Totals by project',
            group: 'project',
            columns: ['key', 'sessions', 'tool_calls', 'tool_errors', ...TOKEN_COLS],
            onRow: (r) => openExplain({ dim: 'project', value: r.key, when: filterDescription() }),
          })
        : h('p', { class: 'muted' }, 'No data for these filters.'),
  )
  section(
    tools,
    () => runQuery('tools', { group: 'tool' }),
    (res) =>
      chartCard(
        res,
        { kind: 'hbar', x: ['key'], y: ['calls', 'errors', 'error_rate', 'median_ms'] },
        {
          group: 'tool',
          onPick: ({ label: t }) =>
            openExplain({ dim: 'tool', value: t === '(none)' ? '' : t, when: filterDescription() }),
        },
      ),
  )
  section(
    recent,
    () => runQuery('sessions_list'),
    (res) =>
      res.rows.length
        ? dataTable(
            { ...res, rows: res.rows.slice(0, 10) },
            {
              caption: 'Recent sessions',
              columns: [
                'title',
                'last_ts',
                'project',
                'origin',
                'tool_calls',
                'requests',
                'avg_context_tokens',
                'cache_read_tokens',
                'output_tokens',
              ],
              onRow: (r) => openSession(sessionLink(r.session_id), r.title, null),
            },
          )
        : h('p', { class: 'muted' }, 'No sessions for these filters.'),
  )
}

const originText = (f) =>
  f.origin === 'all'
    ? 'all sessions'
    : f.origin === 'automated'
      ? 'automated sessions only'
      : 'interactive sessions only'

/* ---------------------------------------------------------------- Sessions leaderboard */

/** Range parameters of sessions_list, by the metric of a Distributions chart. */
export const RANGES = {
  fresh_tokens: { min: 'min_fresh_tokens', max: 'max_fresh_tokens', what: 'fresh tokens', fmt: (v) => cf.format(v) },
  cache_read_tokens: {
    min: 'min_cache_read_tokens',
    max: 'max_cache_read_tokens',
    what: 'cache reads',
    fmt: (v) => cf.format(v),
  },
  subagents: { min: 'min_subagents', max: 'max_subagents', what: 'subagents', fmt: (v) => nf.format(v) },
  tool_calls: { min: 'min_tool_calls', max: 'max_tool_calls', what: 'tool calls', fmt: (v) => nf.format(v) },
  duration_s: { min: 'min_duration_s', max: 'max_duration_s', what: 'duration', fmt: (v) => fmtSeconds(v) },
}
const RANGE_KEYS = Object.values(RANGES).flatMap((r) => [r.min, r.max])

const SESSION_COLS = [
  { key: 'title', text: 'Session', tip: 'session' },
  { key: 'last_ts', text: 'Last activity', sort: 'last_ts' },
  { key: 'duration_s', text: 'Duration', sort: 'duration_s', num: true },
  { key: 'subagents', text: 'Subagents', sort: 'subagents', num: true, tip: 'subagents' },
  { key: 'tool_calls', text: 'Tool calls', sort: 'tool_calls', num: true, tip: 'tool_calls' },
  { key: 'tool_errors', text: 'Errors', sort: 'tool_errors', num: true },
  { key: 'requests', text: 'Requests', sort: 'requests', num: true, tip: 'requests' },
  {
    key: 'avg_context_tokens',
    text: 'Avg context',
    sort: 'avg_context_tokens',
    num: true,
    tok: true,
    tip: 'avg_context_tokens',
  },
  { key: 'input_tokens', text: 'Input (uncached)', num: true, tok: true, tip: 'input_tokens' },
  { key: 'cache_write_tokens', text: 'Cache writes', num: true, tok: true, tip: 'cache_write_tokens' },
  {
    key: 'cache_read_tokens',
    text: 'Cache reads',
    sort: 'cache_read_tokens',
    num: true,
    tok: true,
    tip: 'cache_read_tokens',
  },
  { key: 'output_tokens', text: 'Output', sort: 'output_tokens', num: true, tok: true, tip: 'output_tokens' },
]
const SORT_TEXT = {
  last_ts: 'Last activity',
  fresh_tokens: 'Fresh tokens',
  output_tokens: 'Output',
  cache_read_tokens: 'Cache reads',
  avg_context_tokens: 'Avg context per request',
  requests: 'Requests',
  subagents: 'Subagents',
  tool_calls: 'Tool calls',
  tool_errors: 'Tool errors',
  duration_s: 'Duration',
  first_ts: 'First activity',
  prompts: 'Prompts',
}

export function pageSessions() {
  const params = parseHash().params
  const st = {
    search: params.get('q') ?? '',
    sort: SORT_TEXT[params.get('sort')] ? params.get('sort') : 'last_ts',
    asc: params.get('asc') === '1',
    page: Math.max(0, Number(params.get('page')) || 0),
    ranges: Object.fromEntries(RANGE_KEYS.filter((k) => params.get(k)).map((k) => [k, params.get(k)])),
  }
  const input = h('input', {
    type: 'search',
    id: 'sessions-q',
    name: 'q',
    value: st.search,
    autocomplete: 'off',
    placeholder: 'Title, folder, branch, ticket, PR or ID',
  })
  const sortSel = h(
    'select',
    { id: 'sessions-sort' },
    Object.entries(SORT_TEXT).map(([k, t]) => h('option', { value: k }, t)),
  )
  const form = h(
    'form',
    { class: 'controls' },
    h('label', { for: 'sessions-q', class: 'field' }, h('span', {}, 'Search sessions'), input),
    h('button', { type: 'submit' }, 'Search'),
    h('label', { for: 'sessions-sort', class: 'field' }, h('span', {}, 'Sort by, largest first'), sortSel),
  )
  const meta = h('p', { class: 'result-meta' })
  const pager = h('nav', { class: 'pager', 'aria-label': 'Session pages' })
  const rangeNote = h('div')
  const table = h('table', { class: 'leaderboard' })
  const tbody = h('tbody')
  const headRow = h(
    'tr',
    {},
    SESSION_COLS.map((c) =>
      c.sort
        ? h(
            'th',
            { scope: 'col', class: c.num ? 'num' : null, dataset: { sort: c.sort } },
            h('button', { type: 'button', class: 'sort-btn' }, c.text, sortIcon()),
            c.tip ? tip(c.tip) : null,
          )
        : h('th', { scope: 'col', class: c.num ? 'num' : null }, c.text, c.tip ? [' ', tip(c.tip)] : null),
    ),
  )
  table.append(h('thead', {}, headRow), tbody)
  const region = tableRegion(table, 'Sessions, totals include subagents')
  const syncSort = () => {
    sortSel.value = st.sort
    for (const th of headRow.cells) {
      if (th.dataset.sort === st.sort) th.setAttribute('aria-sort', st.asc ? 'ascending' : 'descending')
      else th.removeAttribute('aria-sort')
    }
  }
  syncSort()
  fill(
    view,
    pageHead(
      'Sessions',
      `${filterDescription()}, ${originText(currentFilters())}. Totals include subagents. Flags mark trees above the 95th percentile.`,
    ),
    h('search', {}, form),
    rangeNote,
    meta,
    region,
    pager,
  )

  const rowOf = new Map()
  const makeRow = (r) => {
    const href = sessionLink(r.session_id)
    const titleLink = h(
      'a',
      { class: 'title-link', href },
      r.title ? oneLine(r.title, 160) : `Session ${shortId(r.session_id)}`,
    )
    titleLink.addEventListener('click', (e) => {
      if (plainClick(e)) {
        e.preventDefault()
        openSession(href, r.title, titleLink)
      }
    })
    const cells = SESSION_COLS.slice(1).map((c) => {
      const v = r[c.key]
      if (c.key === 'last_ts') return h('td', {}, agoCell(v), h('span', { class: 'row-sub' }, fmtTime(v)))
      if (c.key === 'duration_s') return h('td', { class: 'num' }, fmtSeconds(v))
      return h(
        'td',
        { class: `num${c.key === 'tool_errors' && v ? ' has-err' : ''}`, dataset: { value: v } },
        c.tok ? cf.format(v) : nf.format(v),
      )
    })
    const tr = h(
      'tr',
      { class: 'click', dataset: { sessionId: r.session_id } },
      h(
        'th',
        { scope: 'row', class: 'wrap' },
        titleLink,
        h(
          'span',
          { class: 'row-sub' },
          originChip(r.origin, r.automation),
          ' ',
          [r.project || '(no project)', r.git_branch || r.worktree, r.host, r.harness].filter(Boolean).join(' · '),
        ),
        flagChips(r, r.session_id),
      ),
      cells,
    )
    SESSION_COLS.forEach((c, i) => {
      tr.cells[i].dataset.label = c.text
    })
    tr.addEventListener('click', (e) => {
      if (!e.target.closest('a, button') && plainClick(e)) openSession(href, r.title, titleLink)
    })
    return tr
  }
  const move = (n) =>
    n.isConnected && Object.hasOwn(Element.prototype, 'moveBefore') ? tbody.moveBefore(n, null) : tbody.append(n)
  const drawRange = () => {
    const active = Object.entries(RANGES).filter(([, r]) => st.ranges[r.min] || st.ranges[r.max])
    fill(
      rangeNote,
      active.length
        ? h(
            'p',
            { class: 'range-note' },
            `Only session trees with ${active.map(([, r]) => `${r.what} ${st.ranges[r.min] ? `from ${r.fmt(Number(st.ranges[r.min]))}` : ''}${st.ranges[r.max] ? ` below ${r.fmt(Number(st.ranges[r.max]))}` : ' or more'}`).join(' and ')}. `,
            h(
              'button',
              {
                type: 'button',
                class: 'link',
                onclick: () => {
                  st.ranges = {}
                  st.page = 0
                  drawRange()
                  load()
                },
              },
              'Show all sessions',
            ),
          )
        : null,
    )
  }
  drawRange()
  let loadSeq = 0
  const load = async ({ announceSort = null } = {}) => {
    const mine = ++loadSeq
    const ps = pageSeq()
    history.replaceState(
      history.state,
      '',
      link('/sessions', {
        q: st.search,
        sort: st.sort === 'last_ts' ? '' : st.sort,
        asc: st.asc ? '1' : '',
        page: st.page || '',
        ...Object.fromEntries(RANGE_KEYS.map((k) => [k, st.ranges[k] ?? ''])),
      }),
    )
    table.setAttribute('aria-busy', 'true')
    try {
      const res = await runQuery(
        'sessions_list',
        { search: st.search, sort: st.sort, asc: st.asc ? 1 : 0, ...st.ranges },
        { page: st.page },
      )
      if (mine !== loadSeq || ps !== pageSeq()) return
      const total = res.rows[0]?.total_rows ?? 0
      const seen = new Set()
      for (const r of res.rows) {
        let tr = rowOf.get(r.session_id)
        if (!tr) {
          tr = makeRow(r)
          rowOf.set(r.session_id, tr)
        }
        seen.add(r.session_id)
        move(tr)
      }
      for (const [id, tr] of rowOf)
        if (!seen.has(id)) {
          tr.remove()
          rowOf.delete(id)
        }
      const size = res.pageSize ?? 100
      const from = st.page * size + 1
      const p95 = res.rows[0]
      fill(
        meta,
        res.rows.length
          ? `Sessions ${nf.format(from)} to ${nf.format(from + res.rows.length - 1)} of ${nf.format(total)}.`
          : 'No sessions match.',
        p95
          ? h(
              'span',
              { class: 'muted' },
              ` 95th percentile: context ${cf.format(p95.p95_avg_context)} avg, ${nf.format(p95.p95_requests)} requests, ${cf.format(p95.p95_cache_reads)} cache reads, ${nf.format(p95.p95_tool_errors)} tool errors.`,
            )
          : null,
      )
      const pages = Math.max(1, Math.ceil(total / size))
      fill(
        pager,
        h(
          'button',
          {
            type: 'button',
            disabled: st.page <= 0,
            onclick: () => {
              st.page -= 1
              load()
            },
          },
          'Previous',
        ),
        h('span', {}, `Page ${nf.format(st.page + 1)} of ${nf.format(pages)}`),
        h(
          'button',
          {
            type: 'button',
            disabled: st.page >= pages - 1,
            onclick: () => {
              st.page += 1
              load()
            },
          },
          'Next',
        ),
      )
      wireToggletips(tbody)
      if (announceSort) announce(`${announceSort}, ${nf.format(total)} sessions`)
    } catch (error) {
      if (mine === loadSeq) fill(meta, h('span', { class: 'error' }, error.message))
    } finally {
      if (mine === loadSeq) table.setAttribute('aria-busy', 'false')
    }
  }
  const sortTo = (key, asc) => {
    st.sort = key
    st.asc = asc
    st.page = 0
    syncSort()
    load({
      announceSort: `Sorted by ${SORT_TEXT[key]}, ${asc ? (key === 'last_ts' ? 'oldest' : 'smallest') : key === 'last_ts' ? 'newest' : 'largest'} first`,
    })
  }
  headRow.addEventListener('click', (e) => {
    const button = e.target.closest('button.sort-btn')
    if (!button) return
    const key = button.closest('th').dataset.sort
    sortTo(key, st.sort === key ? !st.asc : false)
  })
  sortSel.addEventListener('change', () => sortTo(sortSel.value, false))
  let timer = 0
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      st.search = input.value.trim()
      st.page = 0
      load()
    }, 400)
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    clearTimeout(timer)
    st.search = input.value.trim()
    st.page = 0
    load()
  })
  load()
}

/* ---------------------------------------------------------------- Compare and distributions */

const METRIC_GROUPS = [
  {
    text: 'Activity',
    query: 'compare_activity',
    items: [
      ['sessions', 'Sessions'],
      ['prompts', 'Prompts'],
      ['tool_calls', 'Tool calls'],
      ['tool_errors', 'Tool errors'],
      ['subagents', 'Subagents'],
    ],
  },
  {
    text: 'Tokens',
    query: 'compare_tokens',
    items: [
      ['token_parts', 'Tokens, four parts'],
      ['input_tokens', 'Input (uncached)'],
      ['cache_write_tokens', 'Cache writes'],
      ['cache_read_tokens', 'Cache reads'],
      ['output_tokens', 'Output'],
      ['requests', 'Requests'],
      ['avg_context_tokens', 'Avg context per request'],
      ['fresh_tokens', 'Fresh tokens'],
    ],
  },
  { text: 'Cost', query: 'compare_cost', items: [['cost_usd', 'Cost in US dollars (telemetry)']] },
  {
    text: 'Shell',
    query: 'compare_shell',
    items: [
      ['commands', 'Shell commands'],
      ['failed', 'Shell failures'],
    ],
  },
]
export const METRIC_QUERY = Object.fromEntries(
  METRIC_GROUPS.flatMap((g) => g.items.map(([m, t]) => [m, { query: g.query, text: t }])),
)
const DIMENSIONS = [
  'project',
  'model',
  'harness',
  'host',
  'client',
  'origin',
  'automation',
  'agent_type',
  'tool',
  'program',
  'ticket',
  'git_branch',
  'worktree',
  'repo',
  'day',
  'week',
]
const TIME_DIMS = new Set(['day', 'week'])
const metricSelect = (id) =>
  h(
    'select',
    { id },
    METRIC_GROUPS.map((g) =>
      h(
        'optgroup',
        { label: g.text },
        g.items.map(([v, t]) => h('option', { value: v }, t)),
      ),
    ),
  )

/**
 * Chart of one compare result.
 * - "Tokens, four parts": four small charts, one per part ({@link tokenPartsGrid}), each split by the split.
 * - One token part: that part in its fixed color. Other metrics: the metric, stacked by the split.
 */
function compareChart(res, st, onPick, kind = null) {
  const time = TIME_DIMS.has(st.dim)
  if (st.metric === 'token_parts') {
    return tokenPartsGrid(
      res,
      { kind: kind ?? (time ? 'bar' : 'hbar'), x: ['key'], series: st.split !== 'none' ? 'key2' : null },
      TOKEN_PARTS,
      { group: st.dim, seriesGroup: st.split, sortX: time, onPick },
    )
  }
  const tokenParts =
    METRIC_QUERY[st.metric].query === 'compare_tokens' &&
    st.split === 'none' &&
    TOKEN_PARTS.some((p) => p.key === st.metric || st.metric === 'token_parts')
  const hint = {
    kind: kind ?? (time ? 'bar' : 'hbar'),
    x: ['key'],
    y: [st.metric === 'token_parts' ? 'input_tokens' : st.metric],
    series: st.split !== 'none' ? 'key2' : null,
  }
  return chartCard(res, hint, {
    group: st.dim,
    seriesGroup: st.split,
    sortX: time,
    showSelect: false,
    onPick,
    parts:
      tokenParts && st.metric === 'token_parts'
        ? TOKEN_PARTS
        : tokenParts
          ? TOKEN_PARTS.filter((p) => p.key === st.metric)
          : null,
  })
}

export async function pageCompare() {
  const queries = await getQueries()
  const params = parseHash().params
  const st = {
    metric: METRIC_QUERY[params.get('metric')] ? params.get('metric') : 'token_parts',
    dim: params.get('dim') || 'project',
    split: params.get('split') || 'none',
    top: params.get('top') || '30',
  }
  const field = (id, text, control) => h('label', { class: 'field', for: id }, h('span', {}, text), control)
  const metricSel = metricSelect('cmp-metric')
  const dimSel = h(
    'select',
    { id: 'cmp-dim' },
    DIMENSIONS.map((d) => h('option', { value: d }, GROUP_LABELS[d])),
  )
  const splitSel = h(
    'select',
    { id: 'cmp-split' },
    h('option', { value: 'none' }, 'No split'),
    DIMENSIONS.map((d) => h('option', { value: d }, GROUP_LABELS[d])),
  )
  const topSel = h(
    'select',
    { id: 'cmp-top' },
    [
      ['10', 'Top 10'],
      ['20', 'Top 20'],
      ['30', 'Top 30'],
      ['50', 'Top 50'],
      ['100', 'Top 100'],
      ['0', 'All values'],
    ].map(([v, t]) => h('option', { value: v }, t)),
  )
  const note = h('p', { class: 'muted compare-note' })
  const resultHead = h('h2', {})
  const result = h('div')
  const dists = h('div', { class: 'dist-grid' })
  fill(
    view,
    pageHead('Compare', `${filterDescription()}, ${originText(currentFilters())}. Select a bar or a row to see why.`),
    h(
      'form',
      { class: 'controls compare-controls', onsubmit: (e) => e.preventDefault() },
      field('cmp-metric', 'Metric', metricSel),
      field('cmp-dim', 'Compare by', dimSel),
      field('cmp-split', 'Split each bar by', splitSel),
      field('cmp-top', 'Values', topSel),
    ),
    note,
    h('article', { class: 'card' }, h('header', { class: 'card-head' }, resultHead), result),
    h(
      'section',
      { class: 'dists', 'aria-labelledby': 'dist-h' },
      h(
        'header',
        { class: 'section-head' },
        h('h2', { id: 'dist-h' }, 'Distributions per session tree'),
        h(
          'p',
          { class: 'muted' },
          'How many session trees fall in each range. A tree is a top-level session with all its subagents. Select a bar to list those sessions.',
        ),
      ),
      dists,
    ),
  )
  const sync = () => {
    const q = queries.get(METRIC_QUERY[st.metric].query)
    const allowed = new Set(q?.group?.options ?? [])
    if (!allowed.has(st.dim)) st.dim = q?.group?.default ?? 'project'
    if (st.split !== 'none' && (!allowed.has(st.split) || st.split === st.dim)) st.split = 'none'
    metricSel.value = st.metric
    for (const o of dimSel.options) {
      o.disabled = !allowed.has(o.value)
      o.textContent = `${GROUP_LABELS[o.value]}${o.disabled ? ' (not for this metric)' : ''}`
    }
    for (const o of splitSel.options) o.disabled = o.value !== 'none' && (!allowed.has(o.value) || o.value === st.dim)
    dimSel.value = st.dim
    splitSel.value = st.split
    topSel.value = st.top
    fill(
      note,
      {
        compare_cost:
          'Cost comes from Claude Code telemetry (api_request events). Sessions without telemetry have no cost.',
        compare_shell:
          'Shell commands come from Claude Code Bash calls and Codex shell calls. This query takes a few seconds for long time ranges.',
        compare_tokens:
          'The four token parts have fixed colors on every page. Cache reads grow with the context: compare them with requests and the average context.',
        compare_activity: 'Counts parts in the time range. Tool results count under the tool of their call.',
      }[METRIC_QUERY[st.metric].query],
    )
  }
  let seq = 0
  const run = async () => {
    sync()
    history.replaceState(
      history.state,
      '',
      link('/compare', {
        metric: st.metric,
        dim: st.dim,
        split: st.split === 'none' ? '' : st.split,
        top: st.top === '30' ? '' : st.top,
      }),
    )
    const { query, text } = METRIC_QUERY[st.metric]
    fill(
      resultHead,
      `${text} by ${GROUP_LABELS[st.dim].toLowerCase()}${st.split !== 'none' ? `, split by ${GROUP_LABELS[st.split].toLowerCase()}` : ''} `,
      tip(st.metric === 'token_parts' ? 'cache_read_tokens' : st.metric),
    )
    const mine = ++seq
    const ps = pageSeq()
    fill(result, h('p', { class: 'muted' }, 'Loading…'))
    try {
      const res = await runQuery(query, {
        group: st.dim,
        split: st.split,
        metric: st.metric,
        top: TIME_DIMS.has(st.dim) && st.top !== '0' ? Math.max(400, Number(st.top)) : Number(st.top),
      })
      if (mine !== seq || ps !== pageSeq()) return
      const why = (key) => openExplain({ dim: st.dim, value: key, when: filterDescription() })
      const numCols = res.columns
        .filter((c) => NUMERIC.has(columnKind(c)) && c.name !== 'token_parts')
        .map((c) => c.name)
      const columns = [
        'key',
        ...(st.split !== 'none' ? ['key2'] : []),
        ...(st.metric === 'token_parts' ? [] : [st.metric]),
        ...numCols.filter((c) => c !== st.metric),
      ]
      fill(
        result,
        res.rows.length
          ? compareChart(res, st, ({ label: l }) => why(l === '(none)' ? '' : l))
          : h('p', { class: 'muted' }, 'No data for these filters.'),
        h('div', { class: 'result-meta' }, resultMeta(res), csvButton(res, `${query}-${st.dim}`)),
        res.rows.length
          ? dataTable(res, {
              caption: resultHead.textContent,
              group: st.dim,
              split: st.split,
              columns,
              onRow: (r) => why(r.key),
            })
          : null,
      )
      wireToggletips(result)
    } catch (error) {
      if (mine === seq) fill(result, h('div', { class: 'error' }, error.message))
    }
  }
  for (const [sel, key] of [
    [metricSel, 'metric'],
    [dimSel, 'dim'],
    [splitSel, 'split'],
    [topSel, 'top'],
  ])
    sel.addEventListener('change', () => {
      st[key] = sel.value
      run()
    })
  run()
  section(
    dists,
    () => runQuery('distributions'),
    (res) => [
      histogramCard(
        res.rows,
        [
          ['fresh_tokens', 'Fresh tokens'],
          ['cache_read_tokens', 'Cache reads'],
        ],
        'Tokens per tree',
      ),
      histogramCard(res.rows, [['subagents', 'Subagents']], 'Subagents per tree'),
      histogramCard(res.rows, [['tool_calls', 'Tool calls']], 'Tool calls per tree'),
      histogramCard(res.rows, [['duration_s', 'Duration']], 'Duration of each tree'),
    ],
  )
}

/** Readable text for one bucket [lo, hi) of a distribution. `hi = 0` means no upper limit. */
export function bucketLabel(metric, lo, hi) {
  if (metric === 'duration_s') {
    const t = (s) =>
      s < 3600 ? `${s / 60} min` : s < 86400 ? `${s / 3600} h` : `${s / 86400} ${s === 86400 ? 'day' : 'days'}`
    if (lo === 0) return `under ${t(hi)}`
    if (!hi) return `${t(lo)} or more`
    const [a, b] = [t(lo), t(hi)]
    const unit = (x) => x.replace(/^[\d.]+ /, '')
    return unit(a) === unit(b) || (unit(a) === 'day' && unit(b) === 'days')
      ? `${a.replace(/ .*$/, '')} to ${b}`
      : `${a} to ${b}`
  }
  if (metric.endsWith('_tokens')) {
    if (hi === 1) return 'none'
    if (!hi) return `${cf.format(lo)} or more`
    return `${cf.format(lo)} to ${cf.format(hi)}`
  }
  if (hi === lo + 1) return lo === 0 ? 'none' : nf.format(lo)
  if (!hi) return `${nf.format(lo)} or more`
  return `${nf.format(lo)} to ${nf.format(hi - 1)}`
}

/** A histogram card. With more than one metric, a switch picks the metric (tokens: fresh tokens or cache reads). */
function histogramCard(rows, metrics, title) {
  const list = h('ol', { class: 'histo' })
  const totalEl = h('p', { class: 'muted' })
  const draw = (metric) => {
    const bucket = rows.filter((r) => r.metric === metric)
    const total = bucket.reduce((t, r) => t + r.trees, 0)
    const max = Math.max(1, ...bucket.map((r) => r.trees))
    const range = RANGES[metric]
    totalEl.textContent = `${nf.format(total)} trees`
    fill(
      list,
      bucket.map((b) => {
        const fillEl = h('span', { class: 'bar-fill' })
        fillEl.style.setProperty('--w', `${(b.trees / max) * 100}%`)
        const part = TOKEN_PARTS.find((p) => p.key === metric)
        if (part) fillEl.style.setProperty('--c', `var(${part.color})`)
        const cells = [
          h('span', { class: 'bar-label' }, bucketLabel(metric, b.lo, b.hi)),
          h('span', { class: 'bar-track', 'aria-hidden': 'true' }, fillEl),
          h(
            'span',
            { class: 'bar-value' },
            nf.format(b.trees),
            h('span', { class: 'visually-hidden' }, b.trees === 1 ? ' tree' : ' trees'),
          ),
          h('span', { class: 'bar-share' }, total ? pf.format(b.trees / total) : ''),
        ]
        const href = link('/sessions', {
          [range.min]: b.lo || '',
          [range.max]: b.hi || '',
          sort: metric === 'duration_s' ? 'duration_s' : metric,
        })
        return h(
          'li',
          {},
          b.trees ? h('a', { class: 'bar-row', href }, cells) : h('span', { class: 'bar-row empty' }, cells),
        )
      }),
    )
  }
  let switcher = null
  if (metrics.length > 1) {
    const id = `dist-${metrics[0][0]}`
    const sel = h(
      'select',
      { id },
      metrics.map(([m, t]) => h('option', { value: m }, t)),
    )
    sel.addEventListener('change', () => draw(sel.value))
    switcher = h(
      'div',
      { class: 'field inline' },
      h('label', { for: id }, 'Count by'),
      sel,
      tip('fresh_tokens'),
      tip('cache_read_tokens'),
    )
  }
  draw(metrics[0][0])
  return h(
    'article',
    { class: 'card dist' },
    h(
      'header',
      { class: 'card-head' },
      h('h3', {}, title, ' ', metrics.length === 1 ? tip(metrics[0][0]) : null),
      totalEl,
    ),
    switcher,
    list,
  )
}

/* ---------------------------------------------------------------- Trends */

const MOVER_DIMS = ['project', 'model', 'tool', 'program', 'agent_type', 'origin']

/** Sums one metric over result rows. Averages (avg context) are weighted by requests. */
function metricTotal(rows, metric) {
  if (metric === 'avg_context_tokens') {
    const req = rows.reduce((t, r) => t + (r.requests ?? 0), 0)
    return req ? rows.reduce((t, r) => t + (r.avg_context_tokens ?? 0) * (r.requests ?? 0), 0) / req : 0
  }
  if (metric === 'token_parts')
    return rows.reduce((t, r) => t + TOKEN_PARTS.reduce((s, p) => s + (r[p.key] ?? 0), 0), 0)
  return rows.reduce((t, r) => t + (r[metric] ?? 0), 0)
}

export async function pageTrends() {
  const params = parseHash().params
  const queries = await getQueries()
  const st = {
    metric: METRIC_QUERY[params.get('metric')] ? params.get('metric') : 'token_parts',
    bucket: params.get('bucket') === 'week' ? 'week' : 'day',
    split: params.get('split') || 'none',
    movers: MOVER_DIMS.includes(params.get('movers')) ? params.get('movers') : 'project',
  }
  const metricSel = metricSelect('tr-metric')
  const bucketSel = h(
    'select',
    { id: 'tr-bucket' },
    h('option', { value: 'day' }, 'Day'),
    h('option', { value: 'week' }, 'Week'),
  )
  const splitSel = h(
    'select',
    { id: 'tr-split' },
    h('option', { value: 'none' }, 'No split'),
    ['project', 'model', 'origin', 'automation', 'harness', 'host', 'agent_type'].map((d) =>
      h('option', { value: d }, GROUP_LABELS[d]),
    ),
  )
  const moversSel = h(
    'select',
    { id: 'tr-movers' },
    MOVER_DIMS.map((d) => h('option', { value: d }, GROUP_LABELS[d])),
  )
  const field = (id, text, control) => h('label', { class: 'field', for: id }, h('span', {}, text), control)
  const summary = h('div', { class: 'tiles' })
  const chartBox = h('div')
  const moversBox = h('div')
  const chartHead = h('h2', {})
  fill(
    view,
    pageHead(
      'Trends',
      `${filterDescription()}, ${originText(currentFilters())}. This period against the period of the same length before it.`,
    ),
    h(
      'form',
      { class: 'controls', onsubmit: (e) => e.preventDefault() },
      field('tr-metric', 'Metric', metricSel),
      field('tr-bucket', 'Per', bucketSel),
      field('tr-split', 'Stack by', splitSel),
    ),
    summary,
    h(
      'article',
      { class: 'card' },
      h(
        'header',
        { class: 'card-head' },
        chartHead,
        h('span', { class: 'muted card-note' }, 'Select a point to see why.'),
      ),
      chartBox,
    ),
    h(
      'article',
      { class: 'card' },
      h('header', { class: 'card-head' }, h('h2', {}, 'Biggest movers'), field('tr-movers', 'By', moversSel)),
      moversBox,
    ),
  )
  let seq = 0
  const run = async () => {
    const { query, text } = METRIC_QUERY[st.metric]
    const allowed = new Set(queries.get(query)?.group?.options ?? [])
    if (st.split !== 'none' && !allowed.has(st.split)) st.split = 'none'
    if (!allowed.has(st.movers)) st.movers = MOVER_DIMS.find((d) => allowed.has(d)) ?? 'origin'
    metricSel.value = st.metric
    bucketSel.value = st.bucket
    splitSel.value = st.split
    moversSel.value = st.movers
    for (const o of splitSel.options) o.disabled = o.value !== 'none' && !allowed.has(o.value)
    for (const o of moversSel.options) o.disabled = !allowed.has(o.value)
    history.replaceState(
      history.state,
      '',
      link('/trends', {
        metric: st.metric,
        bucket: st.bucket === 'day' ? '' : 'week',
        split: st.split === 'none' ? '' : st.split,
        movers: st.movers === 'project' ? '' : st.movers,
      }),
    )
    fill(chartHead, `${text} per ${st.bucket} `, tip(st.metric === 'token_parts' ? 'cache_read_tokens' : st.metric))
    const fp = filterParams()
    const len = fp.to - fp.from
    const prev = { from: Math.max(0, fp.from - len), to: fp.from }
    const comparable = fp.from > 0 && len > 0 && len < 400 * 86400
    const mine = ++seq
    const ps = pageSeq()
    for (const el of [summary, chartBox, moversBox]) fill(el, h('p', { class: 'muted' }, 'Loading…'))
    const base = { metric: st.metric === 'token_parts' && query !== 'compare_tokens' ? undefined : st.metric, top: 0 }
    try {
      const [series, curTotal, prevTotal, curMov, prevMov] = await Promise.all([
        runQuery(query, { ...base, group: st.bucket, split: st.split }),
        runQuery(query, { ...base, group: 'origin' }),
        comparable ? runQuery(query, { ...base, group: 'origin', ...prev }) : null,
        runQuery(query, { ...base, group: st.movers }),
        comparable ? runQuery(query, { ...base, group: st.movers, ...prev }) : null,
      ])
      if (mine !== seq || ps !== pageSeq()) return
      const metrics = st.metric === 'token_parts' ? TOKEN_PARTS.map((p) => p.key) : [st.metric]
      const kind = (m) => columnKind(series.columns.find((c) => c.name === m) ?? { name: m, type: 'UInt64' })
      const delta = (cur, before) => {
        const d = cur - before
        return `${d >= 0 ? '+' : '−'}${fmtValue(Math.abs(d), kind(metrics[0]) === 'number' ? 'number' : kind(metrics[0]))}${before ? ` (${d >= 0 ? '+' : '−'}${pf.format(Math.abs(d) / before)})` : ''}`
      }
      fill(
        summary,
        metrics.map((m) => {
          const cur = metricTotal(curTotal.rows, m)
          const before = prevTotal ? metricTotal(prevTotal.rows, m) : null
          return h(
            'article',
            { class: 'tile' },
            h('p', { class: 'label' }, label(m), ' ', tip(m)),
            h('p', { class: 'value' }, fmtValue(cur, kind(m))),
            h(
              'p',
              { class: `sub ${before !== null && cur < before ? 'down' : 'up'}` },
              before === null
                ? 'No earlier period to compare.'
                : `${delta(cur, before)} against ${fmtValue(before, kind(m))} before`,
            ),
          )
        }),
      )
      const time = { ...st, dim: st.bucket }
      fill(
        chartBox,
        series.rows.length
          ? compareChart(
              series,
              time,
              ({ label: day }) =>
                openExplain({
                  dim: st.bucket,
                  value: day,
                  when: `${st.bucket === 'day' ? 'On' : 'In the week of'} ${day}`,
                }),
              st.metric === 'token_parts' || st.split !== 'none' ? 'area' : 'line',
            )
          : h('p', { class: 'muted' }, 'No data for these filters.'),
      )
      if (!comparable) {
        fill(moversBox, h('p', { class: 'muted' }, 'Choose a time range other than "All time" to compare two periods.'))
        return
      }
      if (st.metric === 'token_parts') {
        fill(
          moversBox,
          h(
            'p',
            { class: 'muted' },
            `Tokens, four parts: the 20 values of ${GROUP_LABELS[st.movers].toLowerCase()} that caused the largest share of the change in any one part, this period against the one before. Select a row to see why.`,
          ),
          partMoverTable(partMovers(curMov.rows, prevMov.rows, curTotal.rows, prevTotal.rows), st.movers, (r) =>
            openExplain({ dim: st.movers, value: r.key, when: filterDescription() }),
          ),
        )
        wireToggletips(view)
        return
      }
      const keyMetric = st.metric
      const byKey = new Map()
      for (const r of curMov.rows) byKey.set(r.key, { key: r.key, cur: metricTotal([r], keyMetric), prev: 0 })
      for (const r of prevMov.rows) {
        const e = byKey.get(r.key) ?? { key: r.key, cur: 0, prev: 0 }
        e.prev = metricTotal([r], keyMetric)
        byKey.set(r.key, e)
      }
      const movers = [...byKey.values()]
        .map((e) => ({ ...e, change: e.cur - e.prev }))
        .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
        .slice(0, 20)
      const k = st.metric === 'token_parts' ? 'tokens' : kind(st.metric)
      const fmt = (v) => fmtValue(v, k)
      const res = {
        columns: [
          { name: 'key', type: 'String' },
          { name: 'previous', type: 'Float64' },
          { name: 'current', type: 'Float64' },
          { name: 'change', type: 'Float64' },
          { name: 'change_pct', type: 'Float64' },
        ],
        rows: movers.map((m) => ({
          key: m.key,
          previous: m.prev,
          current: m.cur,
          change: m.change,
          change_pct: m.prev ? m.change / m.prev : null,
        })),
      }
      fill(
        moversBox,
        h(
          'p',
          { class: 'muted' },
          `${text}: the 20 values of ${GROUP_LABELS[st.movers].toLowerCase()} with the largest change, this period against the one before. Select a row to see why.`,
        ),
        moverTable(res, fmt, st.movers, (r) =>
          openExplain({ dim: st.movers, value: r.key, when: filterDescription() }),
        ),
      )
      wireToggletips(view)
    } catch (error) {
      if (mine === seq) fill(chartBox, h('div', { class: 'error' }, error.message))
    }
  }
  for (const [sel, key] of [
    [metricSel, 'metric'],
    [bucketSel, 'bucket'],
    [splitSel, 'split'],
    [moversSel, 'movers'],
  ])
    sel.addEventListener('change', () => {
      st[key] = sel.value
      run()
    })
  run()
}

/**
 * Biggest movers for "Tokens, four parts": the change of each part per value, never the sum of the four.
 * - Rank: the largest share that the value has of the total change of any one part. A value that caused most of an input spike ranks high even when its cache reads are small.
 */
function partMovers(cur, prev, curTotal, prevTotal) {
  const totalChange = Object.fromEntries(
    TOKEN_PARTS.map((p) => [p.key, metricTotal(curTotal, p.key) - metricTotal(prevTotal, p.key)]),
  )
  const byKey = new Map()
  const add = (rows, side) => {
    for (const r of rows) {
      const e = byKey.get(r.key) ?? { key: r.key, cur: {}, prev: {} }
      for (const p of TOKEN_PARTS) e[side][p.key] = r[p.key] ?? 0
      byKey.set(r.key, e)
    }
  }
  add(cur, 'cur')
  add(prev, 'prev')
  return [...byKey.values()]
    .map((e) => {
      const change = Object.fromEntries(TOKEN_PARTS.map((p) => [p.key, (e.cur[p.key] ?? 0) - (e.prev[p.key] ?? 0)]))
      const share = Math.max(
        ...TOKEN_PARTS.map((p) => (totalChange[p.key] ? Math.abs(change[p.key]) / Math.abs(totalChange[p.key]) : 0)),
      )
      return { ...e, change, share }
    })
    .sort((a, b) => b.share - a.share)
    .slice(0, 20)
}

function partMoverTable(rows, dim, onRow) {
  const tbody = h(
    'tbody',
    {},
    rows.map((r) => {
      const tr = h(
        'tr',
        { class: 'click' },
        h(
          'th',
          { scope: 'row', dataset: { label: GROUP_LABELS[dim] } },
          h('button', { type: 'button', class: 'link' }, r.key === '' ? '(none)' : r.key),
        ),
        TOKEN_PARTS.map((p) => {
          const d = r.change[p.key]
          const before = r.prev[p.key] ?? 0
          return h(
            'td',
            { class: 'num', dataset: { label: p.text } },
            h(
              'span',
              { class: d < 0 ? 'down' : d > 0 ? 'up' : null },
              `${d >= 0 ? '+' : '−'}${cf.format(Math.abs(d))}`,
            ),
            h(
              'span',
              { class: 'muted mover-sub' },
              `now ${cf.format(r.cur[p.key] ?? 0)}${before ? `, ${d >= 0 ? '+' : '−'}${pf.format(Math.abs(d) / before)}` : d ? ', new' : ''}`,
            ),
          )
        }),
      )
      tr.addEventListener('click', () => onRow(r))
      return tr
    }),
  )
  const head = h(
    'tr',
    {},
    h('th', { scope: 'col' }, GROUP_LABELS[dim]),
    TOKEN_PARTS.map((p) => h('th', { scope: 'col', class: 'num' }, `${p.text} change `, ...(tip(p.key) ?? []))),
  )
  return tableRegion(h('table', {}, h('thead', {}, head), tbody), 'Biggest movers')
}

function moverTable(res, fmt, dim, onRow) {
  const tbody = h(
    'tbody',
    {},
    res.rows.map((r) => {
      const tr = h(
        'tr',
        { class: 'click' },
        h(
          'th',
          { scope: 'row', dataset: { label: GROUP_LABELS[dim] } },
          h('button', { type: 'button', class: 'link' }, r.key === '' ? '(none)' : r.key),
        ),
        h('td', { class: 'num', dataset: { label: 'Before' } }, fmt(r.previous)),
        h('td', { class: 'num', dataset: { label: 'Now' } }, fmt(r.current)),
        h(
          'td',
          { class: `num ${r.change < 0 ? 'down' : 'up'}`, dataset: { label: 'Change' } },
          `${r.change >= 0 ? '+' : '−'}${fmt(Math.abs(r.change))}`,
        ),
        h(
          'td',
          { class: 'num', dataset: { label: 'Percent' } },
          r.change_pct === null ? 'new' : `${r.change_pct >= 0 ? '+' : '−'}${pf.format(Math.abs(r.change_pct))}`,
        ),
      )
      tr.addEventListener('click', () => onRow(r))
      return tr
    }),
  )
  const table = h(
    'table',
    {},
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        [GROUP_LABELS[dim], 'Before', 'Now', 'Change', 'Percent'].map((t, i) =>
          h('th', { scope: 'col', class: i ? 'num' : null }, t),
        ),
      ),
    ),
    tbody,
  )
  return tableRegion(table, 'Biggest movers')
}

/* ---------------------------------------------------------------- Search */

const KINDS = [
  ['', 'All parts'],
  ['prompt', 'Prompts'],
  ['reply', 'Replies'],
  ['thinking', 'Thinking'],
  ['tool_input', 'Tool input'],
  ['tool_output', 'Tool output'],
]
const partKind = (r) =>
  r.part_type === 'tool_call'
    ? `Tool input${r.tool_name ? `: ${r.tool_name}` : ''}`
    : r.part_type === 'tool_result'
      ? 'Tool output'
      : r.part_type === 'thinking'
        ? 'Thinking'
        : r.role === 'user'
          ? 'Prompt'
          : r.role === 'assistant'
            ? 'Reply'
            : r.role === 'developer'
              ? 'Developer message'
              : 'Other text'
const snippetHighlights = new Highlights('snippet')

export function pageSearch() {
  const params = parseHash().params
  const st = {
    q: params.get('q') ?? '',
    kind: KINDS.some(([k]) => k === params.get('kind')) ? params.get('kind') : '',
    page: Math.max(0, Number(params.get('page')) || 0),
  }
  const input = h('input', {
    type: 'search',
    id: 'search-q',
    name: 'q',
    value: st.q,
    required: true,
    autocomplete: 'off',
    placeholder: 'For example: migration failed',
  })
  const kindSel = h(
    'select',
    { id: 'search-kind', name: 'kind' },
    KINDS.map(([v, t]) => h('option', { value: v, selected: v === st.kind }, t)),
  )
  const form = h(
    'form',
    { class: 'controls' },
    h('label', { class: 'field grow', for: 'search-q' }, h('span', {}, 'Text to find'), input),
    h('label', { class: 'field', for: 'search-kind' }, h('span', {}, 'Part type'), kindSel),
    h('button', { type: 'submit', class: 'primary' }, 'Search'),
  )
  const meta = h('p', { class: 'result-meta' })
  const list = h('ol', { class: 'results' })
  const pager = h('nav', { class: 'pager', 'aria-label': 'Result pages' })
  fill(
    view,
    pageHead(
      'Search',
      `${filterDescription()}. Searches prompts, replies, thinking, tool input and tool output; any case.`,
    ),
    h('search', {}, form),
    meta,
    list,
    pager,
  )

  let seq = 0
  const run = async () => {
    history.replaceState(history.state, '', link('/search', { q: st.q, kind: st.kind, page: st.page || '' }))
    snippetHighlights.clear()
    fill(pager)
    if (!st.q) {
      fill(meta, 'Type a word or phrase, then press Search.')
      fill(list)
      return
    }
    const mine = ++seq
    const ps = pageSeq()
    fill(meta, 'Searching…')
    try {
      const res = await runQuery('search', { q: st.q, kind: st.kind }, { page: st.page })
      if (mine !== seq || ps !== pageSeq()) return
      const total = res.rows[0]?.total_matches ?? 0
      const size = res.pageSize ?? 50
      const from = st.page * size + 1
      fill(
        meta,
        total
          ? `Results ${nf.format(from)} to ${nf.format(from + res.rows.length - 1)} of ${nf.format(total)} matching parts, newest first.`
          : 'No part matches.',
        h('span', { class: 'muted' }, ` ${(res.elapsedMs / 1000).toFixed(2)} s`),
      )
      announce(total ? `${nf.format(total)} matching parts` : 'No part matches')
      const titleEls = new Map()
      fill(
        list,
        res.rows.map((r) => {
          const href = sessionLink(r.session_id, { part: r.part_uid })
          const titleLink = h('a', { class: 'card-link', href }, `Session ${shortId(r.root_session_id)}`)
          titleLink.addEventListener('click', (e) => {
            if (plainClick(e)) {
              e.preventDefault()
              openSession(href, titleEls.get(r.root_session_id)?.title, titleLink)
            }
          })
          ;(
            titleEls.get(r.root_session_id) ??
            titleEls.set(r.root_session_id, { links: [], title: '' }).get(r.root_session_id)
          ).links.push(titleLink)
          const sub = r.session_id !== r.root_session_id
          return h(
            'li',
            {},
            h(
              'article',
              { class: 'card result' },
              h('h2', { class: 'result-title' }, titleLink),
              h(
                'p',
                { class: 'result-line' },
                [partKind(r), sub ? 'in a subagent' : null, r.model, r.project || null, r.host, fmtTime(r.ts)]
                  .filter(Boolean)
                  .join(' · '),
              ),
              h('p', { class: 'snippet' }, r.snippet),
              sub
                ? h('footer', {}, h('a', { href: sessionLink(r.root_session_id) }, 'Open the top-level session'))
                : null,
            ),
          )
        }),
      )
      snippetHighlights.set(list, st.q)
      const pages = Math.max(1, Math.ceil(total / size))
      fill(
        pager,
        h(
          'button',
          {
            type: 'button',
            disabled: st.page <= 0,
            onclick: () => {
              st.page -= 1
              run()
              scrollTo({ top: 0 })
            },
          },
          'Previous',
        ),
        h('span', {}, `Page ${nf.format(st.page + 1)} of ${nf.format(pages)}`),
        h(
          'button',
          {
            type: 'button',
            disabled: st.page >= pages - 1,
            onclick: () => {
              st.page += 1
              run()
              scrollTo({ top: 0 })
            },
          },
          'Next',
        ),
      )
      if (titleEls.size) {
        const titles = await runQuery('session_titles', { ids: [...titleEls.keys()].join(',') })
        if (mine !== seq) return
        for (const t of titles.rows) {
          const entry = titleEls.get(t.session_id)
          if (!entry || !t.title) continue
          entry.title = t.title
          for (const a of entry.links) a.textContent = oneLine(t.title, 140)
        }
      }
    } catch (error) {
      if (mine === seq) fill(meta, h('span', { class: 'error' }, error.message))
    }
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    st.q = input.value.trim()
    st.kind = kindSel.value
    st.page = 0
    run()
  })
  run()
  return { onShow: () => snippetHighlights.set(list, st.q) }
}

/* ---------------------------------------------------------------- Queries and SQL */

export async function pageQuery(name) {
  const queries = await getQueries()
  const visible = [...queries.values()].filter((q) => !q.hidden)
  const q = queries.get(name) ?? visible[0]
  if (!q) {
    fill(view, h('p', { class: 'muted' }, 'The queries folder has no saved queries.'))
    return
  }
  const params = parseHash().params
  const extra = {}
  for (const id of IDENTIFIERS)
    if (q[id]) extra[id] = q[id].options.includes(params.get(id)) ? params.get(id) : q[id].default
  const own = q.params.filter((p) => !p.filter)
  for (const p of own) extra[p.name] = params.get(`p.${p.name}`) ?? p.default ?? ''
  const result = h('div')
  const ID_TEXT = { group: 'Group by', split: 'Split by', sort: 'Sort by', metric: 'Rank by' }
  const list = h(
    'nav',
    { class: 'query-list', 'aria-label': 'Saved queries' },
    visible.map((v) =>
      h(
        'a',
        {
          href: link(`/query/${v.name}`),
          class: v.name === q.name ? 'active' : null,
          'aria-current': v.name === q.name ? 'page' : null,
        },
        v.title,
        h('small', {}, v.name),
      ),
    ),
    h('a', { href: link('/sql') }, 'Write SQL', h('small', {}, 'ad-hoc, read-only')),
  )
  const controls = h(
    'form',
    { class: 'controls', onsubmit: (e) => e.preventDefault() },
    IDENTIFIERS.filter((id) => q[id]).map((id) =>
      h(
        'label',
        { class: 'field' },
        h('span', {}, ID_TEXT[id]),
        h(
          'select',
          { onchange: (e) => setParams({ [id]: e.target.value === q[id].default ? '' : e.target.value }) },
          q[id].options.map((o) =>
            h(
              'option',
              { value: o, selected: o === extra[id] },
              id === 'group' || id === 'split' ? (GROUP_LABELS[o] ?? o) : label(o),
            ),
          ),
        ),
      ),
    ),
    own.map((p) =>
      h(
        'label',
        { class: 'field' },
        h('span', {}, p.label ?? p.name),
        h('input', {
          type: /Int|Float/.test(p.type) ? 'number' : p.type === 'Date' ? 'date' : 'text',
          value: extra[p.name],
          placeholder: p.type,
          onchange: (e) => setParams({ [`p.${p.name}`]: e.target.value }),
        }),
      ),
    ),
    h('button', { type: 'button', class: 'primary', onclick: () => run() }, 'Run again'),
  )
  fill(
    view,
    h(
      'div',
      { class: 'query-layout' },
      h('aside', { 'aria-label': 'Saved queries' }, card('Saved queries', list)),
      h(
        'div',
        {},
        pageHead(q.title, filterDescription()),
        q.description ? h('p', {}, q.description) : null,
        q.error ? h('div', { class: 'error' }, `This saved query is not valid: ${q.error}`) : null,
        controls,
        card(null, result),
        h(
          'details',
          { class: 'sql-text card' },
          h('summary', {}, `SQL of ${q.name}.sql`),
          h('pre', {}, h('code', {}, q.sql)),
        ),
      ),
    ),
  )
  if (q.error) return
  const run = () =>
    section(
      result,
      () => runQuery(q.name, extra),
      (res) => [
        q.chart
          ? chartCard(res, q.chart, {
              group: extra.group,
              seriesGroup: extra.split,
              metric: params.get('m'),
              onMetric: (m) => setParams({ m }, { replace: true }),
            })
          : null,
        h('div', { class: 'result-meta' }, resultMeta(res), csvButton(res, q.name)),
        res.rows.length
          ? dataTable(res, {
              caption: q.title,
              group: extra.group,
              split: extra.split,
              onRow: res.columns.some((c) => c.name === 'session_id')
                ? (r) => openSession(sessionLink(r.session_id), r.title, null)
                : null,
            })
          : h('p', { class: 'muted' }, 'No rows for these filters.'),
      ],
    )
  run()
}

const SQL_KEY = 'idb-explorer-sql'
const SQL_EXAMPLE = `-- Read-only. Runs as the ClickHouse user "reader". Times in SQL are UTC. At most 10,000 rows come back.
-- Tables: idb.parts (use FINAL, count uniqExact(part_uid)), idb.usage_unique, idb.sessions, idb.shell_commands, otel.otel_logs
SELECT project, uniqExact(part_uid) AS tool_calls
FROM idb.parts FINAL
WHERE part_type = 'tool_call' AND ts >= now() - INTERVAL 7 DAY
GROUP BY project
ORDER BY tool_calls DESC`

export function pageSql() {
  let saved = null
  try {
    saved = localStorage.getItem(SQL_KEY)
  } catch {
    /* storage blocked */
  }
  const area = h('textarea', { class: 'sql', id: 'sql-text', spellcheck: 'false' })
  area.value = saved || SQL_EXAMPLE
  const result = h('div')
  const run = () => {
    try {
      localStorage.setItem(SQL_KEY, area.value)
    } catch {
      /* storage blocked */
    }
    section(
      result,
      () => api('/api/sql', { sql: area.value }),
      (res) => {
        const cols = res.columns.map((c) => ({ c, k: columnKind(c) }))
        const [xCol, seriesCol] = cols.filter(({ k }) => !NUMERIC.has(k) && k !== 'array')
        const yCols = cols.filter(({ k }) => NUMERIC.has(k)).map(({ c }) => c.name)
        const series =
          seriesCol && new Set(res.rows.map((r) => r[seriesCol.c.name])).size <= 40 ? seriesCol.c.name : null
        const timeX = xCol && (xCol.k === 'date' || xCol.k === 'time')
        const auto =
          xCol && yCols.length && res.rows.length > 1 && res.rows.length <= 2000
            ? chartCard(res, { kind: timeX && !series ? 'line' : 'bar', x: [xCol.c.name], y: yCols, series })
            : null
        return [
          auto,
          h('div', { class: 'result-meta' }, resultMeta(res), csvButton(res, 'query')),
          res.rows.length
            ? dataTable(res, { caption: 'SQL result' })
            : h('p', { class: 'muted' }, 'The query returned no rows.'),
        ]
      },
    )
  }
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      run()
    }
  })
  fill(
    view,
    pageHead('SQL', 'Read-only queries as the reader user. The filter bar does not apply here.'),
    card(
      null,
      h('label', { for: 'sql-text', class: 'field' }, h('span', {}, 'SQL query'), area),
      h(
        'div',
        { class: 'controls' },
        h('button', { type: 'button', class: 'primary', onclick: run }, 'Run'),
        h('span', { class: 'muted' }, 'Ctrl+Enter runs the query.'),
      ),
    ),
    card(null, result),
  )
}
