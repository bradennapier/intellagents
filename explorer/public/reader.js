/**
 * The session page `#/session/<id>`: the session tree and the transcript reader.
 * - `<id>` is any node of a tree. The page shows the tree of its root and opens that node, or the `node` parameter.
 * - `?part=<part_uid>` opens the page that holds the part and scrolls to it (deep link). Only `part` changing
 *   does not draw the page again: see {@link readerHandlesHash}.
 * - The transcript is a window of loaded pages (200 parts each, `session_transcript.n` numbers the parts).
 *   "Load earlier" and "Load more" grow the window; the pager and jumps replace it.
 * <agent>Queries: session_tree, session_transcript, session_requests (tokens for the loaded n range),
 * session_timeline (bars), session_search (all matches of the node), part_locate (deep links), part_text (cut text).</agent>
 */
import {
  announce,
  card,
  cf,
  fill,
  fmtDuration,
  fmtMs,
  fmtTime,
  h,
  link,
  navState,
  nf,
  none,
  oneLine,
  pageSeq,
  parseHash,
  prUrl,
  reducedMotion,
  runQuery,
  sessionLink,
  shortId,
  tf,
  tile,
  usd,
  view,
  TOKEN_PARTS,
} from './core.js'
import { tip, withTip } from './glossary.js'
import { originChip, tokenBar } from './tokens.js'
import { markdownReady, renderMarkdown } from './markdown.js'
import { Highlights, copyable, foldedCode, hint, nextId, unfold } from './widgets.js'

const PAGE = 200
let pendingTitle = null
/** The reader on screen, or null. */
let R = null

/** The title to show at once on the next session page (set by a list row click, for the view transition). */
export function setPendingTitle(title) {
  pendingTitle = title || null
}

/** Stops observers and highlights of the reader when the page changes. */
export function leaveSession() {
  if (!R) return
  R.find.hl.clear()
  R.observers.forEach((o) => o.disconnect())
  document.documentElement.style.removeProperty('--bar-h')
  R = null
}

/**
 * Handles a hash change inside the open session page without drawing it again: a new `part` scrolls to that part.
 * Returns false when the page must be drawn again (another session, another node, other filters).
 */
export function readerHandlesHash(oldHash, newHash) {
  if (!R) return false
  const a = parseHash(oldHash)
  const b = parseHash(newHash)
  if (a.parts[0] !== 'session' || b.parts[0] !== 'session' || a.parts[1] !== b.parts[1]) return false
  const keys = new Set([...a.params.keys(), ...b.params.keys()])
  for (const k of keys)
    if (!['part', 'page', 'q', 'view'].includes(k) && a.params.get(k) !== b.params.get(k)) return false
  const part = b.params.get('part')
  if (part && part !== a.params.get('part')) goToPart(part, { keepInUrl: true })
  return true
}

export function pageSession(id) {
  const params = parseHash().params
  const title = pendingTitle
  pendingTitle = null
  const h1 = h('h1', { id: 'page-title', tabindex: '-1', class: 'session-title' }, title || 'Session')
  if (title) h1.style.viewTransitionName = 'session-title'
  const head = h('div', { class: 'session-head' }, h('p', { class: 'muted' }, 'Loading…'))
  const anatomyEl = h('section', { class: 'timeline', 'aria-labelledby': 'anatomy-h' })
  const treeEl = h('div')
  const readerEl = h('section', { class: 'reader', 'aria-labelledby': 'transcript-h' })
  const treeCard = card('Session tree', treeEl)
  treeCard.querySelector('h2').id = 'tree-h'
  fill(
    view,
    h(
      'nav',
      { class: 'crumbs', 'aria-label': 'Back' },
      h('a', { href: navState.listHash || link('/sessions') }, `← ${navState.listLabel || 'Sessions'}`),
    ),
    h('header', { class: 'page-head' }, h1),
    anatomyEl,
    head,
    h('div', { class: 'session-layout' }, h('aside', { 'aria-labelledby': 'tree-h' }, treeCard), readerEl),
  )
  const mine = pageSeq()
  runQuery('session_tree', { session: id })
    .then(async (res) => {
      if (mine !== pageSeq()) return
      if (!res.rows.length) {
        fill(head, h('div', { class: 'error' }, `No session with ID ${id} is in the database.`))
        fill(treeEl, h('p', { class: 'muted' }, 'Nothing to show.'))
        return
      }
      const nodes = res.rows
      const root = nodes.find((n) => !n.tree_parent) ?? nodes[0]
      const defaultNode = nodes.some((n) => n.session_id === id) ? id : root.session_id
      const nodeId =
        params.get('node') && nodes.some((n) => n.session_id === params.get('node')) ? params.get('node') : defaultNode
      h1.textContent = root.title || `Session ${shortId(root.session_id)}`
      document.title = `${oneLine(root.title || 'Session', 60)} · intelligents`
      fill(head, renderSessionHead(root, nodes))
      renderTree(treeEl, nodes, root, nodeId, id, defaultNode)
      await markdownReady
      if (mine !== pageSeq()) return
      mountReader(readerEl, { routeId: id, nodes, root, nodeId, defaultNode, title: h1.textContent, params, anatomyEl })
    })
    .catch((error) => {
      if (mine !== pageSeq()) return
      fill(head, h('div', { class: 'error' }, error.message))
    })
}

function renderSessionHead(root, nodes) {
  const sum = (k) => nodes.reduce((t, n) => t + (n[k] ?? 0), 0)
  const first = nodes.reduce((t, n) => (n.first_ts < t ? n.first_ts : t), root.first_ts)
  const last = nodes.reduce((t, n) => (n.last_ts > t ? n.last_ts : t), root.last_ts)
  const tickets = [...new Set(nodes.flatMap((n) => n.tickets))]
  const mentions = [...new Set(nodes.flatMap((n) => n.ticket_mentions))].filter((t) => !tickets.includes(t))
  const prs = [...new Set(nodes.flatMap((n) => n.pr_refs))]
  const item = (dt, dd, key) =>
    h(
      'div',
      {},
      h('dt', {}, ...withTip(dt, key)),
      h('dd', {}, dd === '' || dd === null || (Array.isArray(dd) && !dd.length) ? none() : dd),
    )
  const chip1 = (t, url) =>
    url && url(t)
      ? h('a', { class: 'chip', href: url(t), target: '_blank', rel: 'noreferrer noopener' }, t)
      : h('span', { class: 'chip' }, t)
  const chips = (list, url) =>
    list.length <= 8
      ? list.map((t) => chip1(t, url))
      : [
          list.slice(0, 8).map((t) => chip1(t, url)),
          h(
            'details',
            { class: 'more-chips' },
            h('summary', {}, `${nf.format(list.length - 8)} more`),
            list.slice(8).map((t) => chip1(t, url)),
          ),
        ]
  return [
    h(
      'dl',
      { class: 'meta-grid card' },
      item('Origin', originChip(root.origin, root.automation), 'origin'),
      item('Project', root.project, 'project'),
      item('Worktree', root.worktree, 'worktree'),
      item('Branch', root.git_branch),
      item('Folder', root.cwd ? h('span', { class: 'mono' }, root.cwd) : ''),
      item('Host', root.host, 'host'),
      item('Harness and client', [root.harness, root.client].filter(Boolean).join(', '), 'client'),
      item('Model', root.model),
      item('Tickets', chips(tickets), 'ticket'),
      item('Tickets named in prompts', chips(mentions)),
      item('Pull requests', chips(prs, prUrl), 'pr'),
      item('Started', h('time', { datetime: first }, fmtTime(first))),
      item('Last activity', [
        h('time', { datetime: last }, fmtTime(last)),
        ` (${fmtDuration(Date.parse(last) - Date.parse(first))} after the start)`,
      ]),
      item('Session ID', h('span', { class: 'mono' }, root.session_id)),
    ),
    h(
      'div',
      { class: 'tiles' },
      tile('Subagents', nodes.length - 1, null, 'subagents'),
      tile('Prompts', sum('prompts')),
      tile('Tool calls', sum('tool_calls'), `${nf.format(sum('tool_errors'))} errors`, 'tool_calls'),
      tile(
        'Requests',
        sum('requests'),
        `average context ${cf.format(sum('requests') ? (sum('input_tokens') + sum('cache_read_tokens') + sum('cache_write_tokens')) / sum('requests') : 0)} tokens`,
        'requests',
      ),
      h(
        'article',
        { class: 'tile wide' },
        h('p', { class: 'label' }, 'Tokens of the tree, four parts'),
        tokenBar({
          input_tokens: sum('input_tokens'),
          cache_write_tokens: sum('cache_write_tokens'),
          cache_read_tokens: sum('cache_read_tokens'),
          output_tokens: sum('output_tokens'),
        }),
        h('p', { class: 'sub' }, `Fresh tokens ${cf.format(sum('fresh_tokens'))} `, tip('fresh_tokens')),
      ),
    ),
  ]
}

