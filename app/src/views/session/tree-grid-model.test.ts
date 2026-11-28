import { describe, expect, it } from 'vitest'
import {
  type FlattenInput,
  flattenTree,
  formatIdList,
  GridAction,
  gridKey,
  NO_FILTER,
  nodeMatches,
  overridesFromUrl,
  overridesToUrl,
  parseIdList,
  shortNodeId,
  TreeFamilies,
  TreeShow,
  TreeTypeKey,
  typeFilterKey,
  typeOptions,
} from './tree-grid-model'
import { activeTreePath, childrenOf, type TreeNode, treeFamilies, treeNodeSchema } from './tree-model'

const origin = Date.parse('2026-11-16T10:00:00.000Z')
const node = (
  session_id: string,
  tree_parent: string,
  fields: Partial<Record<keyof TreeNode, unknown>> = {},
): TreeNode =>
  treeNodeSchema.parse({
    session_id,
    tree_parent,
    node_kind: tree_parent ? 'subagent' : 'session',
    first_ts: new Date(origin).toISOString(),
    last_ts: new Date(origin + 60_000).toISOString(),
    ...fields,
  })

/**
 * root
 * ├─ a (Explore, 3 descendants: starts closed)
 * │  ├─ a1
 * │  │  └─ a11 (1 error)
 * │  └─ a2
 * ├─ b (general-purpose)
 * └─ wf_12345678-abc (Workflow run, failed agents)
 */
const root = node('root', '')
const nodes = [
  root,
  node('aaaaaaaa-1', 'root', { agent_type: 'Explore', agent_description: 'Find the reader code' }),
  node('a1', 'aaaaaaaa-1', { agent_type: 'Explore' }),
  node('a11', 'a1', { agent_type: 'Explore', tool_errors: 1, model: 'claude-fable-5-2' }),
  node('a2', 'aaaaaaaa-1', {
    agent_type: 'Explore',
    first_ts: new Date(origin + 120_000).toISOString(),
    last_ts: new Date(origin + 180_000).toISOString(),
  }),
  node('b', 'root', { agent_type: 'general-purpose' }),
  node('wf_12345678-abc', 'root', { node_kind: 'workflow', failed_agents: 2 }),
]
const children = childrenOf(nodes, root)
const families = treeFamilies(root, children)
const input = (fields: Partial<FlattenInput> = {}): FlattenInput => ({
  root,
  children,
  families,
  activePath: activeTreePath(root, children, 'root'),
  familyMode: null,
  overrides: new Map(),
  filter: NO_FILTER,
  window: null,
  ...fields,
})
const ids = (rows: { node: TreeNode }[]) => rows.map((row) => row.node.session_id)

describe('flattenTree', () => {
  it('closes a family of three or more descendants by default and keeps the top open', () => {
    const rows = flattenTree(input())
    expect(ids(rows)).toEqual(['root', 'aaaaaaaa-1', 'b', 'wf_12345678-abc'])
    expect(rows[1]).toMatchObject({
      hasKids: true,
      expanded: false,
      togglable: true,
      collapsedFamily: true,
      descendants: 3,
      depth: 1,
      posInSet: 1,
      setSize: 3,
    })
    expect(rows[0]).toMatchObject({ togglable: false, expanded: true })
  })

  it('applies overrides and the family mode', () => {
    expect(ids(flattenTree(input({ overrides: new Map([['aaaaaaaa-1', true]]) })))).toEqual([
      'root',
      'aaaaaaaa-1',
      'a1',
      'a11',
      'a2',
      'b',
      'wf_12345678-abc',
    ])
    expect(ids(flattenTree(input({ familyMode: TreeFamilies.Open })))).toHaveLength(7)
    expect(
      ids(flattenTree(input({ familyMode: TreeFamilies.Closed, overrides: new Map([['aaaaaaaa-1', true]]) }))),
    ).toEqual(['root', 'aaaaaaaa-1', 'a1', 'a2', 'b', 'wf_12345678-abc'])
  })

  it('keeps the ancestors of the open node open, and they cannot close', () => {
    const rows = flattenTree(
      input({ activePath: activeTreePath(root, children, 'a11'), overrides: new Map([['aaaaaaaa-1', false]]) }),
    )
    expect(ids(rows)).toContain('a11')
    expect(rows.find((row) => row.node.session_id === 'aaaaaaaa-1')).toMatchObject({ expanded: true, togglable: false })
  })

  it('draws guides for ancestors with later siblings', () => {
    const rows = flattenTree(input({ familyMode: TreeFamilies.Open }))
    const a11 = rows.find((row) => row.node.session_id === 'a11')
    expect(a11).toMatchObject({ depth: 3, guides: [true, true], last: true })
    const a2 = rows.find((row) => row.node.session_id === 'a2')
    expect(a2).toMatchObject({ depth: 2, guides: [true], last: true })
  })

  it('shows matches with their ancestors as context rows, opened, and not togglable', () => {
    const rows = flattenTree(input({ filter: { text: 'fable', type: '', show: null } }))
    expect(ids(rows)).toEqual(['root', 'aaaaaaaa-1', 'a1', 'a11'])
    expect(rows.map((row) => row.context)).toEqual([true, true, true, false])
    expect(rows.every((row) => !row.togglable)).toBe(true)
  })

  it('filters by status, type and the visible range', () => {
    expect(ids(flattenTree(input({ filter: { text: '', type: '', show: TreeShow.Errors } })))).toEqual([
      'root',
      'aaaaaaaa-1',
      'a1',
      'a11',
      'wf_12345678-abc',
    ])
    expect(ids(flattenTree(input({ filter: { text: '', type: TreeTypeKey.Workflow, show: null } })))).toEqual([
      'root',
      'wf_12345678-abc',
    ])
    const window = { start: origin + 90_000, end: origin + 200_000 }
    expect(ids(flattenTree(input({ filter: { text: '', type: '', show: TreeShow.InRange }, window })))).toEqual([
      'root',
      'aaaaaaaa-1',
      'a2',
    ])
  })
})

