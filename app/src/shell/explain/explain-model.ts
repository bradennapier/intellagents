import { NO_PROJECT_VALUE, oneLine, toNumber } from '../../data/format'
import { Dimension } from '../../data/metrics'
import { type FilterKey, FilterOrigin, type FilterPatch, FilterRange, type GlobalFilters } from '../filters'
import type { ExplainSlice } from './explain'

type Row = Readonly<Record<string, unknown>>

/** The `section` values of `queries/explain_slice.sql`. */
export const ExplainSection = {
  /** Every session tree of the slice, with whole-tree token totals and outlier flags. The panel ranks them. */
  Session: 'session',
  /** The top 10 tools by calls. */
  Tool: 'tool',
  /** The top 10 shell programs of Bash and Monitor calls. */
  Program: 'program',
  /** The top 10 subagent types. */
  AgentType: 'agent_type',
} as const
export type ExplainSection = (typeof ExplainSection)[keyof typeof ExplainSection]

/** How many sessions and prompts the panel lists. */
export const EXPLAIN_LIST_MAX = 10

const num = (row: Row, key: string) => toNumber(row[key]) ?? 0

/** Uncached input + cache writes + output. */
export const freshOf = (row: Row): number =>
  num(row, 'input_tokens') + num(row, 'cache_write_tokens') + num(row, 'output_tokens')

export const sectionRows = (rows: readonly Row[], section: ExplainSection): Row[] =>
  rows.filter((row) => row.section === section)

/** The trees of the slice, most fresh tokens first (the old `renderSections`, `explorer/public/explain.js`). */
export function rankTrees(rows: readonly Row[]): Row[] {
  return sectionRows(rows, ExplainSection.Session).sort((a, b) => freshOf(b) - freshOf(a))
}

export interface PromptGroup {
  /** The first prompt on one line, cut at 90 characters. */
  text: string
  trees: number
  fresh: number
  cacheReads: number
}

export const NO_PROMPT = '(no prompt)'

/** Trees grouped by their first prompt: most trees first, then most fresh tokens. */
export function groupPrompts(trees: readonly Row[], max = EXPLAIN_LIST_MAX): PromptGroup[] {
  const groups = new Map<string, PromptGroup>()
  for (const tree of trees) {
    const text = oneLine(tree.label || NO_PROMPT, 90)
    const group = groups.get(text) ?? { text, trees: 0, fresh: 0, cacheReads: 0 }
    group.trees += 1
    group.fresh += freshOf(tree)
    group.cacheReads += num(tree, 'cache_read_tokens')
    groups.set(text, group)
  }
  return [...groups.values()].sort((a, b) => b.trees - a.trees || b.fresh - a.fresh).slice(0, max)
}

/** The search text for a prompt group: without the ellipsis, at most 60 characters. */
export const promptQuery = (text: string): string => text.replace(/…$/, '').slice(0, 60)

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A custom range from local midnight of the `YYYY-MM-DD` day to local midnight `days` later, or null when the text is not a real date.
 * - The days are added with `Date.UTC` on the date text, so a clock change does not move the date.
 * - `from` and `to` have no zone. The browser reads them in its own time zone (`effectiveFilters` in `shell/filters.ts`), as it reads the filter bar's own values.
 */
function dateRange(text: string, days: number): FilterPatch | null {
  const match = DATE_TEXT.exec(text)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  if (new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10) !== text) return null
  const end = new Date(Date.UTC(year, month, day + days)).toISOString().slice(0, 10)
  return { range: FilterRange.Custom, from: `${text}T00:00`, to: `${end}T00:00` }
}

function slicePatch({ dim, value }: ExplainSlice): FilterPatch | null {
  switch (dim) {
    case Dimension.Project:
      return { project: value === '' ? NO_PROJECT_VALUE : value }
    case Dimension.Model:
    case Dimension.Harness:
    case Dimension.Host:
    case Dimension.Client:
    case Dimension.Ticket: {
      if (value === '') return null
      const patch: FilterPatch = {}
      patch[dim] = value
      return patch
    }
    case Dimension.Origin:
      if (value === FilterOrigin.Automated) return { origin: FilterOrigin.Automated }
      return value === FilterOrigin.Interactive ? { origin: undefined } : null
    case Dimension.Day:
      return dateRange(value, 1)
    case Dimension.Week:
      return dateRange(value, 7)
    default:
      return null
  }
}

/** The URL value of a filter key. An explicit `origin=interactive` reads as absent, because both mean interactive. */
const currentValue = (filters: GlobalFilters, key: FilterKey): string | undefined =>
  key === 'origin' && filters.origin === FilterOrigin.Interactive ? undefined : filters[key]

/**
 * The filter change that narrows every page to the slice, for the "Show only this …" button of the "why" panel.
 * - Null for a dimension with no filter key (tool, program, subagent type, branch and others), for an empty or invalid value, and for a patch that the current filters already hold.
 * - The empty project becomes {@link NO_PROJECT_VALUE}. An `interactive` origin removes the `origin` key, because the filter bar writes interactive as no key.
 * - A day or a week becomes a custom range. See {@link dateRange}.
 */
export function sliceFilter(slice: ExplainSlice, filters: GlobalFilters): FilterPatch | null {
  const patch = slicePatch(slice)
  if (!patch) return null
  const same = Object.entries(patch).every(([key, value]) => currentValue(filters, key as FilterKey) === value)
  return same ? null : patch
}