const nodeTitle = (n) => (n.tree_parent ? n.agent_type || 'Subagent' : 'Main session')

function renderTree(el, nodes, root, activeId, routeId, defaultNode) {
  const children = new Map()
  const ids = new Set(nodes.map((n) => n.session_id))
  for (const n of nodes) {
    if (n === root) continue
    const parent = ids.has(n.tree_parent) ? n.tree_parent : root.session_id
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(n)
  }
  const item = (n) =>
    h(
      'li',
      {},
      h(
        'a',
        {
          class: `node${n.session_id === activeId ? ' active' : ''}`,
          'aria-current': n.session_id === activeId ? 'page' : null,
          href: sessionLink(routeId, { node: n.session_id === defaultNode ? '' : n.session_id }),
        },
        h('span', { class: 'node-title' }, nodeTitle(n)),
        n.agent_description ? h('span', { class: 'node-desc' }, n.agent_description) : null,
        h(
          'span',
          { class: 'node-stats' },
          `${nf.format(n.parts)} parts, ${nf.format(n.tool_calls)} tool calls${n.tool_errors ? `, ${nf.format(n.tool_errors)} errors` : ''}, ${nf.format(n.requests)} requests, ${cf.format(n.fresh_tokens)} fresh tokens`,
        ),
        h(
          'span',
          { class: 'node-stats' },
          `${fmtTime(n.first_ts)}, ${fmtDuration(Date.parse(n.last_ts) - Date.parse(n.first_ts))}${n.model ? `, ${n.model}` : ''}`,
        ),
      ),
      children.has(n.session_id) ? h('ul', {}, children.get(n.session_id).map(item)) : null,
    )
  fill(el, h('ul', { class: 'tree' }, item(root)))
}

/* ---------------------------------------------------------------- reader */

function mountReader(el, { routeId, nodes, root, nodeId, defaultNode, title, params, anatomyEl }) {
  leaveSession()
  const node = nodes.find((n) => n.session_id === nodeId)
  const findInput = h('input', {
    type: 'search',
    id: 'find-input',
    placeholder: 'Word or phrase',
    autocomplete: 'off',
    spellcheck: 'false',
  })
  const findCount = h('span', { class: 'find-count' })
  const prevBtn = h('button', { type: 'button', disabled: true }, 'Previous')
  const nextBtn = h('button', { type: 'button', disabled: true }, 'Next')
  const bar = h(
    'div',
    { class: 'reader-bar-wrap' },
    h(
      'div',
      { class: 'reader-bar' },
      h('span', { class: 'bar-title', 'aria-hidden': 'true' }, title),
      h(
        'search',
        { class: 'find' },
        h('label', { for: 'find-input', class: 'find-label' }, 'Find in this transcript'),
        findInput,
        prevBtn,
        nextBtn,
        findCount,
      ),
    ),
  )
  const transcript = h('div', { class: 'transcript' })
  const earlier = h('button', { type: 'button', class: 'load', hidden: true }, 'Load 200 earlier parts')
  const more = h('button', { type: 'button', class: 'load', hidden: true }, 'Load 200 more parts')
  const pagerTop = h('nav', { class: 'pager', 'aria-label': 'Transcript pages' })
  const pagerBottom = h('nav', { class: 'pager', 'aria-label': 'Transcript pages, bottom' })
  const timeline = anatomyEl
  fill(
    el,
    bar,
    h(
      'header',
      { class: 'reader-head' },
      h('h2', { id: 'transcript-h' }, `Transcript: ${nodeTitle(node)}`),
      node.agent_description ? h('p', { class: 'muted' }, node.agent_description) : null,
    ),
    pagerTop,
    earlier,
    transcript,
    more,
    pagerBottom,
  )

  R = {
    seq: pageSeq(),
    routeId,
    nodeId,
    defaultNode,
    node,
    nodes,
    total: node.parts,
    pages: Math.max(1, Math.ceil(node.parts / PAGE)),
    first: -1,
    last: -1,
    items: new Map(),
    stubs: new Map(),
    reqs: [],
    reqIds: new Set(),
    children: new Map(nodes.filter((n) => n.spawn_tool_call_id).map((n) => [n.spawn_tool_call_id, n])),
    el: { transcript, earlier, more, pagerTop, pagerBottom, findInput, findCount, prevBtn, nextBtn, bar, timeline },
    find: { q: '', hl: new Highlights('find'), idx: -1, server: null, totals: null, seq: 0 },
    observers: [],
    busy: false,
    timelineRedraw: null,
  }
  const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`))
  ro.observe(bar)
  R.observers.push(ro)

  earlier.addEventListener('click', () => loadWindow(R.first - 1, 'prepend'))
  more.addEventListener('click', () => loadWindow(R.last + 1, 'append'))
  let findTimer = 0
  findInput.addEventListener('input', () => {
    clearTimeout(findTimer)
    findTimer = setTimeout(() => runFind(findInput.value.trim()), 300)
  })
  findInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (e.isComposing || e.keyCode === 229) return
    clearTimeout(findTimer)
    if (findInput.value.trim() !== R.find.q) runFind(findInput.value.trim()).then(() => step(1))
    else step(e.shiftKey ? -1 : 1)
  })
  prevBtn.addEventListener('click', () => step(-1))
  nextBtn.addEventListener('click', () => step(1))

  mountTimeline(timeline)
  const part = params.get('part')
  R.wantAnatomy = params.get('view') === 'anatomy'
  const q = params.get('q') ?? ''
  const start = async () => {
    if (part) await goToPart(part, { initial: true })
    else await loadWindow(Math.min(R.pages - 1, Math.max(0, Number(params.get('page')) || 0)), 'replace')
    if (q && R) {
      findInput.value = q
      await runFind(q)
    }
  }
  start().catch((error) => {
    if (R) fill(transcript, h('div', { class: 'error' }, error.message))
  })
}

/** Link to one part of the open node (a permalink). */
const partHref = (uid) => sessionLink(R.routeId, { node: R.nodeId === R.defaultNode ? '' : R.nodeId, part: uid })

async function fetchPage(nodeId, p, withRequests = true) {
  const [res, reqs] = await Promise.all([
    runQuery('session_transcript', { node: nodeId, n_from: p * PAGE + 1, n_to: (p + 1) * PAGE }),
    withRequests ? runQuery('session_requests', { node: nodeId, n_from: p * PAGE + 1, n_to: (p + 1) * PAGE }) : null,
  ])
  return { rows: res.rows, reqs: reqs?.rows ?? [] }
}

/** Loads page `p` and puts it into the window: `replace`, `append` or `prepend`. `target` is an n that must not be deferred. */
async function loadWindow(p, mode, { target = null } = {}) {
  if (!R || p < 0 || p >= R.pages || R.busy) return
  const mine = R
  R.busy = true
  setLoading(true)
  try {
    const { rows, reqs } = await fetchPage(R.nodeId, p)
    if (mine !== R) return
    if (rows[0]?.total) {
      R.total = rows[0].total
      R.pages = Math.max(1, Math.ceil(R.total / PAGE))
    }
    for (const r of reqs)
      if (!R.reqIds.has(r.request_uid + r.parts_before)) {
        R.reqIds.add(r.request_uid + r.parts_before)
        R.reqs.push(r)
      }
    R.reqs.sort((a, b) => a.parts_before - b.parts_before)
    const { transcript } = R.el
    if (mode === 'replace') {
      R.items.clear()
      R.stubs.clear()
      fill(transcript)
      R.first = p
      R.last = p
    }
    const ctx = readerCtx()
    const { frag, made } = renderRows(rows, ctx, R.items, R.stubs)
    if (mode === 'replace') {
      made.forEach((el, i) => {
        if (i >= 6 && (target === null || Math.abs(Number(el.dataset.n) - target) > 4)) el.classList.add('cv')
      })
      transcript.append(frag)
    } else if (mode === 'append') {
      made.forEach((el) => el.classList.add('cv'))
      transcript.append(frag)
      R.last = p
    } else {
      made.forEach((el) => el.classList.add('cv'))
      const anchor = transcript.firstElementChild
      const before = anchor?.getBoundingClientRect().top ?? 0
      transcript.prepend(frag)
      R.first = p
      if (anchor) scrollBy({ top: anchor.getBoundingClientRect().top - before, behavior: 'instant' })
    }
    for (const [callN, stub] of R.stubs)
      if (R.items.get(callN) && R.items.get(callN) !== stub) {
        stub.remove()
        R.stubs.delete(callN)
      }
    history.replaceState(history.state, '', partlessHash({ page: R.first || '' }))
    updatePagers()
    R.timelineRedraw?.()
    if (R.find.q) collectMatches()
  } finally {
    if (mine === R) {
      R.busy = false
      setLoading(false)
    }
  }
}

/** The current hash with `extra` parameters set and no `part` (the window moved away from the deep-linked part). */
function partlessHash(extra) {
  const { parts, params } = parseHash()
  params.delete('part')
  for (const [k, v] of Object.entries(extra)) {
    if (v === '' || v === null) params.delete(k)
    else params.set(k, v)
  }
  const qs = params.toString()
  return `#/${parts.map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`
}

