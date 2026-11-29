import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AGENT_TYPE_COLORS,
  agentTypeColor,
  activeTreePath,
  axisTicks,
  barPosition,
  childrenOf,
  ColoredAgentType,
  countsLabel,
  errorCountText,
  isLinkedSession,
  isWorkflow,
  LinkKind,
  LinkSource,
  lineage,
  MAIN_SESSION_COLOR,
  modelChip,
  nodeColor,
  nodeCounts,
  NodeKind,
  nodeName,
  nodeSearch,
  nodeTitle,
  OTHER_TYPE_COLOR,
  longestNodeId,
  peakConcurrency,
  traceTotals,
  providerChip,
  RunStatus,
  spawnMap,
  threadMap,
  TickAlign,
  type TreeNode,
  treeNodeSchema,
  treeOrder,
  treeFamilies,
  treeSpan,
  typeLegend,
  WORKFLOW_COLOR,
  workflowRunSchema,
} from './tree-model'
import { spawnSummary } from './LineageLine'

const node = (fields: Partial<Record<keyof TreeNode, unknown>>): TreeNode =>
  treeNodeSchema.parse({ session_id: 's', ...fields })

describe('tree timeline bars', () => {
  const root = node({ session_id: 'root', first_ts: '2026-11-16 10:00:00', last_ts: '2026-11-16 11:40:00' })
  const early = node({
    session_id: 'a',
    tree_parent: 'root',
    first_ts: '2026-11-16 10:10:00',
    last_ts: '2026-11-16 10:35:00',
  })
  const late = node({
    session_id: 'b',
    tree_parent: 'root',
    first_ts: '2026-11-16 11:30:00',
    last_ts: '2026-11-16 11:50:00',
  })

  it('spans from the earliest start to the latest activity of the tree', () => {
    expect(treeSpan([root, early, late])).toEqual({
      start: Date.parse('2026-11-16T10:00:00Z'),
      end: Date.parse('2026-11-16T11:50:00Z'),
    })
  })

  it('places a bar by start time and sizes it by duration', () => {
    const span = treeSpan([root, early, late])
    expect(barPosition(root, span)).toEqual({ left: 0, width: (100 / 110) * 100 })
    const bar = barPosition(early, span)
    expect(bar?.left).toBeCloseTo((10 / 110) * 100)
    expect(bar?.width).toBeCloseTo((25 / 110) * 100)
    const last = barPosition(late, span)
    expect((last?.left ?? 0) + (last?.width ?? 0)).toBeCloseTo(100)
  })

  it('gives a node with no duration a zero width, and a tree with no span the full row', () => {
    const instant = node({ first_ts: '2026-11-16 10:00:00', last_ts: '2026-11-16 10:00:00' })
    expect(barPosition(instant, treeSpan([root, instant]))).toEqual({ left: 0, width: 0 })
    expect(barPosition(instant, treeSpan([instant]))).toEqual({ left: 0, width: 100 })
  })

  it('draws no bar when a time is missing', () => {
    const blank = node({ first_ts: '', last_ts: '' })
    expect(treeSpan([blank])).toBeNull()
    expect(barPosition(blank, treeSpan([root]))).toBeNull()
  })
})

describe('tree model chip', () => {
  const parent = node({ model: 'claude-opus-5-5' })

  it('shows the model only when it differs from the parent', () => {
    expect(modelChip(node({ model: 'claude-opus-5-5' }), parent)).toBeNull()
    expect(modelChip(node({ model: 'claude-haiku-5-5' }), parent)).toBe('claude-haiku-5-5')
  })

  it('shows the main session model, and nothing without a model', () => {
    expect(modelChip(parent, undefined)).toBe('claude-opus-5-5')
    expect(modelChip(node({ model: '' }), parent)).toBeNull()
  })
})

