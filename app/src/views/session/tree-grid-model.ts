/**
 * @packageDocumentation The rows of the session tree drawer's treegrid (`SessionTree.tsx`): which nodes show, in which order, with which tree semantics, and how the keys move between them.
 * <agent>Pure functions only. `tree-grid-model.test.ts` covers them. The drawer keeps the fold overrides and the filter in typed search params (`search.ts`).</agent>
 */
import { parseTime } from '../../data/format'
import {
  FAMILY_COLLAPSE_FROM,
  isLinkedSession,
  isWorkflow,
  nodeName,
  type Span,
  type TreeFamily,
  type TreeNode,
  typeKey,
} from './tree-model'

/** The "Show" filter of the drawer: which rows stay. Absent: every row. */
export const TreeShow = {
  /** Rows with a tool error, or a Workflow run with a failed agent. */
  Errors: 'errors',
  /** Rows with no tool error and no failed agent. */
  Clean: 'clean',
  /** Rows whose run overlaps the visible time range. */
  InRange: 'in-range',
} as const
export type TreeShow = (typeof TreeShow)[keyof typeof TreeShow]

/** How families start when the reader has not opened or closed them (the `tfam` param). Absent: {@link FAMILY_COLLAPSE_FROM} decides. */
export const TreeFamilies = {
  /** Every family is open. */
  Open: 'open',
  /** Every family below the top is closed. The open node's ancestors stay open. */
  Closed: 'closed',
} as const
export type TreeFamilies = (typeof TreeFamilies)[keyof typeof TreeFamilies]

/** The type keys of the "Type" filter that are not agent types. An agent type has the key `type:<name>`. */
export const TreeTypeKey = {
  /** The top of the tree. */
  Main: 'main',
  /** Workflow runs. */
  Workflow: 'workflow',
  /** Sessions that T3 Code delegated or continued. */
  Linked: 'linked',
} as const
export type TreeTypeKey = (typeof TreeTypeKey)[keyof typeof TreeTypeKey]

/** The prefix of an agent type's key in the "Type" filter. */
const AGENT_TYPE_PREFIX = 'type:'

/** The "Type" filter key of a node: {@link TreeTypeKey}, or `type:` and its agent type. */
export function typeFilterKey(node: TreeNode): string {
  if (!node.tree_parent) return TreeTypeKey.Main
  if (isWorkflow(node)) return TreeTypeKey.Workflow
  if (isLinkedSession(node)) return TreeTypeKey.Linked
  return `${AGENT_TYPE_PREFIX}${typeKey(node)}`
}

/** One option of the "Type" filter, in the order of first use in the tree. */
export interface TypeOption {
  key: string
  label: string
  count: number
}

/** The "Type" options of a tree: main session, then each agent type, then Workflow runs and linked sessions. */
export function typeOptions(nodes: readonly TreeNode[]): TypeOption[] {
  const counts = new Map<string, number>()
  for (const node of nodes) counts.set(typeFilterKey(node), (counts.get(typeFilterKey(node)) ?? 0) + 1)
  const label = (key: string) =>
    key === TreeTypeKey.Main
      ? 'Main session'
      : key === TreeTypeKey.Workflow
        ? 'Workflow runs'
        : key === TreeTypeKey.Linked
          ? 'Linked sessions'
          : key.slice(AGENT_TYPE_PREFIX.length)
  const rank = (key: string) =>
    key === TreeTypeKey.Main ? 0 : key === TreeTypeKey.Workflow ? 2 : key === TreeTypeKey.Linked ? 3 : 1
  return [...counts]
    .map(([key, count]) => ({ key, label: label(key), count }))
    .sort((a, b) => rank(a.key) - rank(b.key) || b.count - a.count || a.label.localeCompare(b.label))
}

/** The drawer's row filter. Empty values filter nothing. */
export interface TreeFilter {
  /** Words that each must appear in the name, title, type, model or ID (any case). */
  text: string
  /** A key of {@link typeFilterKey}, or '' for every type. */
  type: string
  show: TreeShow | null
}

export const NO_FILTER: TreeFilter = { text: '', type: '', show: null }

/** True when the filter keeps every row. */
export const isEmptyFilter = (filter: TreeFilter): boolean => !filter.text.trim() && !filter.type && !filter.show

/** True when a node has a tool error, or a Workflow run has a failed agent. */
export const hasErrors = (node: TreeNode): boolean => node.tool_errors > 0 || node.failed_agents > 0

/** True when the node's run overlaps `window`. A node with no recorded time never does. */
export function runsIn(node: TreeNode, window: Span | null): boolean {
  if (!window) return true
  const start = parseTime(node.first_ts)
  const end = parseTime(node.last_ts)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return false
  return end === start ? start >= window.start && start <= window.end : start < window.end && end > window.start
}