function setLoading(on) {
  R.el.transcript.setAttribute('aria-busy', on ? 'true' : 'false')
  for (const b of [R.el.earlier, R.el.more]) b.disabled = on
}

function updatePagers() {
  const { earlier, more, pagerTop, pagerBottom } = R.el
  earlier.hidden = R.first <= 0
  more.hidden = R.last >= R.pages - 1
  const firstN = R.first * PAGE + 1
  const lastN = Math.min(R.total, (R.last + 1) * PAGE)
  const make = () => [
    h('button', { type: 'button', disabled: R.first <= 0, onclick: () => loadWindow(0, 'replace') }, 'First'),
    h(
      'button',
      { type: 'button', disabled: R.first <= 0, onclick: () => loadWindow(R.first - 1, 'replace') },
      'Previous page',
    ),
    h('span', {}, R.total ? `Parts ${nf.format(firstN)} to ${nf.format(lastN)} of ${nf.format(R.total)}` : 'No parts'),
    h(
      'button',
      { type: 'button', disabled: R.last >= R.pages - 1, onclick: () => loadWindow(R.last + 1, 'replace') },
      'Next page',
    ),
    h(
      'button',
      { type: 'button', disabled: R.last >= R.pages - 1, onclick: () => loadWindow(R.pages - 1, 'replace') },
      'Last',
    ),
  ]
  fill(pagerTop, make())
  fill(pagerBottom, R.pages > 1 ? make() : [])
}

/** Context that the part renderers need, for the open node or a subagent shown inline. */
function readerCtx() {
  return {
    nodeId: R.nodeId,
    total: R.total,
    children: R.children,
    partHref,
    requestFor: (n) => {
      let lo = 0
      let hi = R.reqs.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (R.reqs[mid].parts_before < n) lo = mid + 1
        else hi = mid
      }
      const req = R.reqs[lo]
      return req && req.first_n <= n ? req : null
    },
    goToN: (n) => goToN(n),
  }
}

/**
 * Builds the items of one page. A tool result whose call is loaded is not drawn again: its call card shows it.
 * A result whose call is on an unloaded page gets a short stub with a button to the call.
 */
function renderRows(rows, ctx, items, stubs) {
  const frag = document.createDocumentFragment()
  const made = []
  for (const p of rows) {
    let el
    if (p.part_type === 'tool_result' && p.call_n > 0) {
      const callCard = items.get(p.call_n)
      if (callCard) {
        items.set(p.n, callCard)
        continue
      }
      el = h(
        'div',
        { class: 'part stub' },
        `The result of a tool call from part ${nf.format(p.call_n)} (an earlier page) is shown with that call. `,
        h('button', { type: 'button', class: 'link', onclick: () => ctx.goToN(p.call_n) }, 'Go to the call'),
      )
      stubs?.set(p.call_n, el)
    } else {
      el = renderPart(p, ctx)
    }
    el.dataset.n = p.n
    items.set(p.n, el)
    made.push(el)
    frag.append(el)
  }
  return { frag, made }
}

/* ---------------------------------------------------------------- parts */

