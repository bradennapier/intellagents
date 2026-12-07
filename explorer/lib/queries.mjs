import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Columns that a saved query can group by. The request value must be in this list AND in the
 * query's own `@group` line; only then does it reach ClickHouse as `{group:Identifier}`.
 * - Each saved query exposes these names as plain columns in the subquery that it groups.
 * - `agent_type`, `program` (shell program head), `ticket`, `day`, `week`, `origin` and `automation` are for the `compare_*` queries,
 *   which expose every dimension as an `Array(String)` column and group on `arrayJoin(...)`.
 * - There is no `account` column in the schema yet (spec M3 lists it), so it is not here.
 */
export const GROUP_COLUMNS = Object.freeze([
  'project',
  'host',
  'harness',
  'client',
  'model',
  'tool',
  'repo',
  'worktree',
  'git_branch',
  'agent_type',
  'program',
  'ticket',
  'day',
  'week',
  'origin',
  'automation',
])

/**
 * Values of the second dimension `{split:Identifier}`: every group column, and `none` (a one-value column) for no split.
 */
export const SPLIT_COLUMNS = Object.freeze([...GROUP_COLUMNS, 'none'])

/**
 * Columns that `{sort:Identifier}` can order by (the Sessions leaderboard). Each one is numeric or a time. `cache_hit_rate` is a fraction (cache reads / input side).
 * - There is no total of all tokens: about 98% of such a total is cache reads, so it misleads. See {@link METRIC_COLUMNS}.
 */
export const SORT_COLUMNS = Object.freeze([
  'last_ts',
  'first_ts',
  'fresh_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_hit_rate',
  'avg_context_tokens',
  'requests',
  'subagents',
  'tool_calls',
  'tool_errors',
  'prompts',
  'duration_s',
])

/**
 * Columns that `{metric:Identifier}` can rank by (the `compare_*` queries keep the top values of this metric).
 * - `token_parts` is the default token metric. It only picks and orders the top values (by the sum of the four parts).
 *   The app draws each part as its own chart (`TokenPartsGrid` in app/src/shell/chart/CompareChart.tsx) and never shows the sum as a number.
 * - `fresh_tokens` = uncached input + cache writes + output: the tokens the model processed new.
 * - `cache_read_tokens` is separate: each request reads the whole context again, so cache reads are most of all tokens.
 * - `avg_context_tokens` = (input + cache read + cache write) / requests. With `requests` it explains large cache reads.
 * - No other metric adds cache reads to the other tokens. `commands` and `failed` are shell commands and shell failures.
 *   `cost_usd` comes from Claude Code telemetry.
 */
export const METRIC_COLUMNS = Object.freeze([
  'sessions',
  'prompts',
  'tool_calls',
  'tool_errors',
  'subagents',
  'token_parts',
  'fresh_tokens',
  'input_tokens',
  'cache_write_tokens',
  'cache_read_tokens',
  'output_tokens',
  'requests',
  'avg_context_tokens',
  'cost_usd',
  'commands',
  'failed',
])

/**
 * The only parameters that can have type Identifier, each with its fixed allowlist.
 * - A query that uses `{name:Identifier}` needs a `-- @name a b c` header line. The first value is the default.
 * - Each header value must be in the allowlist, and each request value must be in the header line.
 */
export const IDENTIFIER_PARAMS = Object.freeze({
  group: GROUP_COLUMNS,
  split: SPLIT_COLUMNS,
  sort: SORT_COLUMNS,
  metric: METRIC_COLUMNS,
})

const IDENTIFIER_LABELS = { group: 'group-by', split: 'split', sort: 'sort', metric: 'metric' }

/**
 * Parameters that the browser fills from the global filter bar. A missing value gets this default.
 * - `from` and `to` are functions so that each request gets the current time.
 * - `''` means "all" in every saved query (see queries/README.md, "Filter parameters").
 * - `origin` defaults to `interactive`: automated sessions (SDK and exec clients, for example per-commit security
 *   reviews) are left out unless the request asks for `automated` or `''` (all). See `idb_session_origin`.
 */
export const FILTER_DEFAULTS = Object.freeze({
  from: () => String(Math.floor(Date.now() / 1000) - 30 * 86400),
  to: () => String(Math.floor(Date.now() / 1000) + 60),
  tz: () => 'UTC',
  project: () => '',
  host: () => '',
  harness: () => '',
  client: () => '',
  model: () => '',
  ticket: () => '',
  pr: () => '',
  origin: () => 'interactive',
})

const INT_RANGES = {
  UInt8: [0n, 255n],
  UInt16: [0n, 65535n],
  UInt32: [0n, 4294967295n],
  UInt64: [0n, 18446744073709551615n],
  Int8: [-128n, 127n],
  Int16: [-32768n, 32767n],
  Int32: [-2147483648n, 2147483647n],
  Int64: [-9223372036854775808n, 9223372036854775807n],
}

