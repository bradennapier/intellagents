import { SITE_ORIGIN } from '../site-origin'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
const percentWhole = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
const weekFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** "1.2B" style. Use for axis ticks and short labels. */
export const formatCompact = (value: number): string => compact.format(value)
/** "12,345" style. Use for exact values in tooltips and tables. */
export const formatCount = (value: number): string => whole.format(value)
/** Token amount with its unit: "1.2B tokens". */
export const formatTokens = (value: number): string => `${formatCompact(value)} tokens`
/** Fraction 0..1 as "97.5%". A share above 0 that rounds to 0 reads "under 0.1%". */
export const formatPercent = (fraction: number): string =>
  fraction > 0 && fraction < 0.0005 ? 'under 0.1%' : percentFormat.format(fraction)
/** Fraction 0..1 as "97%". */
export const formatPercentWhole = (fraction: number): string => percentWhole.format(fraction)

/** A Monday date string ("2026-08-17") as "Aug 17". */
export function formatWeek(week: string): string {
  return weekFormat.format(new Date(`${week}T00:00:00Z`))
}

const DURATION_UNITS = [
  { seconds: 86_400, single: 'day', plural: 'days' },
  { seconds: 3_600, single: 'h', plural: 'h' },
  { seconds: 60, single: 'min', plural: 'min' },
  { seconds: 1, single: 's', plural: 's' },
] as const

/** Seconds as the largest unit that keeps the number at 1 or more: "45 s", "5 min", "1.5 h", "2 days". */
export function formatDuration(seconds: number): string {
  const unit = DURATION_UNITS.find((candidate) => seconds >= candidate.seconds) ?? DURATION_UNITS[3]
  const amount = seconds / unit.seconds
  const rounded = amount >= 10 ? Math.round(amount) : Math.round(amount * 10) / 10
  return `${rounded} ${rounded === 1 ? unit.single : unit.plural}`
}

/** Model family. Each family has one hue in every chart (see `familyColor` in palette.ts). */
export const ModelFamily = {
  opus: 'opus',
  gpt: 'gpt',
  fable: 'fable',
  sonnet: 'sonnet',
  haiku: 'haiku',
  other: 'other',
} as const
export type ModelFamily = (typeof ModelFamily)[keyof typeof ModelFamily]

const FAMILY_NAMES: Record<ModelFamily, string> = {
  opus: 'Opus',
  gpt: 'GPT',
  fable: 'Fable',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  other: 'Other models',
}

export const familyName = (family: ModelFamily): string => FAMILY_NAMES[family]

/** Strips a router vendor prefix such as `anthropic/` or `z-ai/`. */
const bareModel = (model: string): string => model.slice(model.lastIndexOf('/') + 1)

export function modelFamily(model: string): ModelFamily {
  const bare = bareModel(model)
  const claude = /^claude-(opus|sonnet|haiku|fable)\b/.exec(bare)
  if (claude?.[1]) return Object.values(ModelFamily).find((family) => family === claude[1]) ?? ModelFamily.other
  if (bare.startsWith('gpt-')) return ModelFamily.gpt
  return ModelFamily.other
}

const titleCase = (word: string): string => (word ? word[0]?.toUpperCase() + word.slice(1) : word)

/**
 * Display name of a model id.
 * - `claude-opus-5-5` → "Opus 5.5", `claude-haiku-4-5-20251001` → "Haiku 4.5"
 * - `gpt-5.6-sol` → "GPT-5.6 Sol"
 * - Anything else → its words in title case, without a vendor prefix.
 */
export function modelLabel(model: string): string {
  if (model === '<synthetic>') return 'Synthetic message'
  const bare = bareModel(model)
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d))?(?:-\d{8})?$/.exec(bare)
  if (claude?.[1] && claude[2]) return `${titleCase(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/.exec(bare)
  if (gpt?.[1]) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split('-').map(titleCase).join(' ')}` : ''}`
  return bare.split(/[-_]/).map(titleCase).join(' ')
}

/** Version number for ordering inside a family: "claude-opus-5-5" → 5.5. Unknown → 0. */
export function modelVersion(model: string): number {
  const label = modelLabel(model)
  const match = /(\d+(?:\.\d+)?)/.exec(label)
  return match?.[1] ? Number(match[1]) : 0
}

export const Harness = {
  claude_code: 'claude-code',
  codex: 'codex',
  /** Google Antigravity (agy): its transcripts, from the CLI and from T3 Code (bin/idb ANTIGRAVITY). */
  antigravity: 'antigravity',
  /**
   * The Pi coding agent (pi.dev): its sessions, from the terminal and from T3 Code (bin/idb PI).
   * - One Pi session can use models of many vendors (OpenRouter, Anthropic, OpenAI and others), so its mark is the vendor of the
   *   model (`HarnessMark` in shell/agents/AgentMarks.tsx).
   */
  pi: 'pi',
} as const
export type Harness = (typeof Harness)[keyof typeof Harness]

export function harnessLabel(harness: string): string {
  if (harness === Harness.claude_code) return 'Claude Code'
  if (harness === Harness.codex) return 'Codex'
  if (harness === Harness.antigravity) return 'Antigravity'
  if (harness === Harness.pi) return 'Pi'
  return harness
}

/** Project name for display. The chart queries give an empty string when a session has no project. */
export const projectLabel = (project: string): string => (project === '' ? 'No project' : project)

/** Link that opens the session in the current explorer. */
export const sessionUrl = (sessionId: string): string => `${SITE_ORIGIN}/#/session/${encodeURIComponent(sessionId)}`

/** Title when a first prompt holds only wrapper tags. */
export const UNTITLED = 'Untitled session'

/**
 * First prompt of a session as a readable title.
 * - Removes Claude Code wrapper tags (`<local-command-caveat>`, `<command-message>`, …) and their bodies where the body is boilerplate.
 * - The chart queries cut prompts at 160 or 300 characters, so a wrapper can lack its closing tag.
 */
export function cleanTitle(title: string, maxLength = 90): string {
  const text = title
    .replace(/<local-command-caveat>[\s\S]*?(<\/local-command-caveat>|$)/g, ' ')
    .replace(/<command-message>[\s\S]*?(<\/command-message>|$)/g, ' ')
    .replace(/<\/?[a-z-]+>/g, ' ')
    .replace(/<[a-z-]*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text === '') return UNTITLED
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text
}

/** Weekday names for `toDayOfWeek` values 1 (Monday) to 7 (Sunday). */
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** Hour 0..23 as "9 AM", "12 PM". */
export function formatHour(hour: number): string {
  const suffix = hour < 12 ? 'AM' : 'PM'
  const value = hour % 12 === 0 ? 12 : hour % 12
  return `${value} ${suffix}`
}

/** Median of a non-empty sorted array. */
export function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return Number.NaN
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? (sorted[middle] ?? Number.NaN) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** Quantile with linear interpolation of a sorted array, q in 0..1. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN
  const position = (sorted.length - 1) * q
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const a = sorted[lower] ?? Number.NaN
  const b = sorted[upper] ?? Number.NaN
  return a + (b - a) * (position - lower)
}

export const sum = (values: Iterable<number>): number => {
  let total = 0
  for (const value of values) total += value
  return total
}