const isSystemText = (p) =>
  p.role === 'developer' || p.role === 'system' || /^\s*(<|# AGENTS\.md|Caveat: )/.test(p.text ?? '')

/** The time link of a part: a permalink with a hint (tokens and request ID, or the part ID). */
function when(p, ctx) {
  const a = h('a', { class: 'when', href: ctx.partHref(p.part_uid) }, tf.format(new Date(p.ts)))
  const req = p.role === 'assistant' ? ctx.requestFor(p.n) : null
  const rows = []
  if (req) {
    rows.push(['Model request', req.model || 'model not known'])
    rows.push(
      ['Input (uncached)', `${nf.format(req.input_tokens)} tokens`],
      ['Cache writes', `${nf.format(req.cache_write_tokens)} tokens`],
      ['Cache reads', `${nf.format(req.cache_read_tokens)} tokens`],
      ['Output', `${nf.format(req.output_tokens)} tokens`],
    )
    if (req.reasoning_tokens) rows.push(['Reasoning', `${nf.format(req.reasoning_tokens)} tokens`])
    rows.push(
      ['Context', `${nf.format(req.context_tokens)} tokens`],
      ['Fresh', `${nf.format(req.fresh_tokens)} tokens`],
    )
    if (req.cost_usd !== null && req.cost_usd !== undefined) rows.push(['Cost', usd.format(req.cost_usd)])
    rows.push(['Request ID', req.request_id || req.request_uid])
  } else if (p.role === 'assistant') {
    rows.push(['Model request', 'no token record for this part'])
  }
  rows.push(['Part', `${nf.format(p.n)} of ${nf.format(ctx.total)}`], ['Time', fmtTime(p.ts)], ['Part ID', p.part_uid])
  const tip = hint(
    a,
    h(
      'dl',
      { class: 'hint-grid' },
      rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
    ),
  )
  return [a, tip]
}

function head(p, ctx, label, ...extra) {
  return h(
    'header',
    { class: 'part-head' },
    h('span', { class: 'role' }, label),
    ...extra,
    h('span', { class: 'spacer' }),
    when(p, ctx),
  )
}

/** A text block with a button that loads the full text when the transcript query cut it (session_transcript.sql gives the limits). */
function fullTextButton(chars, shownChars, nodeId, partUid, field, onFull) {
  if (chars <= shownChars) return null
  const btn = h(
    'button',
    {
      type: 'button',
      class: 'link',
      onclick: async () => {
        btn.disabled = true
        btn.textContent = 'Loading…'
        try {
          const res = await runQuery('part_text', { node: nodeId, part: partUid })
          onFull(res.rows[0]?.[field] ?? '')
          btn.remove()
        } catch (error) {
          btn.disabled = false
          btn.textContent = error.message
        }
      },
    },
    `Show all ${nf.format(chars)} characters`,
  )
  return btn
}

const ROLE_TEXT = {
  user: 'Prompt',
  assistant: 'Reply',
  developer: 'Developer message',
  system: 'System',
  tool: 'Tool',
  agent: 'Agent message',
}

export function renderPart(p, ctx) {
  switch (p.part_type) {
    case 'thinking':
      return thinkingPart(p, ctx)
    case 'tool_call':
      return toolCard(p, ctx)
    case 'tool_result':
      return lonelyResult(p, ctx)
    case 'image':
      return h(
        'article',
        { class: `part ${p.role}` },
        head(p, ctx, ROLE_TEXT[p.role] ?? p.role),
        h('p', { class: 'muted' }, 'An image. The database does not store images.'),
      )
    default:
      return textPart(p, ctx)
  }
}

function textPart(p, ctx) {
  const text = p.text ?? ''
  const label = ROLE_TEXT[p.role] ?? p.role
  const enc = p.thinking_encrypted
    ? h('span', { class: 'badge' }, `encrypted, ${nf.format(p.encrypted_bytes)} bytes`)
    : null
  if (!text)
    return h(
      'article',
      { class: 'part note' },
      head(p, ctx, label, enc),
      h('p', { class: 'muted' }, p.part_type === 'other' ? 'No text.' : '(empty)'),
    )
  if (isSystemText(p)) {
    const body = h('div', { class: 'plain' }, text)
    return h(
      'article',
      { class: 'part sys' },
      head(p, ctx, p.role === 'user' ? 'Context text' : label, enc),
      h(
        'details',
        {},
        h('summary', {}, oneLine(text, 140)),
        body,
        fullTextButton(p.text_chars, [...text].length, ctx.nodeId, p.part_uid, 'text', (full) => {
          body.textContent = full
        }),
      ),
    )
  }
  if (p.role === 'user') {
    const box = h('div', { class: 'prompt-text' })
    const put = (t) =>
      fill(
        box,
        t.split('\n').length > 48 ? foldedCode(t, { keep: 40, cls: 'plain-pre' }) : h('p', { class: 'plain' }, t),
      )
    put(text)
    return h(
      'article',
      { class: 'part prompt' },
      h(
        'header',
        { class: 'part-head' },
        h('h3', { class: 'role' }, 'Prompt'),
        h('span', { class: 'spacer' }),
        when(p, ctx),
      ),
      box,
      fullTextButton(p.text_chars, [...text].length, ctx.nodeId, p.part_uid, 'text', put),
    )
  }
  if (p.role === 'assistant') {
    const box = h('div', { class: 'reply-text' }, renderMarkdown(text))
    return h(
      'article',
      { class: 'part reply' },
      head(p, ctx, 'Reply', p.model ? h('span', { class: 'model' }, p.model) : null, enc),
      box,
      fullTextButton(p.text_chars, [...text].length, ctx.nodeId, p.part_uid, 'text', (full) =>
        fill(box, renderMarkdown(full)),
      ),
    )
  }
  const body = h('p', { class: 'plain' }, text)
  return h(
    'article',
    { class: 'part note' },
    head(p, ctx, label, enc),
    body,
    fullTextButton(p.text_chars, [...text].length, ctx.nodeId, p.part_uid, 'text', (full) => {
      body.textContent = full
    }),
  )
}

function thinkingPart(p, ctx) {
  const enc = p.thinking_encrypted ? `encrypted, ${nf.format(p.encrypted_bytes)} bytes` : null
  if (!p.text)
    return h(
      'article',
      { class: 'part thinking' },
      head(p, ctx, 'Thinking', h('span', { class: 'muted' }, enc ?? 'empty')),
    )
  const body = h('div', { class: 'plain' }, p.text)
  return h(
    'article',
    { class: 'part thinking' },
    head(p, ctx, 'Thinking', enc ? h('span', { class: 'badge' }, enc) : null),
    h(
      'details',
      {},
      h('summary', {}, oneLine(p.text, 160)),
      body,
      fullTextButton(p.text_chars, [...p.text].length, ctx.nodeId, p.part_uid, 'text', (full) => {
        body.textContent = full
      }),
    ),
  )
}

function lonelyResult(p, ctx) {
  const card = h(
    'article',
    { class: `part tool${p.is_error ? ' err' : ''}` },
    head(p, ctx, 'Tool result', p.is_error ? h('span', { class: 'badge err' }, 'error') : null),
  )
  card.append(
    outputDetails(
      { text: p.text, chars: p.text_chars, lines: p.text_lines, uid: p.part_uid, error: p.is_error === 1 },
      ctx,
      { label: 'Output' },
    ),
  )
  return card
}

/* ---------------------------------------------------------------- tool cards */

const lineCount = (s) => (s ? s.replace(/\n$/, '').split('\n').length : 0)
const parseJson = (s) => {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}
const tildePath = (s) => String(s ?? '').replace(/^\/(home|Users)\/[^/]+/, '~')

/**
 * The result of a tool call in a closed `<details>` (find-in-page and the transcript search open it).
 * `res` is `{ text, chars, lines, uid, error }`: `text` can be cut, `lines` counts the full text.
 */
function outputDetails(res, ctx, { label = 'Output', open = false, markdown = false } = {}) {
  if (!res) return h('p', { class: 'muted note-line' }, 'No result for this call in the transcript.')
  const text = res.text ?? ''
  const body = h('div', { class: 'out-body' })
  const put = (t) =>
    fill(body, !t ? h('p', { class: 'muted' }, '(empty)') : markdown ? renderMarkdown(t) : foldedCode(t, { keep: 60 }))
  put(text)
  const lines = res.lines ?? lineCount(text)
  return h(
    'details',
    { class: `out${res.error ? ' err' : ''}`, open: open || null },
    h(
      'summary',
      {},
      `${label}${res.error ? ' (error)' : ''}, ${nf.format(lines)} ${lines === 1 ? 'line' : 'lines'}${res.chars > text.length ? `, cut at ${nf.format(text.length)} characters` : ''}`,
    ),
    body,
    fullTextButton(res.chars, [...text].length, ctx.nodeId, res.uid, 'text', put),
  )
}

const resultOf = (p) =>
  p.result_n
    ? {
        text: p.result_text,
        chars: p.result_chars,
        lines: p.result_lines,
        uid: p.result_uid,
        error: p.result_error === 1,
      }
    : null

function chip(text, cls = '') {
  return h('span', { class: `chip ${cls}`.trim() }, text)
}

function exitBadge(code) {
  if (code === null || code === undefined) return null
  return code === 0 ? h('span', { class: 'badge ok' }, 'exit 0') : h('span', { class: 'badge err' }, `exit ${code}`)
}

const SHELL = new Set(['Bash', 'Monitor', 'exec_command', 'shell', 'local_shell', 'shell_command'])

function toolCard(p, ctx) {
  const input = parseJson(p.tool_input)
  const res = resultOf(p)
  const err =
    res?.error || p.otel_success === 'false' || (p.exit_code !== null && p.exit_code !== undefined && p.exit_code !== 0)
  const card = h('article', { class: `part tool${err ? ' err' : ''}`, dataset: { tool: p.tool_name } })
  const name = p.tool_name || 'Tool'
  const dur = p.duration_ms ?? p.wall_ms
  const durChip = dur !== null && dur !== undefined ? chip(fmtMs(dur), 'muted-chip') : null
  const inputCut = p.tool_input_chars > p.tool_input.length

  if (SHELL.has(name) || name === 'exec') {
    const cmd =
      name === 'exec'
        ? p.tool_input
        : input?.command && typeof input.command === 'string'
          ? input.command
          : p.shell_command || p.tool_input
    const bg = input?.run_in_background ? chip('background') : null
    card.append(
      head(p, ctx, name, p.shell_head ? chip(p.shell_head, 'mono') : null, exitBadge(p.exit_code), durChip, bg),
    )
    if (input?.description) card.append(h('p', { class: 'tool-desc' }, input.description))
    const block = foldedCode(cmd, { keep: 24, cls: 'cmd' })
    card.append(copyable(block, cmd, name === 'exec' ? 'Copy script' : 'Copy command'))
    if (inputCut)
      card.append(
        h('p', { class: 'muted' }, `The input is cut at 20,000 of ${nf.format(p.tool_input_chars)} characters.`),
      )
    card.append(outputDetails(res, ctx, { open: Boolean(err) && (res?.lines ?? 0) <= 40 }))
    return card
  }

  if ((name === 'Edit' || name === 'MultiEdit') && input) {
    const edits = name === 'MultiEdit' ? (input.edits ?? []) : [input]
    let added = 0
    let removed = 0
    const blocks = edits.map((e, i) => {
      const diff = lineDiff(String(e.old_string ?? ''), String(e.new_string ?? ''))
      added += diff.filter((d) => d[0] === '+').length
      removed += diff.filter((d) => d[0] === '-').length
      return h(
        'div',
        { class: 'edit' },
        edits.length > 1
          ? h('p', { class: 'sub-label' }, `Change ${i + 1} of ${edits.length}${e.replace_all ? ', every match' : ''}`)
          : null,
        diffBlock(diff),
      )
    })
    card.append(
      head(
        p,
        ctx,
        name,
        h('span', { class: 'path mono' }, tildePath(input.file_path)),
        h(
          'span',
          { class: 'diffstat' },
          h('span', { class: 'add' }, `+${added}`),
          ' ',
          h('span', { class: 'del' }, `−${removed}`),
        ),
        input.replace_all ? chip('every match') : null,
        durChip,
      ),
    )
    card.append(...blocks)
    if (res?.error) card.append(outputDetails(res, ctx, { label: 'Result', open: true }))
    return card
  }

  if (name === 'Write' && input) {
    const content = String(input.content ?? '')
    card.append(
      head(
        p,
        ctx,
        name,
        h('span', { class: 'path mono' }, tildePath(input.file_path)),
        chip(`${nf.format(lineCount(content))} lines`, 'muted-chip'),
        durChip,
      ),
    )
    card.append(
      h(
        'details',
        { class: 'out' },
        h('summary', {}, `Content, ${nf.format(lineCount(content))} lines`),
        foldedCode(content, { keep: 60 }),
      ),
    )
    if (res?.error) card.append(outputDetails(res, ctx, { label: 'Result', open: true }))
    return card
  }

  if (name === 'Read' && input) {
    const range =
      input.offset || input.limit
        ? `lines ${nf.format(input.offset || 1)} to ${input.limit ? nf.format((input.offset || 1) + input.limit - 1) : 'end'}`
        : null
    card.append(
      head(
        p,
        ctx,
        name,
        h('span', { class: 'path mono' }, tildePath(input.file_path)),
        range ? chip(range, 'muted-chip') : null,
        res && !res.error ? chip(`${nf.format(res.lines)} lines`, 'muted-chip') : null,
        durChip,
      ),
    )
    card.append(outputDetails(res, ctx, { open: Boolean(res?.error) }))
    return card
  }

  if ((name === 'Grep' || name === 'Glob') && input) {
    const where = [
      input.path ? tildePath(input.path) : null,
      input.glob ? `files ${input.glob}` : null,
      input.type ? `type ${input.type}` : null,
    ]
      .filter(Boolean)
      .join(', ')
    const found = /^Found (\d+)/.exec(res?.text ?? '')
    const count = found
      ? `${nf.format(Number(found[1]))} found`
      : res
        ? /^No (files|matches) found/.test(res.text)
          ? 'none found'
          : `${nf.format(res.lines)} lines`
        : null
    card.append(
      head(
        p,
        ctx,
        name,
        h('code', { class: 'pattern' }, input.pattern ?? ''),
        where ? h('span', { class: 'path mono' }, `in ${where}`) : null,
        count ? chip(count, 'muted-chip') : null,
        durChip,
      ),
    )
    card.append(outputDetails(res, ctx))
    return card
  }

  if (name === 'Agent' || name === 'Task' || ctx.children.has(p.tool_call_id)) {
    const child = ctx.children.get(p.tool_call_id)
    const type = input?.subagent_type || child?.agent_type || 'subagent'
    card.classList.add('agent')
    card.append(head(p, ctx, name === 'Agent' || name === 'Task' ? 'Subagent' : name, chip(type, 'mono'), durChip))
    const desc = input?.description || child?.agent_description
    if (desc) card.append(h('p', { class: 'tool-desc' }, desc))
    if (input?.prompt)
      card.append(
        h(
          'details',
          { class: 'out' },
          h('summary', {}, `Prompt to the subagent, ${nf.format(lineCount(input.prompt))} lines`),
          h('div', { class: 'plain' }, input.prompt),
        ),
      )
    if (child) card.append(subagentControls(child, ctx))
    card.append(outputDetails(res, ctx, { label: 'Report from the subagent', markdown: true }))
    return card
  }

  if (name === 'TodoWrite' && Array.isArray(input?.todos)) {
    card.append(head(p, ctx, 'Task list', chip(`${input.todos.length} tasks`, 'muted-chip')))
    card.append(
      h(
        'ul',
        { class: 'todos' },
        input.todos.map((t) =>
          h(
            'li',
            { class: `todo ${t.status ?? ''}` },
            h('span', { class: 'todo-status' }, (t.status ?? '').replace('_', ' ')),
            ' ',
            t.content ?? t.activeForm ?? '',
          ),
        ),
      ),
    )
    return card
  }

  const summary = input
    ? (input.url ??
      input.query ??
      input.skill ??
      input.pattern ??
      input.file_path ??
      input.description ??
      inputPreview(input))
    : oneLine(p.tool_input, 140)
  card.append(
    head(
      p,
      ctx,
      name,
      summary
        ? h(
            'span',
            { class: 'preview mono' },
            oneLine(typeof summary === 'string' ? summary : JSON.stringify(summary), 140),
          )
        : null,
      durChip,
      res?.error ? h('span', { class: 'badge err' }, 'error') : null,
    ),
  )
  const pretty = input ? JSON.stringify(input, null, 2) : p.tool_input
  card.append(
    h(
      'details',
      { class: 'out' },
      h('summary', {}, `Input, ${nf.format(lineCount(pretty))} lines`),
      foldedCode(pretty, { keep: 60 }),
    ),
  )
  card.append(outputDetails(res, ctx, { open: Boolean(res?.error) && (res?.lines ?? 0) <= 40 }))
  return card
}

function inputPreview(obj) {
  for (const k of ['command', 'cmd', 'prompt', 'message', 'path', 'name', 'id'])
    if (typeof obj[k] === 'string' && obj[k]) return obj[k]
  const first = Object.values(obj).find((v) => typeof v === 'string' && v)
  return first ?? ''
}

/** Buttons of a subagent card: read the subagent here (first page, inline) or open its transcript. */
function subagentControls(child, ctx) {
  const box = h('div', { class: 'nested', hidden: true, id: nextId('nested') })
  const btn = h(
    'button',
    { type: 'button', 'aria-expanded': 'false', 'aria-controls': box.id },
    'Read the subagent here',
  )
  let loaded = false
  btn.addEventListener('click', async () => {
    const open = box.hidden
    box.hidden = !open
    btn.setAttribute('aria-expanded', String(open))
    btn.textContent = open ? 'Hide the subagent' : 'Read the subagent here'
    if (!open || loaded) return
    loaded = true
    fill(box, h('p', { class: 'muted' }, 'Loading the subagent transcript…'))
    try {
      const { rows } = await fetchPage(child.session_id, 0, false)
      const total = rows[0]?.total ?? 0
      const childCtx = {
        nodeId: child.session_id,
        total,
        children: new Map(),
        requestFor: () => null,
        partHref: (uid) => sessionLink(R?.routeId ?? child.session_id, { node: child.session_id, part: uid }),
        goToN: () => {},
      }
      const { frag } = renderRows(rows, childCtx, new Map(), null)
      fill(
        box,
        frag,
        total > PAGE
          ? h(
              'p',
              {},
              h(
                'a',
                { href: sessionLink(R?.routeId ?? child.session_id, { node: child.session_id, page: 1 }) },
                `Open the subagent transcript to read all ${nf.format(total)} parts`,
              ),
            )
          : null,
      )
      if (R?.find.q) collectMatches()
    } catch (error) {
      loaded = false
      fill(box, h('div', { class: 'error' }, error.message))
    }
  })
  return h(
    'div',
    { class: 'agent-controls' },
    btn,
    ' ',
    h(
      'a',
      { href: sessionLink(R?.routeId ?? child.session_id, { node: child.session_id }) },
      `Open the subagent transcript (${nf.format(child.parts)} parts)`,
    ),
    box,
  )
}

/* ---------------------------------------------------------------- line diff */

/** Line diff of two texts: rows of [' ' | '-' | '+' | '…', text]. LCS for up to 250,000 line pairs, else old then new. */
export function lineDiff(a, b) {
  const A = a.split('\n')
  const B = b.split('\n')
  let s = 0
  while (s < A.length && s < B.length && A[s] === B[s]) s += 1
  let e = 0
  while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e += 1
  const a2 = A.slice(s, A.length - e)
  const b2 = B.slice(s, B.length - e)
  let mid
  if (a2.length * b2.length <= 250000) {
    const n = a2.length
    const m = b2.length
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i -= 1)
      for (let j = m - 1; j >= 0; j -= 1)
        dp[i][j] = a2[i] === b2[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    mid = []
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (a2[i] === b2[j]) {
        mid.push([' ', a2[i]])
        i += 1
        j += 1
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        mid.push(['-', a2[i]])
        i += 1
      } else {
        mid.push(['+', b2[j]])
        j += 1
      }
    }
    while (i < n) {
      mid.push(['-', a2[i]])
      i += 1
    }
    while (j < m) {
      mid.push(['+', b2[j]])
      j += 1
    }
  } else {
    mid = [...a2.map((l) => ['-', l]), ...b2.map((l) => ['+', l])]
  }
  const all = [...A.slice(0, s).map((l) => [' ', l]), ...mid, ...A.slice(A.length - e).map((l) => [' ', l])]
  const out = []
  const near = (i) => all.slice(Math.max(0, i - 3), i + 4).some((d) => d[0] !== ' ')
  let skipped = 0
  all.forEach((d, i) => {
    if (d[0] === ' ' && !near(i)) {
      skipped += 1
      return
    }
    if (skipped) {
      out.push(['…', `${skipped} unchanged ${skipped === 1 ? 'line' : 'lines'}`])
      skipped = 0
    }
    out.push(d)
  })
  if (skipped) out.push(['…', `${skipped} unchanged ${skipped === 1 ? 'line' : 'lines'}`])
  return out
}