/**
 * Placeholder types a saved query can use. Each type is one plain word, because
 * `bin/idb doctor` substitutes only `{name:Word}` placeholders when it runs every saved query.
 */
export const PARAM_TYPES = Object.freeze([
  ...Object.keys(INT_RANGES),
  'Float32',
  'Float64',
  'Bool',
  'String',
  'Date',
  'DateTime',
  'Identifier',
])

const QUERY_NAME = /^[a-z][a-z0-9_]{0,63}$/
/** A table of an `@optional` header line: `database.table`. */
const QUALIFIED_TABLE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/i
const PLACEHOLDER = /\{(\w+):([^{}]*)\}/g
/**
 * The largest String parameter, as its URL-encoded length (the `param_<name>` field that `clickhouse.mjs` sends).
 * - ClickHouse refuses a URL field longer than `http_max_field_value_size` (default 131072) with "Field value too long". It counts
 *   the encoded text: 60000 "é" (360000 encoded characters) fail, 120000 "x" pass. This limit leaves room below it.
 * - A session node list (`nodes` of `session_hook_runs`, `session_media` and `session_media_index`) has 39 encoded characters for
 *   each node (a comma is `%2C`), so about 3,000 nodes fit. The old limit of 10000 characters failed the Hooks and Media tabs at
 *   about 270 nodes.
 */
const MAX_STRING_ENCODED = 120_000

/** The length of a value in a URL query, encoded as `URL.searchParams` encodes it. */
const encodedLength = (text) => new URLSearchParams([['', text]]).toString().length - 1
const CHART_KINDS = new Set(['bar', 'hbar', 'line'])

/** A request error that the API returns as HTTP 400 with this text. */
export class ParamError extends Error {}

export function isQueryName(name) {
  return typeof name === 'string' && QUERY_NAME.test(name)
}

/**
 * Reads the `-- @key value` lines at the top of a saved query. The header ends at the first line
 * that is not a `--` comment. Format: queries/README.md.
 */
export function parseHeader(sql) {
  const header = {
    title: '',
    description: '',
    params: {},
    group: null,
    identifiers: {},
    chart: null,
    paged: 0,
    hidden: false,
    optional: [],
  }
  const errors = []
  for (const raw of sql.split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('--')) break
    const m = /^--\s*@([a-z]+)\b\s*(.*)$/.exec(line)
    if (!m) continue
    const [, key, value] = m
    const text = value.trim()
    switch (key) {
      case 'title':
        header.title = text
        break
      case 'description':
        header.description = header.description ? `${header.description} ${text}` : text
        break
      case 'hidden':
        header.hidden = true
        break
      case 'optional': {
        const tables = text.split(/\s+/).filter(Boolean)
        const bad = tables.find((table) => !QUALIFIED_TABLE.test(table))
        if (!tables.length || bad) errors.push(`@optional needs table names as database.table, not "${bad ?? text}"`)
        else header.optional = tables
        break
      }
      case 'group':
      case 'split':
      case 'sort':
      case 'metric':
        header.identifiers[key] = text.split(/\s+/).filter(Boolean)
        if (key === 'group') header.group = header.identifiers.group
        break
      case 'paged': {
        const n = Number(text)
        if (!Number.isInteger(n) || n < 1 || n > 10000)
          errors.push(`@paged needs a whole number from 1 to 10000, not "${text}"`)
        else header.paged = n
        break
      }
      case 'chart': {
        const [kind, ...rest] = text.split(/\s+/)
        if (!CHART_KINDS.has(kind)) {
          errors.push(`@chart kind must be bar, hbar or line, not "${kind}"`)
          break
        }
        const chart = { kind, x: [], y: [], series: null }
        for (const part of rest) {
          const [k, v = ''] = part.split('=')
          const list = v.split(',').filter(Boolean)
          if (k === 'x') chart.x = list
          else if (k === 'y') chart.y = list
          else if (k === 'series') chart.series = list[0] ?? null
          else errors.push(`@chart has an unknown option "${part}"`)
        }
        if (!chart.x.length || !chart.y.length) errors.push('@chart needs x=<column> and y=<column>')
        header.chart = chart
        break
      }
      case 'param': {
        const pm = /^(\w+)\s*(?:=\s*([^|]*?))?\s*(?:\|\s*(.*))?$/.exec(text)
        if (!pm) {
          errors.push(`@param line is not valid: "${text}"`)
          break
        }
        header.params[pm[1]] = { default: pm[2] ?? null, label: pm[3]?.trim() || null }
        break
      }
      default:
        errors.push(`unknown header key @${key}`)
    }
  }
  if (!header.title) errors.push('@title is missing')
  return { header, errors }
}