describe('trace peak concurrency', () => {
  const root = node({ session_id: 'root', first_ts: '2026-11-16 10:00:00', last_ts: '2026-11-16 12:00:00' })
  const sub = (id: string, first: string, last: string, fields: Partial<Record<keyof TreeNode, unknown>> = {}) =>
    node({
      session_id: id,
      tree_parent: 'root',
      first_ts: `2026-11-16 ${first}`,
      last_ts: `2026-11-16 ${last}`,
      ...fields,
    })

  it('counts the most subagents that overlap, and never the main session', () => {
    const nodes = [
      root,
      sub('a', '10:00:00', '10:30:00'),
      sub('b', '10:10:00', '10:20:00'),
      sub('c', '10:15:00', '10:40:00'),
      sub('d', '11:00:00', '11:10:00'),
    ]
    expect(peakConcurrency(nodes)).toBe(3)
    expect(peakConcurrency([root])).toBe(0)
  })

  it('does not count a run that starts when another ends as an overlap', () => {
    expect(peakConcurrency([root, sub('a', '10:00:00', '10:10:00'), sub('b', '10:10:00', '10:20:00')])).toBe(1)
  })

  it('counts a run with no duration once, and skips a run with a missing time', () => {
    expect(peakConcurrency([root, sub('a', '10:00:00', '10:00:00')])).toBe(1)
    expect(
      peakConcurrency([
        root,
        sub('a', '10:00:00', '10:30:00'),
        node({ session_id: 'x', tree_parent: 'root', first_ts: '', last_ts: '' }),
      ]),
    ).toBe(1)
  })
})

describe('trace totals and the longest node', () => {
  const root = node({
    session_id: 'root',
    first_ts: '2026-11-16 10:00:00',
    last_ts: '2026-11-16 12:00:00',
    tool_calls: 10,
    fresh_tokens: 1000,
    tool_errors: 1,
  })
  const sub = (id: string, first: string, last: string, fields: Partial<Record<keyof TreeNode, unknown>> = {}) =>
    node({
      session_id: id,
      tree_parent: 'root',
      first_ts: `2026-11-16 ${first}`,
      last_ts: `2026-11-16 ${last}`,
      ...fields,
    })

  it('sums the tool calls, the fresh tokens, the cache reads and the errors of every node, with the failed agents of a workflow run', () => {
    const nodes = [
      root,
      sub('a', '10:00:00', '10:30:00', { tool_calls: 5, fresh_tokens: 200, cache_read_tokens: 7000, tool_errors: 2 }),
      sub('w', '10:10:00', '10:20:00', { failed_agents: 3 }),
    ]
    expect(traceTotals(nodes)).toEqual({
      nodes: 3,
      toolCalls: 15,
      freshTokens: 1200,
      cacheReadTokens: 7000,
      errors: 6,
    })
    expect(traceTotals([])).toEqual({ nodes: 0, toolCalls: 0, freshTokens: 0, cacheReadTokens: 0, errors: 0 })
  })

  it('names the node below the top that ran the longest, and never the main session', () => {
    expect(longestNodeId([root, sub('a', '10:00:00', '10:30:00'), sub('b', '10:10:00', '10:20:00')])).toBe('a')
  })

  it('names no node when fewer than 2 nodes below the top have a duration', () => {
    expect(longestNodeId([root])).toBeNull()
    expect(longestNodeId([root, sub('a', '10:00:00', '10:30:00')])).toBeNull()
    expect(longestNodeId([root, sub('a', '10:00:00', '10:30:00'), sub('b', '10:10:00', '10:10:00')])).toBeNull()
  })
})

describe('trace time axis', () => {
  it('picks the smallest round step with at most six intervals', () => {
    const axis = axisTicks(60 * 60_000)
    expect(axis.ticks.map((tick) => tick.seconds)).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600])
    expect(axis.step).toBeCloseTo((600 / 3600) * 100)
    expect(axis.ticks.at(-1)?.at).toBeCloseTo(100)
  })

  it('ends before the span end when the span is not a whole number of steps', () => {
    const axis = axisTicks(95 * 60_000)
    expect(axis.ticks.map((tick) => tick.seconds)).toEqual([0, 1200, 2400, 3600, 4800])
    expect(axis.ticks.every((tick) => tick.at <= 100)).toBe(true)
  })

  it('aligns the first label at its line, the labels near the end before their line, and the others centered', () => {
    const aligns = axisTicks(60 * 60_000).ticks.map((tick) => tick.align)
    expect(aligns[0]).toBe(TickAlign.Start)
    expect(aligns.at(-1)).toBe(TickAlign.End)
    expect(aligns.slice(1, -1).every((align) => align === TickAlign.Center)).toBe(true)
  })

  it('has one tick at 0 for an empty span', () => {
    expect(axisTicks(0)).toEqual({ ticks: [{ seconds: 0, at: 0, align: TickAlign.Start }], step: 100 })
  })
})