function diffBlock(diff) {
  const code = h(
    'code',
    {},
    diff.map(([k, t]) =>
      h(
        'span',
        { class: k === '+' ? 'd-add' : k === '-' ? 'd-del' : k === '…' ? 'd-skip' : 'd-same' },
        `${k === '…' ? '  ' : `${k} `}${t}\n`,
      ),
    ),
  )
  const pre = h('pre', { class: 'diff' }, code)
  if (diff.length <= 60) return pre
  return h('details', { class: 'out' }, h('summary', {}, `Diff, ${nf.format(diff.length)} lines`), pre)
}

/* ---------------------------------------------------------------- navigation inside the transcript */

async function goToPart(uid, { initial = false, keepInUrl = initial } = {}) {
  if (!R) return
  const mine = R
  const res = await runQuery('part_locate', { node: R.nodeId, part: uid })
  if (mine !== R) return
  const row = res.rows[0]
  if (!row) {
    announce('This part is not in the open transcript.')
    if (initial) await loadWindow(0, 'replace')
    return
  }
  await goToN(row.target_n, { initial })
  if (keepInUrl && R) {
    const { parts, params } = parseHash()
    params.set('part', uid)
    history.replaceState(history.state, '', `#/${parts.map(encodeURIComponent).join('/')}?${params}`)
  }
}

