import type { TreeRow } from '../data'
import { projectLabel, sum } from '../format'
import { Origin } from '../search'

export const ORIGIN_OPTIONS = [
  { value: Origin.interactive, label: 'Interactive' },
  { value: Origin.automated, label: 'Automated' },
  { value: Origin.all, label: 'All' },
] as const

/** Adjective for a takeaway sentence: "interactive session trees". Empty for both origins. */
export function originNoun(origin: Origin): string {
  if (origin === Origin.interactive) return 'interactive'
  if (origin === Origin.automated) return 'automated'
  return ''
}

/** "380 interactive session trees", or "724 session trees" for both origins. */
export const treesPhrase = (count: string, origin: Origin): string =>
  [count, originNoun(origin), 'session trees'].filter(Boolean).join(' ')

/** Label of the group that collects every project outside the top N. */
export const OTHER_PROJECTS = 'Other projects'

export interface ProjectGroups {
  /** Top project labels by cache reads, then {@link OTHER_PROJECTS}. */
  domain: readonly string[]
  groupOf: (project: string) => string
}

/**
 * Top `count` projects by cache reads over every tree and both origins.
 * - The ranking ignores the origin filter, so a project keeps its color and its row when the filter changes.
 */
export function projectGroups(trees: readonly TreeRow[], count: number): ProjectGroups {
  const totals = new Map<string, number>()
  for (const tree of trees) totals.set(tree.project, (totals.get(tree.project) ?? 0) + tree.cache_read)
  const top = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([project]) => project)
  const labels = new Set(top)
  return {
    domain: [...top.map(projectLabel), OTHER_PROJECTS],
    groupOf: (project) => (labels.has(project) ? projectLabel(project) : OTHER_PROJECTS),
  }
}

export const cacheReadTotal = (trees: readonly TreeRow[]): number => sum(trees.map((tree) => tree.cache_read))
