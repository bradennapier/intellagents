/**
 * Shared helpers of the explorer page: DOM building, hash routing, the API, number formats and column labels.
 * - Text goes into the page through `textContent` only (see {@link h}). Only `markdown.js` builds markup, from DOMPurify output.
 * - Times arrive as UTC ISO strings and show in local time.
 */
/** The one `<main>` landmark. Each page draws into its own child "view" (see app.js, which caches list views). */
export const main = document.getElementById('view')

/**
 * The view element that the current page draws into. A live binding: app.js changes it with {@link useView}.
 */
export let view = main
export function useView(el) {
  view = el
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'dataset') Object.assign(el.dataset, v)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k in el && typeof v !== 'string') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
  return el
}

/** Replaces the children of `el`. Skips null, undefined and false, which `replaceChildren` would show as text. */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false))
  return el
}

/** An SVG icon from path data. Decorative: `aria-hidden`, drawn in `currentColor`. */
export function icon(paths, { size = 16, cls = 'icon' } = {}) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    class: cls,
  }))
    svg.setAttribute(k, v)
  for (const d of [].concat(paths)) {
    const p = document.createElementNS(ns, 'path')
    p.setAttribute('d', d)
    svg.append(p)
  }
  return svg
}

export const FILTER_KEYS = [
  'range',
  'from',
  'to',
  'origin',
  'project',
  'host',
  'harness',
  'client',
  'model',
  'ticket',
  'pr',
]

/**
 * The Origin filter in the URL: absent = interactive sessions only (the default), `automated`, or `all`.
 * The saved queries take `origin` = 'interactive', 'automated' or '' (all).
 */
export const ORIGINS = [
  ['', 'Interactive'],
  ['automated', 'Automated'],
  ['all', 'All sessions'],
]
export const RANGES = [
  ['24h', 'Last 24 hours', 1],
  ['7d', 'Last 7 days', 7],
  ['30d', 'Last 30 days', 30],
  ['90d', 'Last 90 days', 90],
  ['365d', 'Last year', 365],
  ['all', 'All time', null],
  ['custom', 'Custom range', null],
]
export const DEFAULT_RANGE = '30d'

export function parseHash(hash = location.hash) {
  const raw = hash.replace(/^#/, '') || '/'
  const [path, qs = ''] = raw.split('?')
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(qs) }
}

export function currentFilters(params = parseHash().params) {
  const f = {}
  for (const k of FILTER_KEYS) f[k] = params.get(k) ?? ''
  if (!f.range) f.range = DEFAULT_RANGE
  return f
}

/** Builds a hash link that keeps the current filters and adds `extra` (a value of '' or null removes the key). */
export function link(path, extra = {}, { keepFilters = true } = {}) {
  const params = new URLSearchParams()
  if (keepFilters) {
    const cur = parseHash().params
    for (const k of FILTER_KEYS) if (cur.get(k)) params.set(k, cur.get(k))
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === null || v === undefined || v === '') params.delete(k)
    else params.set(k, v)
  }
  const qs = params.toString()
  return `#${path}${qs ? `?${qs}` : ''}`
}

export const sessionLink = (id, extra = {}) => link(`/session/${encodeURIComponent(id)}`, extra)

/**
 * Where the "back" link of a session page goes: the hash and name of the last list page (Sessions or Search).
 * Set by app.js when a list page opens a session.
 */
export const navState = { listHash: '', listLabel: '' }

/**
 * Changes hash parameters of the current page.
 * - `replace: true` uses `history.replaceState`, which fires no `hashchange`: the page updates itself and is not drawn again.
 */
export function setParams(extra, { replace = false } = {}) {
  const { parts, params } = parseHash()
  for (const [k, v] of Object.entries(extra)) {
    if (v === null || v === undefined || v === '') params.delete(k)
    else params.set(k, v)
  }
  const qs = params.toString()
  const next = `#/${parts.map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`
  if (replace) history.replaceState(history.state, '', next)
  else location.hash = next
}