/**
 * Shows part `n`: loads its page when needed (next to the window, or in place of it), then scrolls to the part,
 * moves focus to it and flashes it. A deep link on first load also sets `scroll-initial-target`.
 */
async function goToN(n, { initial = false } = {}) {
  if (!R) return
  const p = Math.floor((n - 1) / PAGE)
  if (R.first < 0 || p < R.first || p > R.last) {
    if (R.first >= 0 && p === R.last + 1) await loadWindow(p, 'append')
    else if (R.first >= 0 && p === R.first - 1) await loadWindow(p, 'prepend')
    else await loadWindow(p, 'replace', { target: n })
  }
  if (!R) return
  let el = R.items.get(n)
  if (!el) for (let k = n; k > R.first * PAGE && !el; k -= 1) el = R.items.get(k)
  if (!el) return
  for (let k = n - 3; k <= n + 3; k += 1) R.items.get(k)?.classList.remove('cv')
  if (initial) {
    el.classList.add('scroll-target')
    await new Promise((r) => requestAnimationFrame(r))
  }
  const rect = el.getBoundingClientRect()
  if (!initial || !CSS.supports('scroll-initial-target', 'nearest') || rect.bottom < 0 || rect.top > innerHeight) {
    el.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'instant' : 'instant' })
  }
  el.tabIndex = -1
  el.focus({ preventScroll: true })
  el.classList.remove('flash')
  void el.offsetWidth
  el.classList.add('flash')
}

/* ---------------------------------------------------------------- find in transcript */

async function runFind(q) {
  if (!R) return
  const F = R.find
  F.q = q
  F.idx = -1
  F.server = null
  F.totals = null
  const seq = ++F.seq
  history.replaceState(history.state, '', partlessHash({ q, page: R.first > 0 ? R.first : '' }))
  collectMatches()
  if (!q) {
    updateFindCount()
    return
  }
  updateFindCount('Searching the whole transcript…')
  try {
    const res = await runQuery('session_search', { node: R.nodeId, q })
    if (!R || seq !== R.find.seq) return
    F.server = res.rows
    F.totals = res.rows.length
      ? { parts: res.rows[0].parts_total, hits: res.rows[0].hits_total }
      : { parts: 0, hits: 0 }
  } catch (error) {
    if (!R || seq !== R.find.seq) return
    F.server = []
    F.totals = null
    updateFindCount(error.message)
    return
  }
  updateFindCount()
  announce(
    R.find.totals.hits
      ? `${nf.format(R.find.totals.hits)} matches in ${nf.format(R.find.totals.parts)} parts of this transcript`
      : 'No matches in this transcript',
  )
}

