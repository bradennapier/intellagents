import { oneLine, toNumber } from '../../data/format'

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