describe('agent type colors', () => {
  const root = node({ session_id: 'root', first_ts: '2026-11-16 10:00:00', last_ts: '2026-11-16 12:00:00' })
  const sub = (id: string, type: string) =>
    node({
      session_id: id,
      tree_parent: 'root',
      agent_type: type,
      first_ts: '2026-11-16 10:10:00',
      last_ts: '2026-11-16 11:00:00',
    })

  it('gives each common type its fixed slot color and every other type the shared gray', () => {
    expect(agentTypeColor(ColoredAgentType.GeneralPurpose)).toBe(AGENT_TYPE_COLORS[0])
    expect(agentTypeColor(ColoredAgentType.Guide)).toBe(AGENT_TYPE_COLORS[5])
    expect(agentTypeColor('advisor3-facts')).toBe(OTHER_TYPE_COLOR)
  })

  it('uses only color tokens that session.css defines', () => {
    const css = readFileSync(new URL('./session.css', import.meta.url), 'utf8')
    for (const color of [...AGENT_TYPE_COLORS, OTHER_TYPE_COLOR, WORKFLOW_COLOR]) {
      const token = /var\((--[\w-]+)\)/.exec(color)?.[1]
      expect(token, color).toBeDefined()
      expect(css, `${token} is defined`).toMatch(new RegExp(`${token}:`))
    }
  })

  it('colors the main session with the accent, and a subagent without a type gray', () => {
    expect(nodeColor(root)).toBe(MAIN_SESSION_COLOR)
    expect(nodeColor(sub('x', ''))).toBe(OTHER_TYPE_COLOR)
    expect(nodeColor(sub('e', ColoredAgentType.Explore))).toBe(AGENT_TYPE_COLORS[1])
  })

  it('lists the colored types of a tree in slot order and folds the rest into one gray entry', () => {
    const legend = typeLegend([
      root,
      sub('a', ColoredAgentType.Explore),
      sub('b', 'review-ux'),
      sub('c', ColoredAgentType.GeneralPurpose),
      sub('d', ColoredAgentType.Explore),
      sub('e', 'advisor-facts'),
      sub('f', 'review-ux'),
    ])
    expect(legend.swatches).toEqual([
      { type: ColoredAgentType.GeneralPurpose, slot: 0, nodes: 1 },
      { type: ColoredAgentType.Explore, slot: 1, nodes: 2 },
    ])
    expect(legend.other).toEqual({ types: 2, nodes: 3 })
  })
})

describe('tree order', () => {
  it('numbers the nodes depth first, so a nested subagent follows its parent', () => {
    const root = node({ session_id: 'root' })
    const a = node({ session_id: 'a', tree_parent: 'root' })
    const b = node({ session_id: 'b', tree_parent: 'root' })
    const nested = node({ session_id: 'n', tree_parent: 'a' })
    const order = treeOrder(root, childrenOf([root, a, b, nested], root))
    expect([...order]).toEqual([
      ['root', 0],
      ['a', 1],
      ['n', 2],
      ['b', 3],
    ])
  })
})