/** Converts the filter bar to the values of the filter parameters (see queries/README.md). */
export function filterParams(f = currentFilters()) {
  const now = Math.floor(Date.now() / 1000)
  let from = now - 30 * 86400
  let to = now + 60
  const range = RANGES.find(([k]) => k === f.range)
  if (range?.[2]) from = now - range[2] * 86400
  else if (f.range === 'all') from = 0
  else if (f.range === 'custom') {
    const a = Date.parse(f.from)
    const b = Date.parse(f.to)
    if (!Number.isNaN(a)) from = Math.floor(a / 1000)
    if (!Number.isNaN(b)) to = Math.floor(b / 1000)
  }
  return {
    from,
    to,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    project: f.project,
    host: f.host,
    harness: f.harness,
    client: f.client,
    model: f.model,
    ticket: f.ticket,
    pr: f.pr,
    origin: f.origin === 'all' ? '' : f.origin === 'automated' ? 'automated' : 'interactive',
  }
}

export async function api(path, body, { signal } = {}) {
  const res = await fetch(
    path,
    body === undefined
      ? { signal }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        },
  )
  let data = null
  try {
    data = await res.json()
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(data?.error ?? `The server answered HTTP ${res.status}.`)
  return data
}

let queriesPromise = null
export function getQueries() {
  queriesPromise ??= api('/api/queries')
    .then((d) => new Map(d.queries.map((q) => [q.name, q])))
    .catch((e) => {
      queriesPromise = null
      throw e
    })
  return queriesPromise
}

/** The identifier parameters of a saved query (see IDENTIFIER_PARAMS in lib/queries.mjs). */
export const IDENTIFIERS = ['group', 'split', 'sort', 'metric']

/**
 * Runs a saved query. Filter parameters come from the filter bar; only the ones the query declares are sent.
 * `extra` holds the query's own parameters and the identifiers (`group`, `split`, `sort`, `metric`).
 */
export async function runQuery(name, extra = {}, { page = 0, filters, signal } = {}) {
  const q = (await getQueries()).get(name)
  if (!q) throw new Error(`The saved query ${name} is missing in the queries folder.`)
  const fp = filterParams(filters)
  const params = {}
  for (const p of q.params) {
    if (extra[p.name] !== undefined && extra[p.name] !== '' && extra[p.name] !== null) params[p.name] = extra[p.name]
    else if (p.filter) params[p.name] = fp[p.name]
  }
  for (const id of IDENTIFIERS) if (q[id] && extra[id]) params[id] = extra[id]
  const res = await api('/api/query', { name, params, page }, { signal })
  const titled = res.columns?.filter((c) => TITLE_COLUMNS.has(c.name)).map((c) => c.name) ?? []
  for (const r of titled.length ? res.rows : []) for (const c of titled) r[c] = displayTitle(r[c])
  return res
}