function collectMatches() {
  const F = R.find
  F.hl.set(R.el.transcript, F.q)
  F.idx = Math.min(F.idx, F.hl.matches.length - 1)
  F.hl.current(F.hl.matches[F.idx] ?? null)
  updateFindCount()
}

function updateFindCount(note) {
  const F = R.find
  const { findCount, prevBtn, nextBtn } = R.el
  const local = F.hl.matches.length
  const any = local > 0 || (F.totals?.hits ?? 0) > 0
  prevBtn.disabled = !any
  nextBtn.disabled = !any
  if (!F.q) {
    findCount.textContent = ''
    return
  }
  const bits = []
  bits.push(
    local
      ? `${F.idx >= 0 ? `${nf.format(F.idx + 1)} of ` : ''}${nf.format(local)} on loaded pages`
      : 'none on loaded pages',
  )
  if (note) bits.push(note)
  else if (F.totals) bits.push(`${nf.format(F.totals.hits)} in the whole transcript`)
  findCount.textContent = bits.join(', ')
}

/** Moves to the next (dir 1) or previous (dir -1) match; loads the page of the next matching part when needed. */
async function step(dir) {
  if (!R || !R.find.q) return
  const F = R.find
  const matches = F.hl.matches
  const next = F.idx + dir
  if (F.idx >= 0 && next >= 0 && next < matches.length) {
    showMatch(next)
    return
  }
  if (F.idx < 0 && matches.length) {
    const firstVisible = matches.findIndex((m) => m.el.getBoundingClientRect().top > 0)
    showMatch(dir > 0 ? Math.max(0, firstVisible) : firstVisible > 0 ? firstVisible - 1 : matches.length - 1)
    return
  }
  const lo = R.first * PAGE + 1
  const hi = (R.last + 1) * PAGE
  const server = F.server ?? []
  let target = dir > 0 ? server.find((r) => r.target_n > hi) : server.findLast((r) => r.target_n < lo)
  let wrapped = false
  if (!target) {
    target = dir > 0 ? server.find((r) => r.target_n < lo) : server.findLast((r) => r.target_n > hi)
    wrapped = true
  }
  if (!target) {
    if (matches.length) {
      showMatch(dir > 0 ? 0 : matches.length - 1)
      announce(dir > 0 ? 'Back at the first match' : 'At the last match')
    }
    return
  }
  const p = Math.floor((target.target_n - 1) / PAGE)
  if (p === R.last + 1) await loadWindow(p, 'append')
  else if (p === R.first - 1) await loadWindow(p, 'prepend')
  else await loadWindow(p, 'replace', { target: target.target_n })
  if (!R) return
  const list = R.find.hl.matches
  const inPart = (m) => Number(m.el.closest('[data-n]')?.dataset.n ?? 0)
  let i =
    dir > 0
      ? list.findIndex((m) => inPart(m) >= target.target_n)
      : list.findLastIndex((m) => inPart(m) <= target.target_n)
  if (i < 0) i = dir > 0 ? 0 : list.length - 1
  if (list.length) showMatch(i)
  if (wrapped) announce(dir > 0 ? 'Back at the first match' : 'At the last match')
}

function showMatch(i) {
  const F = R.find
  const m = F.hl.matches[i]
  if (!m) return
  F.idx = i
  unfold(m.el)
  const item = m.el.closest('[data-n]')
  item?.classList.remove('cv')
  F.hl.current(m)
  updateFindCount()
  requestAnimationFrame(() => {
    const rect = m.range ? m.range.getBoundingClientRect() : m.el.getBoundingClientRect()
    const top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
    if (rect.top < top || rect.bottom > innerHeight)
      scrollBy({ top: rect.top - top - (innerHeight - top) / 3, behavior: 'instant' })
  })
}

/* ---------------------------------------------------------------- session anatomy */

const MARK = {
  compaction: { text: 'Compaction', color: '--mark-compact' },
  spawn: { text: 'Subagent started', color: '--mark-spawn' },
  error: { text: 'Tool error', color: '--mark-error' },
}

/**
 * The session anatomy: one bar per model request (or per group of neighbouring requests) with the four token parts
 * stacked, so the bar without output is the context size. Markers above the bars: compaction (a summary prompt or a
 * drop of more than 40% in context), subagent starts and tool errors. Below: the tool results with the most text.
 * Clicking a bar, a marker or a contributor shows that part. Keyboard: the canvas is a slider (arrows, Home, End, Enter).
 */