/** True when the node itself passes the filter. `window` is the visible time range, for {@link TreeShow.InRange}. */
export function nodeMatches(node: TreeNode, filter: TreeFilter, window: Span | null): boolean {
  if (filter.type && typeFilterKey(node) !== filter.type) return false
  if (filter.show === TreeShow.Errors && !hasErrors(node)) return false
  if (filter.show === TreeShow.Clean && hasErrors(node)) return false
  if (filter.show === TreeShow.InRange && !runsIn(node, window)) return false
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [
    nodeName(node),
    node.title,
    node.agent_type,
    node.agent_description,
    node.model,
    node.workflow_name,
    node.session_id,
  ]
    .join(' ')
    .toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/** One row of the treegrid. */
export interface GridRow {
  node: TreeNode
  parent: TreeNode | undefined
  /** 0 for the top. `aria-level` is `depth + 1`. */
  depth: number
  hasKids: boolean
  /** True when the node's children show below it. */
  expanded: boolean
  /** False for the top, a node without children, and the ancestors of the open node: those stay open. */
  togglable: boolean
  /** All nodes below this one, at every depth. */
  descendants: number
  /** A closed family: its bar covers its children's runs. */
  collapsedFamily: boolean
  /** `aria-posinset` and `aria-setsize` among the siblings that show. */
  posInSet: number
  setSize: number
  /** True for an ancestor that the filter keeps only to show where a match is. */
  context: boolean
  /** One flag per ancestor level (1 to depth − 1): true when a guide line continues at that level, because that ancestor has a later sibling. */
  guides: boolean[]
  /** True when the node is the last of its siblings that show (the guide ends with an elbow). */
  last: boolean
}

/** What {@link flattenTree} needs. */
export interface FlattenInput {
  root: TreeNode
  children: ReadonlyMap<string, readonly TreeNode[]>
  families: ReadonlyMap<string, TreeFamily>
  /** The ancestors of the open node: they stay open. */
  activePath: ReadonlySet<string>
  /** How families start: {@link TreeFamilies}, or null for the size rule. */
  familyMode: TreeFamilies | null
  /** Families that the reader opened (true) or closed (false), over {@link familyMode}. */
  overrides: ReadonlyMap<string, boolean>
  filter: TreeFilter
  /** The visible time range, for {@link TreeShow.InRange}. */
  window: Span | null
}

/** True when the family of `node` starts open, before any override. */
export function familyStartsOpen(node: TreeNode, input: Pick<FlattenInput, 'families' | 'familyMode'>): boolean {
  if (!node.tree_parent) return true
  if (input.familyMode === TreeFamilies.Open) return true
  if (input.familyMode === TreeFamilies.Closed) return false
  return (input.families.get(node.session_id)?.descendants ?? 0) < FAMILY_COLLAPSE_FROM
}

/**
 * The rows that show, depth first.
 * - Without a filter: a closed family hides its descendants.
 * - With a filter: the matches and their ancestors show, and the ancestors open to show the matches. An ancestor that does not match itself is a context row.
 */
export function flattenTree(input: FlattenInput): GridRow[] {
  const { root, children, families, activePath, overrides, filter, window } = input
  const filtered = !isEmptyFilter(filter)
  /** With a filter: the nodes that show (matches and their ancestors), and the matches. */
  const keep = new Set<string>()
  const matched = new Set<string>()
  if (filtered) {
    const visit = (node: TreeNode): boolean => {
      let any = false
      for (const kid of children.get(node.session_id) ?? []) any = visit(kid) || any
      const self = nodeMatches(node, filter, window)
      if (self) matched.add(node.session_id)
      if (self || any || node === root) keep.add(node.session_id)
      return self || any
    }
    visit(root)
  }
  const rows: GridRow[] = []
  const walk = (
    node: TreeNode,
    parent: TreeNode | undefined,
    depth: number,
    guides: boolean[],
    posInSet: number,
    setSize: number,
  ) => {
    const kids = (children.get(node.session_id) ?? []).filter((kid) => !filtered || keep.has(kid.session_id))
    const hasKids = kids.length > 0
    const pinned = !parent || activePath.has(node.session_id)
    const expanded = !hasKids
      ? false
      : filtered
        ? true
        : pinned || (overrides.get(node.session_id) ?? familyStartsOpen(node, input))
    rows.push({
      node,
      parent,
      depth,
      hasKids,
      expanded,
      togglable: hasKids && !pinned && !filtered,
      descendants: families.get(node.session_id)?.descendants ?? 0,
      collapsedFamily: hasKids && !expanded,
      posInSet,
      setSize,
      context: filtered && !matched.has(node.session_id),
      guides,
      last: posInSet === setSize,
    })
    if (!expanded) return
    const next = depth > 0 ? [...guides, posInSet < setSize] : guides
    kids.forEach((kid, index) => walk(kid, node, depth + 1, next, index + 1, kids.length))
  }
  walk(root, undefined, 0, [], 1, 1)
  return rows
}

/** The characters of a session ID that a URL list keeps. Unique enough inside one tree. */
export const SHORT_ID_LENGTH = 8

/** The short form of an ID for a URL list. A Workflow run ID (`wf_…`) keeps its prefix. */
export const shortNodeId = (id: string): string =>
  id.slice(0, id.startsWith('wf_') ? SHORT_ID_LENGTH + 3 : SHORT_ID_LENGTH)

/** Parses a comma-separated list of short IDs. Empty items are dropped. */
export const parseIdList = (value: string | undefined): string[] =>
  value
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : []

/** Joins short IDs for the URL. Undefined for an empty list, so the param leaves the URL. */
export const formatIdList = (ids: Iterable<string>): string | undefined => {
  const list = [...new Set(ids)].sort()
  return list.length ? list.join(',') : undefined
}

/**
 * The fold overrides of the URL (`topen` and `tfold`) as a map of node ID to open.
 * - A short ID that matches no node is ignored. A short ID that matches more than one node applies to each.
 */
export function overridesFromUrl(
  nodes: readonly TreeNode[],
  open: string | undefined,
  closed: string | undefined,
): Map<string, boolean> {
  const result = new Map<string, boolean>()
  const apply = (list: string[], value: boolean) => {
    if (list.length === 0) return
    const wanted = new Set(list)
    for (const node of nodes) if (wanted.has(shortNodeId(node.session_id))) result.set(node.session_id, value)
  }
  apply(parseIdList(open), true)
  apply(parseIdList(closed), false)
  return result
}

/** The URL form of fold overrides: `topen` and `tfold`. Only overrides that differ from the start state are kept. */
export function overridesToUrl(
  overrides: ReadonlyMap<string, boolean>,
  nodes: readonly TreeNode[],
  input: Pick<FlattenInput, 'families' | 'familyMode'>,
): { open: string | undefined; closed: string | undefined } {
  const byId = new Map(nodes.map((node) => [node.session_id, node]))
  const open: string[] = []
  const closed: string[] = []
  for (const [id, value] of overrides) {
    const node = byId.get(id)
    if (!node || familyStartsOpen(node, input) === value) continue
    ;(value ? open : closed).push(shortNodeId(id))
  }
  return { open: formatIdList(open), closed: formatIdList(closed) }
}

/** What a key does in the treegrid. */
export const GridAction = {
  /** Move focus (and the selection) to `index`. */
  Move: 'move',
  /** Open or close the family of the row at `index`. */
  Toggle: 'toggle',
} as const
export type GridAction = (typeof GridAction)[keyof typeof GridAction]

/** The result of {@link gridKey}: null when the key does nothing here, so the browser keeps its default. */
export type GridKeyResult =
  | { action: typeof GridAction.Move; index: number }
  | { action: typeof GridAction.Toggle; index: number; expanded: boolean }
  | null

/** The rows that Page Up and Page Down move. */
const PAGE_ROWS = 10

/**
 * The treegrid keys (WAI-ARIA treegrid pattern, row focus):
 * - Up and Down: the previous or next row. Home and End: the first or last row. Page Up and Page Down: 10 rows.
 * - Right: open a closed family, else go to the first child. Left: close an open family, else go to the parent.
 */
export function gridKey(rows: readonly GridRow[], index: number, key: string): GridKeyResult {
  const row = rows[index]
  if (!row) return null
  const move = (to: number): GridKeyResult => {
    const next = Math.max(0, Math.min(rows.length - 1, to))
    return next === index ? null : { action: GridAction.Move, index: next }
  }
  switch (key) {
    case 'ArrowDown':
      return move(index + 1)
    case 'ArrowUp':
      return move(index - 1)
    case 'Home':
      return move(0)
    case 'End':
      return move(rows.length - 1)
    case 'PageDown':
      return move(index + PAGE_ROWS)
    case 'PageUp':
      return move(index - PAGE_ROWS)
    case 'ArrowRight':
      if (row.hasKids && !row.expanded && row.togglable) return { action: GridAction.Toggle, index, expanded: true }
      return row.hasKids && row.expanded ? move(index + 1) : null
    case 'ArrowLeft': {
      if (row.hasKids && row.expanded && row.togglable) return { action: GridAction.Toggle, index, expanded: false }
      if (!row.parent) return null
      const parentId = row.parent.session_id
      for (let at = index - 1; at >= 0; at--) if (rows[at]?.node.session_id === parentId) return move(at)
      return null
    }
    default:
      return null
  }
}
