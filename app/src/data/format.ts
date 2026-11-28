import { formatCompact } from '../gallery/format'

/**
 * Value formats of the data views: a port of the old explorer's formatters (`explorer/public/core.js`).
 *
 * <agent>
 * - One locale for the app: `en-US`, the same as the gallery (`gallery/format.ts`). Compact numbers reuse the gallery's `formatCompact` ("1.2B", as the old explorer's `cf`), so Home, the views and the gallery cards read alike.
 * - Times arrive as UTC ISO strings with `Z` (`explorer/lib/clickhouse.mjs`, `date_time_output_format=iso`) and show in local time. 64-bit integers arrive as JSON numbers.
 * - {@link columnKind} decides the format from the ClickHouse type and the column name. Tables, charts and CSV all use it.
 * </agent>
 */
export const LOCALE = 'en-US'

const whole = new Intl.NumberFormat(LOCALE)
const percent = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 1 })
const dollars = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
})
/**
 * Explicit fields, not `dateStyle` and `timeStyle`: `Intl.DateTimeFormat` refuses `timeZoneName` together with those two.
 */
const dateTimeOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
} satisfies Intl.DateTimeFormatOptions
const dateTime = new Intl.DateTimeFormat(LOCALE, dateTimeOptions)
const dateTimeSeconds = new Intl.DateTimeFormat(LOCALE, { ...dateTimeOptions, second: '2-digit' })
const dateTimeMilliseconds = new Intl.DateTimeFormat(LOCALE, {
  ...dateTimeOptions,
  second: '2-digit',
  fractionalSecondDigits: 3,
})
const dateOnly = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' })
const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' })

/** How a result column shows. The numeric kinds right-align and sort as numbers ({@link NUMERIC_KINDS}). */
export const ColumnKind = {
  /** A plain count: "12,345". */
  Number: 'number',
  /** A token amount: compact, "1.2B". Column names that contain `tokens`. */
  Tokens: 'tokens',
  /** A fraction 0..1 as a percent. Column names that end in `_rate`. */
  Rate: 'rate',
  /** Milliseconds. Column names that end in `_ms`. */
  Ms: 'ms',
  /** Elapsed seconds as a duration. Column names `duration…_s`. */
  Seconds: 'seconds',
  /** US dollars. Column names that end in `_usd`. */
  Usd: 'usd',
  /** A byte size. Column names that end in `_bytes`. */
  Bytes: 'bytes',
  /** A `DateTime` instant, shown in local time. */
  Time: 'time',
  /** A `Date` (a day or a Monday week), shown as is. */
  Date: 'date',
  /** An `Array(…)`: one chip per item. */
  Array: 'array',
  Text: 'text',
} as const
export type ColumnKind = (typeof ColumnKind)[keyof typeof ColumnKind]

export const NUMERIC_KINDS: ReadonlySet<ColumnKind> = new Set([
  ColumnKind.Number,
  ColumnKind.Tokens,
  ColumnKind.Rate,
  ColumnKind.Ms,
  ColumnKind.Seconds,
  ColumnKind.Usd,
  ColumnKind.Bytes,
])
export const isNumericKind = (kind: ColumnKind): boolean => NUMERIC_KINDS.has(kind)

/** Strips `Nullable(…)` and `LowCardinality(…)` wrappers from a ClickHouse type. */
export function baseType(type: string | undefined): string {
  let current = type ?? ''
  for (;;) {
    const inner = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(current)?.[1]
    if (inner === undefined) return current
    current = inner
  }
}

/** The kind of a result column, from its ClickHouse type and its name (the old `columnKind`). */
export function columnKind(column: { name: string; type: string }): ColumnKind {
  const type = baseType(column.type)
  if (type.startsWith('DateTime')) return ColumnKind.Time
  if (type === 'Date' || type === 'Date32') return ColumnKind.Date
  if (type.startsWith('Array(')) return ColumnKind.Array
  if (/^(U?Int|Float|Decimal)/.test(type)) {
    const { name } = column
    if (name.endsWith('_rate')) return ColumnKind.Rate
    if (name.endsWith('_ms')) return ColumnKind.Ms
    if (name.endsWith('_s') && name.startsWith('duration')) return ColumnKind.Seconds
    if (name.endsWith('_usd')) return ColumnKind.Usd
    if (name.endsWith('_bytes')) return ColumnKind.Bytes
    if (name.includes('tokens')) return ColumnKind.Tokens
    return ColumnKind.Number
  }
  return ColumnKind.Text
}