describe('collapsed session families', () => {
  const root = node({ session_id: 'root', first_ts: '2026-11-16 10:00:00', last_ts: '2026-11-16 11:00:00' })
  const parent = node({
    session_id: 'parent',
    tree_parent: 'root',
    first_ts: '2026-11-16 10:10:00',
    last_ts: '2026-11-16 10:15:00',
  })
  const nested = node({
    session_id: 'nested',
    tree_parent: 'parent',
    first_ts: '2026-11-16 10:12:00',
    last_ts: '2026-11-16 10:20:00',
  })
  const late = node({
    session_id: 'late',
    tree_parent: 'nested',
    first_ts: '2026-11-16 10:40:00',
    last_ts: '2026-11-16 10:50:00',
  })
  const missing = node({ session_id: 'missing', tree_parent: 'parent' })
  const nodes = [root, parent, nested, late, missing]
  const children = childrenOf(nodes, root)

  it('counts all descendants and includes their complete time range', () => {
    const family = treeFamilies(root, children).get('parent')
    expect(family?.descendants).toBe(3)
    expect(family?.span).toEqual({ start: Date.parse('2026-11-16T10:10:00Z'), end: Date.parse('2026-11-16T10:50:00Z') })
    expect(treeFamilies(root, children).get('root')?.descendants).toBe(4)
  })

  it('merges overlapping activity but preserves gaps between runs', () => {
    expect(treeFamilies(root, children).get('parent')?.intervals).toEqual([
      { start: Date.parse('2026-11-16T10:10:00Z'), end: Date.parse('2026-11-16T10:20:00Z') },
      { start: Date.parse('2026-11-16T10:40:00Z'), end: Date.parse('2026-11-16T10:50:00Z') },
    ])
  })

  it('keeps children without times in the count without making a false bar', () => {
    expect(treeFamilies(root, children).get('missing')).toEqual({
      descendants: 0,
      intervals: [],
      span: null,
      descendantToolErrors: 0,
      descendantFailedAgents: 0,
    })
  })

  it('adds up the errors of every descendant, also below a nested family, without the errors of the node itself', () => {
    const top = node({ session_id: 'top', tool_errors: 9 })
    const lead = node({ session_id: 'lead', tree_parent: 'top', tool_errors: 2 })
    const kids = [4, 3, 3].map((errors, index) =>
      node({ session_id: `kid${index}`, tree_parent: 'lead', tool_errors: errors }),
    )
    const grandchild = node({ session_id: 'grand', tree_parent: 'kid0', tool_errors: 5 })
    const run = node({ session_id: 'wf_1', tree_parent: 'kid1', node_kind: NodeKind.Workflow, failed_agents: 2 })
    const all = [top, lead, ...kids, grandchild, run]
    const families = treeFamilies(top, childrenOf(all, top))
    expect(families.get('lead')).toMatchObject({
      descendants: 5,
      descendantToolErrors: 4 + 3 + 3 + 5,
      descendantFailedAgents: 2,
    })
    expect(families.get('kid0')).toMatchObject({ descendantToolErrors: 5, descendantFailedAgents: 0 })
    expect(families.get('top')).toMatchObject({ descendantToolErrors: 2 + 15, descendantFailedAgents: 2 })
  })

  it('finds the whole active path and handles a missing parent using the drawn tree', () => {
    expect([...activeTreePath(root, children, 'late')]).toEqual(['nested', 'parent', 'root'])
    expect([
      ...activeTreePath(root, childrenOf([root, node({ session_id: 'orphan', tree_parent: 'gone' })], root), 'orphan'),
    ]).toEqual(['root'])
    expect([...activeTreePath(root, children, 'root')]).toEqual([])
  })
})

describe(errorCountText.name, () => {
  it('names each unit of a summed error count, and nothing for none', () => {
    expect(errorCountText(3, 0)).toBe('3 tool errors')
    expect(errorCountText(0, 1)).toBe('1 failed agent')
    expect(errorCountText(1, 2)).toBe('1 tool error and 2 failed agents')
    expect(errorCountText(0, 0)).toBe('')
  })
})

describe('node links', () => {
  it('omits node for the default node, so its link equals the page address', () => {
    expect(nodeSearch('root', 'root')).toEqual({})
    expect(nodeSearch('child', 'root')).toEqual({ node: 'child' })
  })
})