function mountTimeline(box) {
  const canvas = h('canvas', {
    class: 'timeline-canvas',
    tabindex: '0',
    role: 'slider',
    'aria-label':
      'Session anatomy: tokens per model request. Use the arrow keys to choose a request and Enter to go to it.',
    'aria-valuemin': '1',
  })
  const readout = h('p', { class: 'timeline-readout' }, 'Loading the session anatomy…')
  const legend = h(
    'ul',
    { class: 'tok-legend anatomy-legend' },
    TOKEN_PARTS.map((p) => {
      const sw = h('span', { class: 'tok-swatch', 'aria-hidden': 'true' })
      sw.style.setProperty('--c', `var(${p.color})`)
      return h('li', {}, sw, p.text, tip(p.key))
    }),
    Object.entries(MARK).map(([k, m]) => {
      const sw = h('span', { class: 'mark-swatch', 'aria-hidden': 'true' })
      sw.style.setProperty('--c', `var(${m.color})`)
      return h('li', {}, sw, m.text, k === 'compaction' ? tip('compaction') : null)
    }),
  )
  const markersBox = h('div', { class: 'anatomy-lists' })
  fill(
    box,
    h(
      'div',
      { class: 'timeline-head' },
      h(
        'h2',
        { id: 'anatomy-h', tabindex: '-1' },
        `Session anatomy: ${nodeTitle(R.node).toLowerCase()}, tokens per model request `,
        ...(tip('avg_context_tokens') ?? []),
      ),
    ),
    legend,
    canvas,
    readout,
    markersBox,
  )
  const mine = R
  let bins = []
  let marks = []
  let cursor = -1
  const MARK_BAND = 14
  const binOfN = (n) => {
    let lo = 0
    let hi = bins.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (bins[mid].last_n < n) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const ctx = (b) => b.input_tokens + b.cache_write_tokens + b.cache_read_tokens
  const describe = (b) => {
    if (!b) return ''
    const reqs = b.requests === 1 ? 'Request' : `${nf.format(b.requests)} requests (average per request)`
    return `${reqs} from part ${nf.format(b.first_n)}, ${fmtTime(b.first_ts)}: context ${cf.format(ctx(b))} (input ${cf.format(b.input_tokens)}, cache writes ${cf.format(b.cache_write_tokens)}, cache reads ${cf.format(b.cache_read_tokens)}), output ${cf.format(b.output_tokens)}.`
  }
  const draw = () => {
    if (!bins.length) return
    const dpr = devicePixelRatio || 1
    const w = canvas.clientWidth
    const hgt = canvas.clientHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(hgt * dpr)
    const g = canvas.getContext('2d')
    g.scale(dpr, dpr)
    const css = getComputedStyle(canvas)
    const max = Math.max(1, ...bins.map((b) => ctx(b) + b.output_tokens))
    const bw = w / bins.length
    const lo = R ? R.first * PAGE + 1 : 0
    const hi = R ? (R.last + 1) * PAGE : 0
    const plot = hgt - MARK_BAND - 2
    g.clearRect(0, 0, w, hgt)
    bins.forEach((b, i) => {
      const x = i * bw
      if (b.last_n >= lo && b.first_n <= hi) {
        g.fillStyle = css.getPropertyValue('--tl-window')
        g.fillRect(x, MARK_BAND, Math.ceil(bw), plot + 2)
      }
      let y = hgt
      for (const p of TOKEN_PARTS) {
        const ph = ((b[p.key] ?? 0) / max) * plot
        if (ph <= 0) continue
        g.fillStyle = css.getPropertyValue(p.color)
        g.fillRect(x + (bw > 3 ? 0.5 : 0), y - ph, Math.max(1, bw - (bw > 3 ? 1 : 0)), ph)
        y -= ph
      }
      if (i === cursor) {
        g.strokeStyle = css.getPropertyValue('--text')
        g.lineWidth = 1.5
        g.strokeRect(x + 0.5, MARK_BAND + 0.5, Math.max(2, bw - 1), plot)
      }
    })
    for (const m of marks) {
      const i = binOfN(m.n)
      g.fillStyle = css.getPropertyValue(MARK[m.kind].color)
      const cx = i * bw + bw / 2
      g.beginPath()
      if (m.kind === 'error') g.rect(cx - 2, 2, 4, 4)
      else if (m.kind === 'spawn') {
        g.moveTo(cx, 1)
        g.lineTo(cx + 4, 6)
        g.lineTo(cx, 11)
        g.lineTo(cx - 4, 6)
      } else {
        g.moveTo(cx - 5, 2)
        g.lineTo(cx + 5, 2)
        g.lineTo(cx, 11)
      }
      g.fill()
    }
  }
  const setCursor = (i) => {
    cursor = Math.max(0, Math.min(bins.length - 1, i))
    canvas.setAttribute('aria-valuenow', String(cursor + 1))
    canvas.setAttribute('aria-valuetext', describe(bins[cursor]))
    readout.textContent = describe(bins[cursor])
    draw()
  }
  const binAt = (x) => Math.floor((x / canvas.clientWidth) * bins.length)
  const markAt = (x, y) => {
    if (y > MARK_BAND + 2) return null
    const bw = canvas.clientWidth / bins.length
    return marks.find((m) => Math.abs(binOfN(m.n) * bw + bw / 2 - x) <= Math.max(5, bw / 2)) ?? null
  }
  canvas.addEventListener('pointermove', (e) => {
    if (!bins.length) return
    const m = markAt(e.offsetX, e.offsetY)
    canvas.style.cursor = 'pointer'
    if (m) {
      readout.textContent = `${MARK[m.kind].text} at part ${nf.format(m.n)}: ${m.label}`
      return
    }
    setCursor(binAt(e.offsetX))
  })
  canvas.addEventListener('click', (e) => {
    if (!bins.length) return
    const m = markAt(e.offsetX, e.offsetY)
    if (m) {
      goToN(m.n)
      return
    }
    setCursor(binAt(e.offsetX))
    goToN(bins[cursor].first_n)
  })
  canvas.addEventListener('keydown', (e) => {
    if (!bins.length) return
    const moves = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }
    if (e.key in moves) {
      e.preventDefault()
      setCursor((cursor < 0 ? 0 : cursor) + moves[e.key])
    } else if (e.key === 'Home') {
      e.preventDefault()
      setCursor(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setCursor(bins.length - 1)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (cursor >= 0) goToN(bins[cursor].first_n)
    }
  })
  const ro = new ResizeObserver(() => draw())
  ro.observe(canvas)
  R.observers.push(ro)
  R.timelineRedraw = draw
  const bars = Math.max(60, Math.min(600, Math.floor((box.clientWidth || 800) / 2)))
  Promise.all([
    runQuery('session_timeline', { node: R.nodeId, bins: bars }),
    runQuery('session_anatomy', { node: R.nodeId }),
  ])
    .then(([tl, an]) => {
      if (mine !== R) return
      bins = tl.rows
      if (!bins.length) {
        readout.textContent = 'This node has no token records.'
        canvas.hidden = true
      }
      canvas.setAttribute('aria-valuemax', String(Math.max(1, bins.length)))
      const rows = an.rows
      marks = rows.filter((r) => r.kind !== 'contributor')
      for (let i = 1; i < bins.length; i += 1) {
        const prev = bins[i - 1].max_context_tokens
        if (
          prev > 50000 &&
          bins[i].max_context_tokens < prev * 0.6 &&
          !marks.some((m) => m.kind === 'compaction' && binOfN(m.n) >= i - 1 && binOfN(m.n) <= i)
        ) {
          marks.push({
            kind: 'compaction',
            n: bins[i].first_n,
            label: `context fell from ${cf.format(prev)} to ${cf.format(bins[i].max_context_tokens)}`,
          })
        }
      }
      marks.sort((a, b) => a.n - b.n)
      const reqs = bins.reduce((t, b) => t + b.requests, 0)
      const counts = Object.fromEntries(Object.keys(MARK).map((k) => [k, marks.filter((m) => m.kind === k).length]))
      if (bins.length)
        readout.textContent = `${nf.format(reqs)} model requests in ${nf.format(bins.length)} bars; the largest context was ${cf.format(Math.max(...bins.map((b) => b.max_context_tokens)))} tokens. ${nf.format(counts.compaction)} compactions, ${nf.format(counts.spawn)} subagent starts, ${nf.format(counts.error)} tool errors. The shaded band is the loaded part of the transcript.`
      const goBtn = (n, text) => h('button', { type: 'button', class: 'link', onclick: () => goToN(n) }, text)
      const contributors = rows.filter((r) => r.kind === 'contributor').sort((a, b) => b.chars - a.chars)
      const keyMarks = marks.filter((m) => m.kind !== 'error')
      const errors = marks.filter((m) => m.kind === 'error')
      fill(
        markersBox,
        contributors.length
          ? h(
              'details',
              { open: !R.wantAnatomy ? null : true },
              h(
                'summary',
                {},
                `Largest contributors: the ${contributors.length} tool results with the most text, which grew the context most`,
              ),
              h(
                'ol',
                { class: 'contrib' },
                contributors.map((c) =>
                  h(
                    'li',
                    {},
                    goBtn(c.n, `${c.label}, ${nf.format(c.chars)} characters`),
                    h('span', { class: 'muted' }, ` part ${nf.format(c.n)}`),
                  ),
                ),
              ),
            )
          : null,
        keyMarks.length
          ? h(
              'details',
              {},
              h('summary', {}, `Compactions and subagent starts (${nf.format(keyMarks.length)})`),
              h(
                'ol',
                { class: 'contrib' },
                keyMarks.map((m) =>
                  h(
                    'li',
                    {},
                    goBtn(m.n, `${MARK[m.kind].text}: ${m.label}`),
                    h('span', { class: 'muted' }, ` part ${nf.format(m.n)}`),
                  ),
                ),
              ),
            )
          : null,
        errors.length
          ? h(
              'details',
              {},
              h('summary', {}, `Tool errors (${nf.format(errors.length)})`),
              h(
                'ol',
                { class: 'contrib' },
                errors
                  .slice(0, 200)
                  .map((m) =>
                    h('li', {}, goBtn(m.n, m.label), h('span', { class: 'muted' }, ` part ${nf.format(m.n)}`)),
                  ),
              ),
            )
          : null,
      )
      draw()
      if (R.wantAnatomy) {
        document.getElementById('anatomy-h')?.scrollIntoView({ block: 'start' })
        document.getElementById('anatomy-h')?.focus({ preventScroll: true })
      }
    })
    .catch((error) => {
      if (mine === R) readout.textContent = error.message
    })
}