/** Lists `{name:Type}` placeholders in the SQL. Each name must have one type. */
export function parsePlaceholders(sql) {
  const params = new Map()
  const errors = []
  for (const [, name, type] of sql.matchAll(PLACEHOLDER)) {
    if (!PARAM_TYPES.includes(type))
      errors.push(`parameter ${name} has type "${type}"; use one of ${PARAM_TYPES.join(', ')}`)
    else if (params.has(name) && params.get(name) !== type)
      errors.push(`parameter ${name} has two types: ${params.get(name)} and ${type}`)
    else params.set(name, type)
  }
  return { params, errors }
}

/** Builds the full description of one saved query, with `errors` when the file is not valid. */
export function describeQuery(name, sql) {
  const { header, errors } = parseHeader(sql)
  const placeholders = parsePlaceholders(sql)
  errors.push(...placeholders.errors)
  const identifierNames = Object.keys(IDENTIFIER_PARAMS)
  for (const [pname, type] of placeholders.params) {
    if (type === 'Identifier' && !identifierNames.includes(pname)) {
      errors.push(`only the parameters ${identifierNames.join(', ')} can have type Identifier (found ${pname})`)
    }
    if (identifierNames.includes(pname) && type !== 'Identifier')
      errors.push(`the parameter "${pname}" must have type Identifier`)
  }
  const identifiers = {}
  for (const [iname, allow] of Object.entries(IDENTIFIER_PARAMS)) {
    const used = placeholders.params.get(iname) === 'Identifier'
    const list = header.identifiers[iname]
    if (used && !list?.length) errors.push(`the SQL uses {${iname}:Identifier}, so the header needs an @${iname} line`)
    if (!used && list) errors.push(`the header has @${iname}, but the SQL does not use {${iname}:Identifier}`)
    for (const col of list ?? []) {
      if (!allow.includes(col)) errors.push(`@${iname} value "${col}" is not in the allowlist (${allow.join(', ')})`)
    }
    identifiers[iname] = used && list?.length ? { options: list, default: list[0] } : null
  }
  for (const pname of Object.keys(header.params)) {
    if (!placeholders.params.has(pname)) errors.push(`@param ${pname} is not used in the SQL`)
  }
  const params = []
  for (const [pname, type] of placeholders.params) {
    if (identifierNames.includes(pname)) continue
    const meta = header.params[pname] ?? {}
    const filter = Object.hasOwn(FILTER_DEFAULTS, pname)
    if (meta.default != null) {
      try {
        coerceParam(pname, type, meta.default)
      } catch (error) {
        errors.push(`@param ${pname} default: ${error.message}`)
      }
    }
    params.push({ name: pname, type, label: meta.label ?? null, default: meta.default ?? null, filter })
  }
  return {
    name,
    title: header.title || name,
    description: header.description,
    params,
    group: identifiers.group,
    split: identifiers.split,
    sort: identifiers.sort,
    metric: identifiers.metric,
    chart: header.chart,
    paged: header.paged,
    hidden: header.hidden,
    /**
     * Tables that a later migration adds (`-- @optional idb.media`). While one of them does not exist, `POST /api/query` answers
     * no rows and `missingTables` instead of the ClickHouse error (`runSaved` in `explorer/lib/app.mjs`).
     */
    optional: header.optional,
    sql,
    errors,
  }
}