export const GROUP_LABELS = {
  project: 'Project',
  host: 'Host',
  harness: 'Harness',
  client: 'Client',
  model: 'Model',
  tool: 'Tool',
  repo: 'Repo',
  worktree: 'Worktree',
  git_branch: 'Branch',
  agent_type: 'Agent type',
  program: 'Shell program',
  ticket: 'Ticket',
  day: 'Day',
  week: 'Week (from Monday)',
  origin: 'Origin',
  automation: 'Automation',
  none: 'No split',
}
export const LABELS = {
  ...GROUP_LABELS,
  sessions: 'Sessions',
  subagents: 'Subagents',
  prompts: 'Prompts',
  tool_calls: 'Tool calls',
  tool_errors: 'Tool errors',
  requests: 'Requests',
  input_tokens: 'Input (uncached)',
  output_tokens: 'Output',
  cache_read_tokens: 'Cache reads',
  cache_write_tokens: 'Cache writes',
  reasoning_tokens: 'Reasoning tokens',
  fresh_tokens: 'Fresh tokens',
  avg_context_tokens: 'Avg context per request',
  context_tokens: 'Context',
  token_parts: 'Tokens, four parts',
  fresh_tokens_per_node: 'Fresh tokens per node',
  first_ts: 'First activity',
  last_ts: 'Last activity',
  title: 'Title',
  session_id: 'Session',
  cwd: 'Folder',
  tickets: 'Tickets',
  pr_refs: 'Pull requests',
  calls: 'Calls',
  errors: 'Errors',
  error_rate: 'Error rate',
  median_ms: 'Median run time',
  p90_ms: '90th percentile run time',
  timed_calls: 'Calls with run time',
  nodes: 'Nodes',
  thinking_parts: 'Thinking blocks',
  visible: 'Visible',
  encrypted: 'Encrypted',
  encrypted_only: 'Encrypted only',
  visible_chars: 'Visible characters',
  encrypted_bytes: 'Encrypted bytes',
  pr: 'Pull request',
  mentions: 'Mentions',
  projects: 'Projects',
  branches: 'Branches',
  models: 'Models',
  duration_s: 'Duration',
  cost_usd: 'Cost (USD)',
  commands: 'Shell commands',
  failed: 'Shell failures',
  fail_rate: 'Failure rate',
  trees: 'Session trees',
}
export const label = (name, group) =>
  name === 'key' && group
    ? (GROUP_LABELS[group] ?? group)
    : (LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, ' '))

export const nf = new Intl.NumberFormat()
export const cf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
export const pf = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
export const usd = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
})
const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const tf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })

const baseType = (t) => {
  let s = t ?? ''
  for (;;) {
    const m = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(s)
    if (!m) return s
    s = m[1]
  }
}

/** How a column is shown, from its ClickHouse type and its name. */
export function columnKind(col) {
  const t = baseType(col.type)
  if (t.startsWith('DateTime')) return 'time'
  if (t === 'Date' || t === 'Date32') return 'date'
  if (t.startsWith('Array(')) return 'array'
  if (/^(U?Int|Float|Decimal)/.test(t)) {
    if (col.name.endsWith('_rate')) return 'rate'
    if (col.name.endsWith('_ms')) return 'ms'
    if (col.name.endsWith('_s') && col.name.startsWith('duration')) return 'seconds'
    if (col.name.endsWith('_usd')) return 'usd'
    if (col.name.endsWith('_bytes')) return 'bytes'
    if (col.name.includes('tokens')) return 'tokens'
    return 'number'
  }
  return 'text'
}
export const NUMERIC = new Set(['number', 'tokens', 'rate', 'ms', 'bytes', 'seconds', 'usd'])

