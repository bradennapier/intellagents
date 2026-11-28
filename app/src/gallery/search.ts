import type { SearchSchemaInput } from '@tanstack/react-router'

/**
 * Session origin for the cost charts. Values match `idb.sessions.origin`.
 * The gallery reads and writes the GLOBAL `origin` filter (`src/shell/filters.ts` `FilterOrigin`, same strings); it is no longer a gallery search key.
 */
export const Origin = {
  /** Sessions that a person started and typed into. The default view. */
  interactive: 'interactive',
  /** Sessions that a script, a hook, or a scheduler started. */
  automated: 'automated',
  /** Both origins together. */
  all: 'all',
} as const
export type Origin = (typeof Origin)[keyof typeof Origin]

/** Value that colors the work-time heatmap. */
export const HeatMetric = {
  /** Model requests in the hour. */
  requests: 'requests',
  /** Output tokens in the hour. */
  output: 'output',
  /** Distinct session trees that made a request in the hour. */
  sessions: 'sessions',
} as const
export type HeatMetric = (typeof HeatMetric)[keyof typeof HeatMetric]

/** Value that sizes the model-mix bars. */
export const ModelMetric = {
  /** Model requests. */
  requests: 'requests',
  /** Output tokens. */
  output: 'output',
  /** Cache-read tokens. */
  cache_read: 'cache_read',
} as const
export type ModelMetric = (typeof ModelMetric)[keyof typeof ModelMetric]

/** Scale of the tool-mix areas. */
export const ToolView = {
  /** Each week sums to 100%. */
  share: 'share',
  /** Tool calls per week. */
  calls: 'calls',
} as const
export type ToolView = (typeof ToolView)[keyof typeof ToolView]

/** The failure groups of the shell failures card, in control order. `All` shows every group. */
export const FailureGroup = {
  All: 'All',
  NotErrors: 'Not real errors',
  Codex: 'Codex',
  Claude: 'Claude errors',
} as const
export type FailureGroup = (typeof FailureGroup)[keyof typeof FailureGroup]

/** Typed search params of the gallery route. Each toggle on the page writes one of these. `origin` is the global filter, not a gallery key. */
export interface GallerySearch {
  heat: HeatMetric
  models: ModelMetric
  tools: ToolView
  /** Root session id of the subagent tree to show. Absent: the largest tree. */
  tree?: string
  /** Shell failures card: the failure group. Absent: all groups. */
  fail_group?: FailureGroup
  /** Shell failures card: the cause. Absent or unknown in the data: the first cause of the group. */
  fail_cause?: string
  /** Shell failures card: the command (`<group>:<head>`). Absent or unknown: the command with the most failures. */
  fail_cmd?: string
}

/** A change to the gallery search: each key is a new value, or `undefined` to remove the key from the URL. */
export type GallerySearchPatch = { [Key in keyof GallerySearch]?: GallerySearch[Key] | undefined }

function pick<T extends string>(options: Readonly<Record<string, T>>, value: unknown, fallback: T): T {
  return Object.values(options).find((option) => option === value) ?? fallback
}

/** Toggle values of a fresh visit. The route strips them from the URL (`stripSearchParams` in `src/router.tsx`). */
export const GALLERY_SEARCH_DEFAULTS = {
  heat: HeatMetric.requests,
  models: ModelMetric.requests,
  tools: ToolView.share,
} as const satisfies Omit<GallerySearch, 'tree'>

/**
 * `validateSearch` for the gallery route: unknown or missing values fall back to the defaults.
 * The input type is the raw search (`SearchSchemaInput`), so a `<Link to="/charts">` needs no search object.
 */
export function validateGallerySearch(raw: Record<string, unknown> & SearchSchemaInput): GallerySearch {
  const search: GallerySearch = {
    heat: pick(HeatMetric, raw.heat, GALLERY_SEARCH_DEFAULTS.heat),
    models: pick(ModelMetric, raw.models, GALLERY_SEARCH_DEFAULTS.models),
    tools: pick(ToolView, raw.tools, GALLERY_SEARCH_DEFAULTS.tools),
  }
  if (typeof raw.tree === 'string' && raw.tree.length > 0) search.tree = raw.tree
  const group = Object.values(FailureGroup).find((option) => option === raw.fail_group)
  if (group && group !== FailureGroup.All) search.fail_group = group
  if (typeof raw.fail_cause === 'string' && raw.fail_cause.length > 0) search.fail_cause = raw.fail_cause
  if (typeof raw.fail_cmd === 'string' && raw.fail_cmd.length > 0) search.fail_cmd = raw.fail_cmd
  return search
}