/** Reads every `*.sql` file in the folder. The file names are the only allowlist for query names. */
export async function loadQueries(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const queries = new Map()
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) continue
    const name = entry.name.slice(0, -4)
    if (!isQueryName(name)) continue
    const sql = await readFile(path.join(dir, entry.name), 'utf8')
    queries.set(name, describeQuery(name, sql))
  }
  return new Map([...queries].sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * ClickHouse reads String values of HTTP query parameters in its escaped (TSV) format:
 * an unescaped tab or newline is refused, and `\t` means a tab. Escape so that the value arrives unchanged.
 */
export function escapeStringParam(value) {
  return value.replace(
    /[\\\t\n\r\0]/g,
    (c) => ({ '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r', '\0': '\\0' })[c],
  )
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/

/**
 * Checks one value against its ClickHouse type and returns the text for `param_<name>`.
 * - DateTime accepts epoch seconds or ISO 8601 with a zone (Z or ±hh:mm) and is sent as 10-digit epoch
 *   seconds, which ClickHouse reads without the server time zone (the `TZ` of the install).
 * - Identifier is never accepted here: only {@link coerceGroup} handles it.
 */
export function coerceParam(name, type, value) {
  const fail = (why) => {
    throw new ParamError(`Parameter ${name} (${type}): ${why}`)
  }
  if (value === null || value === undefined) fail('a value is missing')
  if (type in INT_RANGES) {
    const text = typeof value === 'number' ? (Number.isSafeInteger(value) ? String(value) : '') : String(value).trim()
    if (!/^-?\d+$/.test(text)) fail(`"${value}" is not a whole number`)
    const n = BigInt(text)
    const [lo, hi] = INT_RANGES[type]
    if (n < lo || n > hi) fail(`${text} is out of range (${lo} to ${hi})`)
    return n.toString()
  }
  switch (type) {
    case 'Float32':
    case 'Float64': {
      const n = typeof value === 'number' ? value : String(value).trim() === '' ? NaN : Number(value)
      if (!Number.isFinite(n)) fail(`"${value}" is not a number`)
      return String(n)
    }
    case 'Bool': {
      if (value === true || value === 'true' || value === 1 || value === '1') return 'true'
      if (value === false || value === 'false' || value === 0 || value === '0') return 'false'
      return fail(`"${value}" is not true or false`)
    }
    case 'String': {
      if (typeof value !== 'string' && typeof value !== 'number') fail('the value must be text')
      const escaped = escapeStringParam(String(value))
      if (encodedLength(escaped) > MAX_STRING_ENCODED)
        fail(`the text is longer than ${MAX_STRING_ENCODED} characters after URL encoding`)
      return escaped
    }
    case 'Date': {
      const text = String(value)
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
        Number.isNaN(Date.parse(`${text}T00:00:00Z`)) ||
        new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) !== text
      )
        fail(`"${value}" is not a date (YYYY-MM-DD)`)
      return text
    }
    case 'DateTime': {
      let seconds
      if (typeof value === 'number' || /^\d+$/.test(String(value))) seconds = Number(value)
      else if (typeof value === 'string' && ISO_TIME.test(value)) seconds = Math.floor(Date.parse(value) / 1000)
      else fail(`"${value}" is not epoch seconds or an ISO 8601 time with a zone (Z or +hh:mm)`)
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 4294967295) fail(`"${value}" is out of range`)
      /** ClickHouse reads a digit string as epoch seconds only from 5 digits up ("0" fails), so pad to 10. */
      return String(seconds).padStart(10, '0')
    }
    default:
      return fail('this type cannot be set by a request')
  }
}

/**
 * Checks one Identifier choice (`group`, `split`, `sort` or `metric`) against its fixed allowlist
 * ({@link IDENTIFIER_PARAMS}) and the query's own header line. An empty value takes the header default.
 */
export function coerceIdentifier(query, name, value) {
  const allow = IDENTIFIER_PARAMS[name]
  if (!allow) throw new ParamError(`"${name}" is not an identifier parameter.`)
  const spec = query[name]
  const empty = value === undefined || value === null || value === ''
  if (!spec) {
    if (empty) return null
    throw new ParamError(`The query ${query.name} has no ${IDENTIFIER_LABELS[name]}.`)
  }
  const choice = empty ? spec.default : value
  if (typeof choice !== 'string' || !allow.includes(choice) || !spec.options.includes(choice)) {
    const what = IDENTIFIER_LABELS[name]
    throw new ParamError(
      `${what.charAt(0).toUpperCase()}${what.slice(1)} "${choice}" is not allowed for ${query.name}. Use one of: ${spec.options.join(', ')}.`,
    )
  }
  return choice
}

/** Checks the group-by choice. Same as `coerceIdentifier(query, 'group', value)`. */
export function coerceGroup(query, value) {
  return coerceIdentifier(query, 'group', value)
}

/**
 * Turns the request parameters into ClickHouse `param_<name>` values.
 * - An unknown name is refused, so a typo never runs a query with a silent default.
 * - A missing value takes the header default, then the filter default, else it is refused.
 * - `group`, `split`, `sort` and `metric` go through {@link coerceIdentifier} only.
 */
export function buildParams(query, input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new ParamError('params must be an object.')
  const declared = new Map(query.params.map((p) => [p.name, p]))
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(IDENTIFIER_PARAMS, key) && !declared.has(key))
      throw new ParamError(`The query ${query.name} has no parameter "${key}".`)
  }
  const out = {}
  for (const p of query.params) {
    let value = input[p.name]
    if (value === undefined || value === null) {
      if (p.default !== null) value = p.default
      else if (Object.hasOwn(FILTER_DEFAULTS, p.name)) value = FILTER_DEFAULTS[p.name]()
      else throw new ParamError(`Parameter ${p.name} is required.`)
    }
    out[p.name] = coerceParam(p.name, p.type, value)
  }
  for (const name of Object.keys(IDENTIFIER_PARAMS)) {
    const choice = coerceIdentifier(query, name, input[name])
    if (choice) out[name] = choice
  }
  return out
}