export function fmtMs(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return ''
  if (v < 1000) return `${Math.round(v)} ms`
  if (v < 60000) return `${(v / 1000).toFixed(1)} s`
  return `${(v / 60000).toFixed(1)} min`
}
export function fmtBytes(v) {
  if (v < 1024) return `${nf.format(v)} B`
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`
  return `${(v / 1048576).toFixed(1)} MB`
}
const durationFormat = 'DurationFormat' in Intl ? new Intl.DurationFormat(undefined, { style: 'short' }) : null
const UNIT_SECONDS = { day: 86400, hour: 3600, minute: 60, second: 1 }
const UNIT_FIELDS = { day: 'days', hour: 'hours', minute: 'minutes', second: 'seconds' }
const UNIT_SHORT = { days: 'd', hours: 'h', minutes: 'min', seconds: 's' }

/**
 * Splits elapsed seconds into days, hours, minutes and seconds, rounded to `smallest`.
 * - Uses `Temporal.Duration.round()` when the browser has Temporal.
 * - Else integer arithmetic. That is exact here: the input is elapsed time between two UTC instants, so a day is
 *   always 86,400 seconds and no calendar or DST rule applies.
 */
function balance(seconds, smallest) {
  if (globalThis.Temporal?.Duration) {
    try {
      const d = Temporal.Duration.from({ seconds: Math.round(seconds) }).round({
        largestUnit: 'day',
        smallestUnit: smallest,
        roundingMode: 'halfExpand',
      })
      return { days: d.days, hours: d.hours, minutes: d.minutes, seconds: d.seconds }
    } catch {
      /* fall through to the arithmetic below */
    }
  }
  const step = UNIT_SECONDS[smallest]
  let rest = Math.round(seconds / step) * step
  const out = { days: 0, hours: 0, minutes: 0, seconds: 0 }
  for (const unit of ['day', 'hour', 'minute', 'second']) {
    if (UNIT_SECONDS[unit] < step) break
    out[UNIT_FIELDS[unit]] = Math.floor(rest / UNIT_SECONDS[unit])
    rest -= out[UNIT_FIELDS[unit]] * UNIT_SECONDS[unit]
  }
  return out
}

/** Elapsed seconds as a short duration: "45 sec", "12 min", "2 hr, 14 min", "3 days, 4 hr" (Intl.DurationFormat). */
export function fmtSeconds(s) {
  if (s === null || s === undefined || Number.isNaN(s)) return ''
  const smallest = s < 60 ? 'second' : s < 86400 ? 'minute' : 'hour'
  const parts = balance(Math.max(0, s), smallest)
  if (s >= 3 * 86400) parts.hours = 0
  if (durationFormat) return durationFormat.format(parts)
  return (
    Object.entries(parts)
      .filter(([, v]) => v)
      .map(([k, v]) => `${v} ${UNIT_SHORT[k]}`)
      .join(' ') || '0 s'
  )
}
export const fmtDuration = (ms) => fmtSeconds(ms / 1000)
export const fmtTime = (v) => (v ? dtf.format(new Date(v)) : '')

const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

/** Seconds from an ISO time until now. Temporal when the browser has it, else epoch milliseconds (both are UTC instants). */
function secondsSince(iso) {
  if (globalThis.Temporal?.Instant) {
    try {
      return Temporal.Now.instant().since(Temporal.Instant.from(iso)).total('second')
    } catch {
      /* fall back */
    }
  }
  return (Date.now() - Date.parse(iso)) / 1000
}

/** An ISO time relative to now: "5 minutes ago", "yesterday", "3 days ago" (Intl.RelativeTimeFormat). */
export function fmtAgo(iso) {
  if (!iso) return ''
  const s = secondsSince(iso)
  const abs = Math.abs(s)
  const [value, unit] =
    abs < 60
      ? [s, 'second']
      : abs < 3600
        ? [s / 60, 'minute']
        : abs < 86400
          ? [s / 3600, 'hour']
          : abs < 45 * 86400
            ? [s / 86400, 'day']
            : abs < 365 * 86400
              ? [s / (30 * 86400), 'month']
              : [s / (365 * 86400), 'year']
  return relativeFormat.format(-Math.round(value), unit)
}

/** Formats a value as text (for cells, charts and tooltips). */
export function fmtValue(v, kind) {
  if (v === null || v === undefined) return ''
  switch (kind) {
    case 'tokens':
      return cf.format(v)
    case 'number':
      return nf.format(v)
    case 'rate':
      return pf.format(v)
    case 'ms':
      return fmtMs(v)
    case 'seconds':
      return fmtSeconds(v)
    case 'usd':
      return usd.format(v)
    case 'bytes':
      return fmtBytes(v)
    case 'time':
      return fmtTime(v)
    case 'array':
      return v.join(', ')
    default:
      return String(v)
  }
}

export const shortId = (id) => (id && id.length > 13 ? `${id.slice(0, 8)}…` : id)
export const prUrl = (ref) => {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref)
  return m ? `https://github.com/${m[1]}/pull/${m[2]}` : null
}
export const none = (text = '(none)') => h('span', { class: 'none' }, text)
/**
 * A readable title for a session whose prompts all start with markup (`queries/session_titles.sql` falls back to the first prompt).
 * - Claude Code stores a slash command as `<command-name>/x</command-name>…<command-args>a</command-args>`: returns `/x a`.
 * - `<local-command-caveat>`: the session holds only local commands such as `/model`. Returns "(local commands only)".
 * - Other markup (`<system-reminder>`): returns the text without the tags.
 */