/** A number from a result cell. Strings that hold a number count too: Ask fixtures and CSV-like rows carry them. */
export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export const formatNumber = (value: number): string => whole.format(value)
export { formatCompact }
/** A fraction 0..1 as "12.5%". */
export const formatRate = (fraction: number): string => percent.format(fraction)
export const formatUsd = (value: number): string => dollars.format(value)

/** Milliseconds: "640 ms", "4.2 s", "3.5 min". */
export function formatMs(value: number): string {
  if (value < 1000) return `${Math.round(value)} ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`
  return `${(value / 60_000).toFixed(1)} min`
}

/** Bytes: "512 B", "4.0 KB", "12.5 MB". */
export function formatBytes(value: number): string {
  if (value < 1024) return `${whole.format(value)} B`
  if (value < 1_048_576) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1_048_576).toFixed(1)} MB`
}

interface DurationParts {
  days: number
  hours: number
  minutes: number
  seconds: number
}

const UNIT_SECONDS = { days: 86_400, hours: 3_600, minutes: 60, seconds: 1 } as const
const UNIT_SHORT: Readonly<Record<keyof DurationParts, string>> = {
  days: 'd',
  hours: 'h',
  minutes: 'min',
  seconds: 's',
}

/**
 * Splits elapsed seconds into days, hours, minutes and seconds, rounded to the smallest unit.
 * Integer arithmetic is exact here: the input is elapsed time between two UTC instants, so a day is always 86,400 seconds.
 */
function balance(total: number, smallest: keyof DurationParts): DurationParts {
  const step = UNIT_SECONDS[smallest]
  let rest = Math.round(total / step) * step
  const parts: DurationParts = { days: 0, hours: 0, minutes: 0, seconds: 0 }
  for (const unit of ['days', 'hours', 'minutes', 'seconds'] as const) {
    if (UNIT_SECONDS[unit] < step) break
    parts[unit] = Math.floor(rest / UNIT_SECONDS[unit])
    rest -= parts[unit] * UNIT_SECONDS[unit]
  }
  return parts
}

interface DurationFormatter {
  format(parts: DurationParts): string
}
const durationFormat: DurationFormatter | null =
  'DurationFormat' in Intl
    ? new (
        Intl as unknown as { DurationFormat: new (locale: string, options: { style: string }) => DurationFormatter }
      ).DurationFormat(LOCALE, { style: 'short' })
    : null

/** A duration of zero. `Intl.DurationFormat` gives an empty text for it, so {@link formatSeconds} supplies this one. */
const ZERO_SECONDS = '0 sec'

/** Elapsed seconds as a short duration: "0 sec", "45 sec", "12 min", "2 hr, 14 min", "3 days, 4 hr". Past 3 days the hours drop. */
export function formatSeconds(seconds: number): string {
  const smallest = seconds < 60 ? 'seconds' : seconds < 86_400 ? 'minutes' : 'hours'
  const parts = balance(Math.max(0, seconds), smallest)
  if (seconds >= 3 * 86_400) parts.hours = 0
  if (durationFormat) return durationFormat.format(parts) || ZERO_SECONDS
  const text = (Object.entries(parts) as [keyof DurationParts, number][])
    .filter(([, value]) => value)
    .map(([unit, value]) => `${value} ${UNIT_SHORT[unit]}`)
  return text.join(' ') || ZERO_SECONDS
}

/** Parses a result time: an ISO string, or a zone-less `YYYY-MM-DD hh:mm:ss`, which it reads as UTC (the server's zone). */
export function parseTime(value: string): number {
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value) ? `${value.replace(' ', 'T')}Z` : value
  return Date.parse(iso)
}

/**
 * A time in local time, with the short zone name: "Nov 16, 2026, 3:04 PM EST".
 * - The zone stays, because other text on a page can give times in UTC or in the time zone of an export.
 */
export function formatTime(value: string): string {
  const ms = parseTime(value)
  return Number.isNaN(ms) ? value : dateTime.format(ms)
}

/** A recorded local time with seconds and any nonzero milliseconds. */
export function formatPreciseTime(ms: number): string {
  return (ms % 1000 === 0 ? dateTimeSeconds : dateTimeMilliseconds).format(ms)
}

/** A `Date` column value ("2026-11-16") as "Nov 16, 2026". Days are calendar days, so they format in UTC. */
export function formatDate(value: string): string {
  const ms = Date.parse(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(ms) ? value : dateOnly.format(ms)
}

/** A time relative to `now`: "5 minutes ago", "yesterday", "3 months ago". */
export function formatAgo(value: string, now: number = Date.now()): string {
  const ms = parseTime(value)
  if (Number.isNaN(ms)) return value
  const seconds = (now - ms) / 1000
  const size = Math.abs(seconds)
  const [amount, unit]: [number, Intl.RelativeTimeFormatUnit] =
    size < 60
      ? [seconds, 'second']
      : size < 3_600
        ? [seconds / 60, 'minute']
        : size < 86_400
          ? [seconds / 3_600, 'hour']
          : size < 45 * 86_400
            ? [seconds / 86_400, 'day']
            : size < 365 * 86_400
              ? [seconds / (30 * 86_400), 'month']
              : [seconds / (365 * 86_400), 'year']
  return relative.format(-Math.round(amount), unit)
}

/** A cell value as text, for tables, chart axes, tooltips and summaries. `null` and `undefined` give `''`. */
export function formatValue(value: unknown, kind: ColumnKind): string {
  if (value === null || value === undefined) return ''
  if (kind === ColumnKind.Array) return Array.isArray(value) ? value.map(String).join(', ') : String(value)
  if (kind === ColumnKind.Time) return formatTime(String(value))
  if (kind === ColumnKind.Date) return String(value)
  const number = isNumericKind(kind) ? toNumber(value) : null
  if (number === null) return String(value)
  switch (kind) {
    case ColumnKind.Tokens:
      return formatCompact(number)
    case ColumnKind.Rate:
      return formatRate(number)
    case ColumnKind.Ms:
      return formatMs(number)
    case ColumnKind.Seconds:
      return formatSeconds(number)
    case ColumnKind.Usd:
      return formatUsd(number)
    case ColumnKind.Bytes:
      return formatBytes(number)
    default:
      return formatNumber(number)
  }
}

/** The `project` filter value that selects sessions without a project. The saved queries map it to `''` (`queries/*.sql`). */
export const NO_PROJECT_VALUE = '(none)'