describe('the type filter', () => {
  it('keys each node and lists the options with counts', () => {
    expect(typeFilterKey(root)).toBe(TreeTypeKey.Main)
    expect(typeFilterKey(nodes[6]!)).toBe(TreeTypeKey.Workflow)
    expect(typeFilterKey(nodes[1]!)).toBe('type:Explore')
    expect(typeOptions(nodes).map((option) => `${option.label} ${option.count}`)).toEqual([
      'Main session 1',
      'Explore 4',
      'general-purpose 1',
      'Workflow runs 1',
    ])
  })

  it('needs every word of the text in one node', () => {
    expect(nodeMatches(nodes[1]!, { text: 'reader find', type: '', show: null }, null)).toBe(true)
    expect(nodeMatches(nodes[1]!, { text: 'reader missing', type: '', show: null }, null)).toBe(false)
  })
})

describe('fold overrides in the URL', () => {
  it('uses short IDs and keeps the Workflow prefix', () => {
    expect(shortNodeId('baccfd83-0a2a-4784-9cbc-ff608399de1d')).toBe('baccfd83')
    expect(shortNodeId('wf_12345678-abc')).toBe('wf_12345678')
    expect(parseIdList(' a, ,b ')).toEqual(['a', 'b'])
    expect(formatIdList(['b', 'a', 'b'])).toBe('a,b')
    expect(formatIdList([])).toBeUndefined()
  })

  it('reads and writes only the overrides that differ from the start state', () => {
    const overrides = overridesFromUrl(nodes, 'aaaaaaaa', 'b')
    expect(overrides).toEqual(
      new Map([
        ['aaaaaaaa-1', true],
        ['b', false],
      ]),
    )
    expect(
      overridesToUrl(
        new Map([
          ['aaaaaaaa-1', true],
          ['a1', true],
        ]),
        nodes,
        input(),
      ),
    ).toEqual({ open: 'aaaaaaaa', closed: undefined })
    expect(overridesToUrl(new Map([['a1', false]]), nodes, input({ familyMode: TreeFamilies.Closed }))).toEqual({
      open: undefined,
      closed: undefined,
    })
  })
})

describe('gridKey', () => {
  const rows = flattenTree(input())

  it('moves between rows and stops at the ends', () => {
    expect(gridKey(rows, 0, 'ArrowDown')).toEqual({ action: GridAction.Move, index: 1 })
    expect(gridKey(rows, 0, 'ArrowUp')).toBeNull()
    expect(gridKey(rows, 1, 'End')).toEqual({ action: GridAction.Move, index: 3 })
    expect(gridKey(rows, 3, 'PageUp')).toEqual({ action: GridAction.Move, index: 0 })
  })

  it('opens and closes a family with Right and Left, then moves to the child or the parent', () => {
    expect(gridKey(rows, 1, 'ArrowRight')).toEqual({ action: GridAction.Toggle, index: 1, expanded: true })
    const open = flattenTree(input({ overrides: new Map([['aaaaaaaa-1', true]]) }))
    expect(gridKey(open, 1, 'ArrowRight')).toEqual({ action: GridAction.Move, index: 2 })
    expect(gridKey(open, 1, 'ArrowLeft')).toEqual({ action: GridAction.Toggle, index: 1, expanded: false })
    expect(gridKey(open, 4, 'ArrowLeft')).toEqual({ action: GridAction.Move, index: 1 })
    expect(gridKey(open, 0, 'ArrowLeft')).toBeNull()
    expect(gridKey(open, 0, 'x')).toBeNull()
  })
})