/**
 * Result columns that can hold a session's first prompt. `runQuery` passes them through {@link displayTitle}.
 * - `label` in `explain_slice.sql` is a title for session rows and a tool or program name for others. Names never start with `<`, so they stay as they are.
 */
const TITLE_COLUMNS = new Set(['title', 'label'])

export function displayTitle(s) {
  if (!s || !String(s).trimStart().startsWith('<')) return s
  if (/^\s*<local-command-caveat>/.test(s)) return '(local commands only)'
  const cmd = s.match(/<command-name>\s*([^<]*)<\/command-name>/)
  if (cmd) {
    const args = s.match(/<command-args>([^<]*)/)?.[1]?.trim()
    return `${cmd[1].trim()}${args ? ` ${args}` : ''}`
  }
  return (
    s
      .replace(/<[^>]*>?/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || s
  )
}

export const oneLine = (s, n = 140) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

/**
 * Increases on every page change. A loader that started on an older page drops its result.
 * <agent>Read `pageSeq()` when a request starts and compare after `await`; see {@link section}.</agent>
 */
let seq = 0
export const nextPage = () => {
  seq += 1
  return seq
}
export const pageSeq = () => seq

/** Fills `el` with the result of `load()`; ignores the result when the user moved to another page. */
export async function section(el, load, build) {
  const mine = seq
  fill(el, h('p', { class: 'muted' }, 'Loading…'))
  try {
    const data = await load()
    if (mine !== seq) return
    fill(el, ...[build(data)].flat().filter(Boolean))
  } catch (error) {
    if (mine !== seq) return
    fill(el, h('div', { class: 'error' }, error.message))
  }
}

/**
 * A dashboard card: an `<article>` that is its own size container (see style.css `.card`).
 * `title` is a heading text, or a list of header nodes (a heading plus links).
 */
/** A number tile: a label, a compact value and a line under it. */
export const tile = (text, value, sub, tipKey) =>
  h(
    'article',
    { class: 'tile' },
    h('p', { class: 'label' }, text, tipKey ? tileTip(tipKey) : null),
    h('p', { class: 'value' }, cf.format(value)),
    h('p', { class: 'sub' }, sub ?? `${nf.format(value)} exactly`),
  )

/** Set by glossary.js (core.js cannot import it: glossary.js has no dependencies and core.js must load first). */
let tileTip = () => null
export function setTileTip(fn) {
  tileTip = fn
}

export const card = (title, ...body) =>
  h(
    'article',
    { class: 'card' },
    title ? h('header', { class: 'card-head' }, typeof title === 'string' ? h('h2', {}, title) : title) : null,
    ...body,
  )

/** One page-wide, visually hidden `role="status"` element for short announcements (sort results, search counts). */
const announcer = h('p', { class: 'visually-hidden', role: 'status' })
document.body.append(announcer)
let lastAnnouncement = ''
export function announce(text) {
  let message = text
  if (message === lastAnnouncement) message += ' '
  lastAnnouncement = message
  announcer.textContent = message
}

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
/**
 * The four token parts, in stack order, with their fixed colors (`--tok-*` in style.css). Every page uses this order
 * and these colors. No page shows the sum of the four as a headline number: cache reads are most of it.
 */
export const TOKEN_PARTS = [
  { key: 'input_tokens', text: 'Input (uncached)', color: '--tok-input' },
  { key: 'cache_write_tokens', text: 'Cache writes', color: '--tok-cwrite' },
  { key: 'cache_read_tokens', text: 'Cache reads', color: '--tok-cread' },
  { key: 'output_tokens', text: 'Output', color: '--tok-output' },
]

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