describe('workflow runs and linked sessions (spec unified-explorer U15)', () => {
  const root = node({ session_id: 'root', harness: 'claude-code' })
  const run = node({
    session_id: 'wf_b016aae2-f9a',
    tree_parent: 'root',
    node_kind: NodeKind.Workflow,
    agent_type: 'workflow',
    agent_description: 'Build milestone M2',
    workflow_name: 'shop-build-m2',
    harness: 'claude-code',
    agents: 7,
  })
  const delegated = node({
    session_id: 'codex-kid',
    tree_parent: 'root',
    node_kind: NodeKind.Session,
    link_kind: LinkKind.Delegated,
    title: 'Review the parser',
    harness: 'codex',
  })
  const continued = node({
    session_id: 'codex-cont',
    tree_parent: 'root',
    node_kind: NodeKind.Session,
    link_kind: LinkKind.Continuation,
    harness: 'codex',
  })
  const sub = node({
    session_id: 'a1',
    tree_parent: 'root',
    node_kind: NodeKind.Subagent,
    agent_type: 'Explore',
    harness: 'claude-code',
  })

  it('names a run by its summary, then its script name, and a linked session by its title', () => {
    expect([nodeName(run), nodeTitle(run)]).toEqual(['Build milestone M2', 'Workflow run'])
    expect(nodeName({ ...run, agent_description: '' })).toBe('shop-build-m2')
    expect([nodeName(delegated), nodeTitle(delegated)]).toEqual(['Review the parser', 'Delegated session'])
    expect([nodeName(continued), nodeTitle(continued)]).toEqual(['Continued session', 'Continued session'])
    expect(
      nodeTitle(
        node({
          session_id: 'wa1',
          tree_parent: 'wf_b016aae2-f9a',
          node_kind: NodeKind.WorkflowAgent,
          agent_type: 'workflow-subagent',
        }),
      ),
    ).toBe('Workflow agent')
    expect([isWorkflow(run), isLinkedSession(delegated), isLinkedSession(root), isLinkedSession(sub)]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })

  it('shows a provider badge only when the provider differs from the parent', () => {
    expect([providerChip(delegated, root), providerChip(sub, root), providerChip(root, undefined)]).toEqual([
      'Codex',
      null,
      null,
    ])
    expect(providerChip(node({ harness: 'gemini' }), root)).toBe('gemini')
  })

  it('gives runs their own color and legend count, out of the agent types', () => {
    expect(nodeColor(run)).toBe(WORKFLOW_COLOR)
    const legend = typeLegend([root, run, sub, delegated])
    expect(legend.workflows).toBe(1)
    expect(legend.swatches.map((swatch) => swatch.type)).toEqual([ColoredAgentType.Explore])
  })

  it('reads an unknown run status as open', () => {
    const parse = (status: string) => workflowRunSchema.parse({ session_id: 'a', status }).status
    expect([parse(RunStatus.Done), parse(RunStatus.Failed), parse('later-status')]).toEqual([
      RunStatus.Done,
      RunStatus.Failed,
      RunStatus.Open,
    ])
  })
})

describe('lineage line (spec unified-explorer U15)', () => {
  const root = node({ session_id: 'root', harness: 'claude-code' })
  const sub = node({
    session_id: 'sub',
    tree_parent: 'root',
    node_kind: NodeKind.Subagent,
    link_kind: LinkKind.Subagent,
    link_source: LinkSource.ClaudeCode,
    agent_description: 'Map the data model',
    spawn_tool_call_id: 'toolu_1',
    harness: 'claude-code',
  })
  const nested = node({
    session_id: 'nested',
    tree_parent: 'sub',
    node_kind: NodeKind.Subagent,
    link_kind: LinkKind.Subagent,
    link_source: LinkSource.ClaudeCode,
    spawn_tool_call_id: 'toolu_2',
    harness: 'claude-code',
  })
  const run = node({
    session_id: 'wf_b93cf1bf-ac7',
    tree_parent: 'root',
    node_kind: NodeKind.Workflow,
    link_kind: LinkKind.Workflow,
    link_source: LinkSource.ClaudeCode,
    agent_description: 'Review gate round 1',
    spawn_tool_call_id: 'toolu_wf',
    harness: 'claude-code',
  })
  const agent = node({
    session_id: 'agent',
    tree_parent: 'wf_b93cf1bf-ac7',
    node_kind: NodeKind.WorkflowAgent,
    link_kind: LinkKind.WorkflowAgent,
    link_source: LinkSource.ClaudeCode,
    agent_description: 'routing:synthesize',
    harness: 'claude-code',
  })
  const delegated = node({
    session_id: 'codex-kid',
    tree_parent: 'root',
    node_kind: NodeKind.Session,
    link_kind: LinkKind.Delegated,
    link_source: LinkSource.T3Code,
    spawn_tool_call_id: 'node:delegated',
    harness: 'codex',
  })
  const nodes = [root, sub, nested, run, agent, delegated]
  const summary = (item: TreeNode) => {
    const line = lineage(item, nodes, 'SHOP-142 research')
    return line && [line.relation, line.parent.name, line.root?.name ?? null, line.provider, line.spawnCall]
  }

  it('shows no line for the top session', () => {
    expect(lineage(root, nodes, 'SHOP-142 research')).toBeNull()
  })

  it('names the top by the session title, never "Main session"', () => {
    expect(summary(sub)).toEqual(['Subagent of', 'SHOP-142 research', null, null, 'toolu_1'])
    expect(summary(run)).toEqual(['Workflow run of', 'SHOP-142 research', null, null, 'toolu_wf'])
  })

  it('names the direct parent first, then the top, for a nested node', () => {
    expect(summary(nested)).toEqual(['Subagent of', 'Map the data model', 'SHOP-142 research', null, 'toolu_2'])
    expect(summary(agent)).toEqual(['Workflow agent of', 'Review gate round 1', 'SHOP-142 research', null, ''])
  })

  it('shows the provider of a delegated child and no spawning call for a T3 Code link', () => {
    expect(summary(delegated)).toEqual(['Delegated from', 'SHOP-142 research', null, 'Codex', ''])
  })

  it('reads the request of a spawning call, also from input that is cut in the middle', () => {
    const agentCall = JSON.stringify({
      description: 'Map cart APIs',
      subagent_type: 'Explore',
      prompt: 'Goal: map the "data" model',
    }).slice(0, 90)
    expect(spawnSummary(agentCall)).toEqual({ description: 'Map cart APIs', prompt: 'Goal: map the "data" ' })
    const workflowCall = JSON.stringify({
      script: "export const meta = {\n  name: 'shop-142-fanout',\n  description: 'SHOP-142: four research lanes',\n}",
    })
    expect(spawnSummary(workflowCall).description).toBe('SHOP-142: four research lanes')
  })
})

describe('node counts and spawning calls (U15 review)', () => {
  const root = node({ session_id: 'root' })
  const nodes = [
    root,
    node({ session_id: 'a', tree_parent: 'root', node_kind: NodeKind.Subagent, spawn_tool_call_id: 'toolu_a' }),
    node({
      session_id: 'wf_1',
      tree_parent: 'root',
      node_kind: NodeKind.Workflow,
      spawn_tool_call_id: 'toolu_w1',
      spawn_calls: ['toolu_w1', 'toolu_w2'],
    }),
    node({ session_id: 'wf_2', tree_parent: 'root', node_kind: NodeKind.Workflow }),
    node({ session_id: 'kid', tree_parent: 'root', node_kind: NodeKind.Session, link_kind: LinkKind.Delegated }),
  ]

  it('counts subagents, workflow runs and linked sessions apart', () => {
    expect(nodeCounts(nodes)).toEqual({ subagents: 1, workflows: 2, sessions: 1 })
    expect(countsLabel(nodeCounts(nodes))).toBe('1 subagent, 2 workflow runs, 1 linked session')
    expect(countsLabel({ subagents: 6, workflows: 0, sessions: 0 })).toBe('6 subagents')
  })

  it('maps every Workflow call of a resumed run to the run', () => {
    const map = spawnMap(nodes)
    expect([
      map.get('toolu_a')?.session_id,
      map.get('toolu_w1')?.session_id,
      map.get('toolu_w2')?.session_id,
      map.get('nope'),
    ]).toEqual(['a', 'wf_1', 'wf_1', undefined])
  })

  it('maps a T3 Code thread to its earliest node', () => {
    const map = threadMap([
      node({ session_id: 'later', t3_thread: 'thread-1', first_ts: '2026-11-17 02:00:00.000' }),
      node({ session_id: 'first', t3_thread: 'thread-1', first_ts: '2026-11-17 01:00:00.000' }),
      node({ session_id: 'launched', t3_thread: 'mcp:launch:k', first_ts: '2026-11-17 03:00:00.000' }),
      node({ session_id: 'native' }),
    ])
    expect([...map].map(([thread, item]) => [thread, item.session_id])).toEqual([
      ['thread-1', 'first'],
      ['mcp:launch:k', 'launched'],
    ])
  })
})