/**
 * The display name of a project. An empty project and {@link NO_PROJECT_VALUE} read "No project".
 * - The filter bar, the Home "By project" table and the Sessions rows use it, so the empty project has one name (audit S11).
 *
 * <agent>`gallery/format.ts` has its own `projectLabel` with the same text for the chart gallery's export data. Import this one there when that file is next changed.</agent>
 */
export const projectName = (project: unknown): string => {
  const text = project === null || project === undefined ? '' : String(project)
  return text === '' || text === NO_PROJECT_VALUE ? 'No project' : text
}

/** The first 8 characters of a long id, with an ellipsis: "3b64d766…". */
export const shortId = (id: string): string => (id.length > 13 ? `${id.slice(0, 8)}…` : id)

/** The GitHub URL of a PR reference `owner/repo#123`, or null. */
export function prUrl(reference: string): string | null {
  const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(reference)
  return match ? `https://github.com/${match[1]}/pull/${match[2]}` : null
}

/** Text on one line, cut at `max` characters with an ellipsis. */
export function oneLine(text: unknown, max = 140): string {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * A readable session title when the first prompt starts with markup (the old `displayTitle`).
 * - `<command-name>/x</command-name>…<command-args>a</command-args>` becomes `/x a`.
 * - `<local-command-caveat>`: the session holds only local commands such as `/model`. Gives "(local commands only)".
 * - Other markup, such as `<system-reminder>`: the text without the tags.
 * - Text that does not start with `<` stays as it is, so an AI title or a tool name never changes.
 */
export function displayTitle(title: string): string {
  if (!title.trimStart().startsWith('<')) return title
  if (/^\s*<local-command-caveat>/.test(title)) return '(local commands only)'
  const command = /<command-name>\s*([^<]*)<\/command-name>/.exec(title)
  if (command?.[1] !== undefined) {
    const args = /<command-args>([^<]*)/.exec(title)?.[1]?.trim()
    return `${command[1].trim()}${args ? ` ${args}` : ''}`
  }
  return (
    title
      .replace(/<[^>]*>?/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || title
  )
}

/** Result columns that can hold a first prompt. The data client passes them through {@link displayTitle}, as the old `runQuery` did. */
export const TITLE_COLUMNS: ReadonlySet<string> = new Set(['title', 'label'])
