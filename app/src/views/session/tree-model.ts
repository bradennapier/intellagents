import { z } from 'zod'
import { formatNumber, parseTime } from '../../data/format'
import { harnessLabel } from '../../gallery/format'

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const count = z.coerce
  .number()
  .nullish()
  .transform((value) => value ?? 0)
const list = z
  .array(z.unknown())
  .nullish()
  .transform((values) => (values ?? []).filter((value): value is string => typeof value === 'string' && value !== ''))

/**
 * What a tree node is: the `node_kind` column of `queries/session_tree.sql` and `workflow_runs.sql`.
 * <agent>A {@link NodeKind.Workflow} node has no transcript: the session page shows `WorkflowView` (its Gantt) for it. The rail and the reader's tool cards find a run by any of its Workflow calls through {@link spawnMap}.</agent>
 */
export const NodeKind = {
  /** A top-level native conversation: the tree's top, or a session that T3 Code delegated or continued (see `link_kind`). */
  Session: 'session',
  /** A native subagent: a Claude Agent or Task call, or a Codex spawned thread. */
  Subagent: 'subagent',
  /** One Workflow run (id `wf_<8 hex>-<3 hex>`). Its times and totals come from its agents. It has no transcript: the session page shows its workflow view. */
  Workflow: 'workflow',
  /** One agent of a Workflow run. Only `workflow_runs.sql` returns these: the tree query folds them into their run. */
  WorkflowAgent: 'workflow_agent',
} as const
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind]

/** How a node hangs under `tree_parent`: the `kind` of its `idb.links` row (`stack/sql/001-schema.sql`; `bin/idb` `LinkKind`). */
export const LinkKind = {
  /** A native subagent link, or T3 Code's copy of one. */
  Subagent: 'subagent',
  /** A Workflow run under the session whose Workflow call launched it. */
  Workflow: 'workflow',
  /** An agent under its Workflow run. */
  WorkflowAgent: 'workflow_agent',
  /**
   * A new native session of a T3 Code thread that another thread started, on any provider.
   * - `detail.origin` of the `idb.links` row names the evidence: `app_owned` (`delegate_task`), `lineage`, or `sender` (the first message came from the other thread, as `t3_thread_launch` does).
   * @see `bin/idb` `t3_links`
   */
  Delegated: 'delegated',
  /** A later native session of the same T3 Code thread, after a provider switch or a new session. */
  Continuation: 'continuation',
} as const
export type LinkKind = (typeof LinkKind)[keyof typeof LinkKind]

/** The `source` of an `idb.links` row: which system recorded the link. */
export const LinkSource = {
  ClaudeCode: 'claude-code',
  Codex: 'codex',
  /** An Antigravity subagent transcript (`stack/sql/mv/links.sql`). Its `spawn_tool_call_id` is `<parent>:<result step>` of the invoke_subagent call. */
  Antigravity: 'antigravity',
  /** A Pi /fork or /clone (`stack/sql/mv/links.sql`): kind continuation, with no `spawn_tool_call_id`. */
  Pi: 'pi',
  /** T3 Code's orchestration state. Its `spawn_tool_call_id` is a T3 node or thread id, not a tool call in a transcript. */
  T3Code: 't3-code',
} as const
export type LinkSource = (typeof LinkSource)[keyof typeof LinkSource]

/** The words of the lineage line before the parent's name, one per {@link LinkKind}: "Subagent of <parent>". */
export const LINK_RELATION: Readonly<Record<LinkKind, string>> = {
  [LinkKind.Subagent]: 'Subagent of',
  [LinkKind.Workflow]: 'Workflow run of',
  [LinkKind.WorkflowAgent]: 'Workflow agent of',
  [LinkKind.Delegated]: 'Delegated from',
  [LinkKind.Continuation]: 'Continues',
}

/** One node of `queries/session_tree.sql`: the main session, a subagent, a delegated or continued session, or a Workflow run. */
export const treeNodeSchema = z.object({
  session_id: z.string(),
  /** The node's parent in the tree; empty for the top session. */
  tree_parent: text,
  /** The native root of the node's own transcript. A delegated session is its own root, so this is not always the tree's top. */
  root_session_id: text,
  /** The call that started this node: the Agent or Task call of a subagent, or the first Workflow call of a run. */
  spawn_tool_call_id: text,
  /** Every Workflow call of a run: a resumed run has one per resume. Empty for other nodes. Use {@link spawnMap}, which reads both. */
  spawn_calls: list,
  /** A {@link NodeKind} value. Kept as text, so a kind that a newer query adds still parses. */
  node_kind: text,
  /** A {@link LinkKind} value; empty for the top session. */
  link_kind: text,
  /** The source of the link: `claude-code`, `codex` or `t3-code`. */
  link_source: text,
  agent_type: text,
  agent_description: text,
  first_ts: text,
  last_ts: text,
  project: text,
  worktree: text,
  git_branch: text,
  cwd: text,
  host: text,
  harness: text,
  client: text,
  model: text,
  tickets: list,
  ticket_mentions: list,
  pr_refs: list,
  parts: count,
  prompts: count,
  tool_calls: count,
  tool_errors: count,
  requests: count,
  origin: text,
  automation: text,
  input_tokens: count,
  output_tokens: count,
  /** Context that the node's requests read again from the prompt cache ("Cache reads"). Not part of `fresh_tokens`. */
  cache_read_tokens: count,
  cache_write_tokens: count,
  /** Uncached input, cache write and output tokens: the new work of the node's requests. */
  fresh_tokens: count,
  title: text,
  /**
   * The first useful prompt of the main session or another stored session that no link started, at most 200 characters. Empty for subagents, linked sessions and Workflow runs.
   * - A link to the node shows it as the description of the session preview (REQUEST.md follow-up 15). The preview hides it when it equals the title.
   */
  prompt_title: text,
  /** A Workflow run's agent count; 0 for other nodes. */
  agents: count,
  /** A Workflow run's agents with a result record in its journal. */
  done_agents: count,
  /** A Workflow run's agents with a failed record in its journal. */
  failed_agents: count,
  /** A Workflow run's phases in start order, from its journal. Older runs have none. */
  phases: list,
  /** The `name` of a Workflow run's script. */
  workflow_name: text,
  /** The status of a Workflow run's completion notice (`completed`, `stopped`, …); empty while it runs or without a notice. */
  workflow_status: text,
  /** The T3 Code thread of the node's session (`idb.session_meta`); empty when T3 Code does not drive it. Use {@link threadMap}. */
  t3_thread: text,
})
export type TreeNode = z.infer<typeof treeNodeSchema>

/** The `status` of a `workflow_runs.sql` row, from the run's journal. */
export const RunStatus = {
  /** The journal has a result record for the agent. */
  Done: 'done',
  /** The journal has a failed record for the agent. */
  Failed: 'failed',
  /** No end record: the agent runs, or it stopped without one. */
  Open: 'open',
} as const
export type RunStatus = (typeof RunStatus)[keyof typeof RunStatus]

/** One agent of a Workflow run: a row of `queries/workflow_runs.sql`, in the tree-node shape plus its journal fields. */
export const workflowRunSchema = treeNodeSchema.extend({
  /** The phase that started the agent; empty for runs older than journal phases. */
  workflow_phase: text,
  /** The label of the journal's started record; `agent_description` already falls back to it. */
  journal_label: text,
  /** The phase's place in the run's start order, from 1; 0 without a phase. */
  phase_order: count,
  /** The agent's place in start order: the journal offset of its started record. */
  start_order: count,
  status: z.enum([RunStatus.Done, RunStatus.Failed, RunStatus.Open]).catch(RunStatus.Open),
})
export type WorkflowRun = z.infer<typeof workflowRunSchema>

/** `data-tone` values of `.badge` and `.tcard` in `session.css`. */
export const BadgeTone = {
  /** Red: tool errors, failed agents, a failed call. */
  Error: 'error',
} as const
export type BadgeTone = (typeof BadgeTone)[keyof typeof BadgeTone]

/** The nodes of a tree below its top, by kind: the tree button, the drawer header and the session header name each count. */
export interface NodeCounts {
  subagents: number
  workflows: number
  /** Sessions that T3 Code delegated or continued from a node of this tree. */
  sessions: number
}

/** Counts the nodes below the top of `nodes` by kind. */
export function nodeCounts(nodes: readonly TreeNode[]): NodeCounts {
  const counts: NodeCounts = { subagents: 0, workflows: 0, sessions: 0 }
  for (const node of nodes) {
    if (!node.tree_parent) continue
    if (isWorkflow(node)) counts.workflows += 1
    else if (node.node_kind === NodeKind.Session) counts.sessions += 1
    else counts.subagents += 1
  }
  return counts
}

/** "6 subagents, 18 workflows, 1 linked session": the non-zero counts, subagents always. */
export function countsLabel(counts: NodeCounts): string {
  const part = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`
  return [
    part(counts.subagents, 'subagent', 'subagents'),
    ...(counts.workflows ? [part(counts.workflows, 'workflow run', 'workflow runs')] : []),
    ...(counts.sessions ? [part(counts.sessions, 'linked session', 'linked sessions')] : []),
  ].join(', ')
}

/**
 * The errors of a row in words: "3 tool errors", "1 failed agent", "3 tool errors and 1 failed agent". Empty for none.
 * - The row badges add both counts into one number, so their accessible text must name each unit.
 */
export function errorCountText(toolErrors: number, failedAgents: number): string {
  const part = (count: number, one: string, many: string) =>
    count > 0 ? [`${formatNumber(count)} ${count === 1 ? one : many}`] : []
  return [
    ...part(toolErrors, 'tool error', 'tool errors'),
    ...part(failedAgents, 'failed agent', 'failed agents'),
  ].join(' and ')
}

/**
 * The nodes by the tool calls that started them: each node's `spawn_tool_call_id`, and every Workflow call of a run (`spawn_calls`).
 * <agent>The reader's tool cards and the timeline rail use it to find the node of an Agent, Task or Workflow call, so every call of a resumed run opens the run.</agent>
 */
export function spawnMap(nodes: readonly TreeNode[]): Map<string, TreeNode> {
  const map = new Map<string, TreeNode>()
  for (const node of nodes) {
    for (const call of [node.spawn_tool_call_id, ...node.spawn_calls]) if (call) map.set(call, node)
  }
  return map
}

/**
 * The nodes by their T3 Code thread: the earliest node of each thread, because a continued thread has one node per native session.
 * <agent>The reader's T3 Code cards use it to link a thread id from a tool call or a received message to its node.</agent>
 */
export function threadMap(nodes: readonly TreeNode[]): Map<string, TreeNode> {
  const map = new Map<string, TreeNode>()
  for (const node of nodes) {
    const known = map.get(node.t3_thread)
    if (node.t3_thread && (!known || node.first_ts < known.first_ts)) map.set(node.t3_thread, node)
  }
  return map
}

/** True for a Workflow run node. */
export const isWorkflow = (node: TreeNode): boolean => node.node_kind === NodeKind.Workflow

/** True for a session that T3 Code delegated or continued from another node: a top-level native conversation inside this tree. */
export const isLinkedSession = (node: TreeNode): boolean =>
  Boolean(node.tree_parent) && node.node_kind === NodeKind.Session

/** "Main session", "Workflow run", "Workflow agent", "Delegated session" or "Continued session", or the subagent type. A workflow agent's raw type (`workflow-subagent`) never shows. */
export function nodeTitle(node: TreeNode): string {
  if (!node.tree_parent) return 'Main session'
  if (isWorkflow(node)) return 'Workflow run'
  if (node.node_kind === NodeKind.WorkflowAgent) return 'Workflow agent'
  if (isLinkedSession(node)) return node.link_kind === LinkKind.Continuation ? 'Continued session' : 'Delegated session'
  return node.agent_type || 'Subagent'
}

/**
 * The node's name in the reader bar and the tree rows.
 * - "Main session" for the top. A subagent: its description (the Agent call's `description`), else its type.
 * - A Workflow run: its launch summary, else its script name. A delegated or continued session: its title.
 */
export function nodeName(node: TreeNode): string {
  if (!node.tree_parent) return 'Main session'
  if (isWorkflow(node)) return node.agent_description || node.workflow_name || 'Workflow run'
  if (isLinkedSession(node)) return node.title || nodeTitle(node)
  return node.agent_description || node.agent_type || 'Subagent'
}

/** One named link of the lineage line. */
export interface LineageStep {
  node: TreeNode
  /** The full name: the session title for the tree's top, else {@link nodeName}. The line cuts it to one line; the link's accessible name keeps it whole. */
  name: string
}

/** Where a non-root node sits: "Workflow agent of <parent> · in <root> · Started by <call>". */
export interface Lineage {
  /** The words before the parent's name ({@link LINK_RELATION}). */
  relation: string
  parent: LineageStep
  /** The tree's top, when it is not the direct parent. */
  root: LineageStep | null
  /** The provider badge when the node's provider differs from its parent's ({@link providerChip}). */
  provider: string | null
  /** The tool call that started the node, in the parent's transcript; empty for a workflow agent (its run starts it) and for a T3 Code link. */
  spawnCall: string
}

/**
 * The lineage line of `node`, or null for the tree's top.
 * - The parent is `tree_parent`; a parent that the tree does not hold falls back to the top.
 * - The top's name is `rootTitle`, the page's session title, never "Main session".
 */
export function lineage(node: TreeNode, nodes: readonly TreeNode[], rootTitle: string): Lineage | null {
  const root = rootOf(nodes)
  if (!node.tree_parent || !root || node.session_id === root.session_id) return null
  const parent = nodes.find((item) => item.session_id === node.tree_parent) ?? root
  const step = (item: TreeNode): LineageStep => ({ node: item, name: item === root ? rootTitle : nodeName(item) })
  const relation = Object.hasOwn(LINK_RELATION, node.link_kind)
    ? LINK_RELATION[node.link_kind as LinkKind]
    : isWorkflow(node)
      ? LINK_RELATION[LinkKind.Workflow]
      : LINK_RELATION[LinkKind.Subagent]
  const ownCall = node.link_source !== LinkSource.T3Code && node.link_kind !== LinkKind.WorkflowAgent
  return {
    relation,
    parent: step(parent),
    root: parent === root ? null : step(root),
    provider: providerChip(node, parent),
    spawnCall: ownCall ? node.spawn_tool_call_id : '',
  }
}

/** The provider badge of a node: its harness label ("Claude Code", "Codex", or the harness name) when it differs from its parent's, else null. */
export const providerChip = (node: TreeNode, parent: TreeNode | undefined): string | null =>
  node.harness && parent && node.harness !== parent.harness ? harnessLabel(node.harness) : null

/** A time span in epoch ms. */
export interface Span {
  start: number
  end: number
}

/**
 * The span of the whole tree: the earliest start and the latest activity of all nodes.
 * - It is the main session's span in practice. A subagent that logs after the main session still fits, so no bar overflows.
 * - Null when no node has a valid time.
 */
export function treeSpan(nodes: readonly TreeNode[]): Span | null {
  let start = Number.POSITIVE_INFINITY
  let end = Number.NEGATIVE_INFINITY
  for (const node of nodes) {
    const first = parseTime(node.first_ts)
    const last = parseTime(node.last_ts)
    if (Number.isFinite(first)) start = Math.min(start, first)
    if (Number.isFinite(last)) end = Math.max(end, last)
  }
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? { start, end } : null
}

/** Where a node's timeline bar sits in its row, in percent of the tree span. */
export interface BarPosition {
  /** The start offset, 0 to 100. */
  left: number
  /** The length, 0 to `100 - left`. A node with no duration has 0. CSS can show it as a point. */
  width: number
}

/** The timeline bar of `node` (a tree node, or any span in its time format): placed by its start time and sized by its duration within `span`. Null when a time is missing. */
export function barPosition(node: Pick<TreeNode, 'first_ts' | 'last_ts'>, span: Span | null): BarPosition | null {
  const first = parseTime(node.first_ts)
  const last = parseTime(node.last_ts)
  if (!span || !Number.isFinite(first) || !Number.isFinite(last)) return null
  return spanPosition({ start: first, end: last }, span)
}

/** Places an interval on the common time axis without changing its duration. */
export function spanPosition(interval: Span, span: Span): BarPosition {
  const size = span.end - span.start
  if (size <= 0) return { left: 0, width: 100 }
  const clamp = (value: number) => Math.min(100, Math.max(0, value))
  const left = clamp(((interval.start - span.start) / size) * 100)
  const right = clamp(((interval.end - span.start) / size) * 100)
  return { left, width: Math.max(0, right - left) }
}

/** The model chip of a tree row: the node's model when its parent used another one, else null. The main session has no parent, so it shows its model. */
export const modelChip = (node: TreeNode, parent: TreeNode | undefined): string | null =>
  node.model && node.model !== parent?.model ? node.model : null

/** The main session of a tree: the node without a parent, else the first node. */
export const rootOf = (nodes: readonly TreeNode[]): TreeNode | undefined =>
  nodes.find((node) => !node.tree_parent) ?? nodes[0]

/** Children by parent id. A node whose parent is not in the tree hangs under the root. */
export function childrenOf(nodes: readonly TreeNode[], root: TreeNode): Map<string, TreeNode[]> {
  const ids = new Set(nodes.map((node) => node.session_id))
  const children = new Map<string, TreeNode[]>()
  for (const node of nodes) {
    if (node === root) continue
    const parent = ids.has(node.tree_parent) ? node.tree_parent : root.session_id
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }
  return children
}

/** Distinct values of one list column over all nodes. */
export const distinct = (nodes: readonly TreeNode[], pick: (node: TreeNode) => readonly string[]): string[] => [
  ...new Set(nodes.flatMap(pick)),
]

/** The node's run time in seconds, from its first to its last timestamp. Null when a time is missing. */
export function durationSeconds(node: TreeNode): number | null {
  const elapsed = (parseTime(node.last_ts) - parseTime(node.first_ts)) / 1000
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : null
}

/**
 * The most subagents that ran at the same time. The main session does not count.
 * - Each run is the half-open interval [first, last), so a run that ends when another starts does not overlap it.
 * - A run with no duration counts for 1 ms, so it still counts once.
 */
export function peakConcurrency(nodes: readonly TreeNode[]): number {
  const events: [time: number, delta: number][] = []
  for (const node of nodes) {
    if (!node.tree_parent) continue
    const first = parseTime(node.first_ts)
    const last = parseTime(node.last_ts)
    if (!Number.isFinite(first) || !Number.isFinite(last)) continue
    events.push([first, 1], [Math.max(last, first + 1), -1])
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let running = 0
  let peak = 0
  for (const [, delta] of events) {
    running += delta
    peak = Math.max(peak, running)
  }
  return peak
}

/** The totals of a session tree, for the stat strip of the tree drawer. Every node counts: the main session, the subagents, the workflow runs and the linked sessions. */
export interface TraceTotals {
  /** The number of nodes. */
  nodes: number
  /** The sum of `tool_calls`. */
  toolCalls: number
  /** The sum of `fresh_tokens`. */
  freshTokens: number
  /** The sum of `cache_read_tokens`. */
  cacheReadTokens: number
  /** The sum of `tool_errors`, plus the `failed_agents` of each workflow run. */
  errors: number
}

/** The {@link TraceTotals} of `nodes`. */
export function traceTotals(nodes: readonly TreeNode[]): TraceTotals {
  const totals: TraceTotals = { nodes: nodes.length, toolCalls: 0, freshTokens: 0, cacheReadTokens: 0, errors: 0 }
  for (const node of nodes) {
    totals.toolCalls += node.tool_calls
    totals.freshTokens += node.fresh_tokens
    totals.cacheReadTokens += node.cache_read_tokens
    totals.errors += node.tool_errors + node.failed_agents
  }
  return totals
}

/**
 * The id of the node below the top that ran the longest, or null when fewer than 2 nodes below the top have a duration above 0.
 * - The tree drawer marks its bar "Longest". With one such node the mark says nothing, so there is none.
 * - Equal durations: the first node in the array wins.
 */
export function longestNodeId(nodes: readonly TreeNode[]): string | null {
  let best: { id: string; seconds: number } | null = null
  let timed = 0
  for (const node of nodes) {
    if (!node.tree_parent) continue
    const seconds = durationSeconds(node)
    if (seconds === null || seconds <= 0) continue
    timed += 1
    if (!best || seconds > best.seconds) best = { id: node.session_id, seconds }
  }
  return timed >= 2 && best ? best.id : null
}

/** How a tick label sits on its tick line. `session.css` styles each value on `.trace-tick[data-align]`. */
export const TickAlign = {
  /** The first tick: the label starts at the line. */
  Start: 'start',
  Center: 'center',
  /** A tick near the end of the axis: the label ends at the line, so it stays inside the axis. */
  End: 'end',
} as const
export type TickAlign = (typeof TickAlign)[keyof typeof TickAlign]

/** One tick of the trace time axis. */
export interface AxisTick {
  /** The offset from the main session start, in seconds. */
  seconds: number
  /** The place on the axis, 0 to 100 percent of the tree span. */
  at: number
  align: TickAlign
}

/** The time axis of a trace: ticks at whole steps from the start, and the step in percent of the span for the grid lines. */
export interface Axis {
  ticks: AxisTick[]
  /** The distance between two ticks, in percent of the span. The rows repeat a grid line at this distance. */
  step: number
}

/** Tick steps in seconds: 1 s to 1 week, at "round" values for a time axis. */
const TICK_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400, 172_800, 604_800,
]

/** A tick in the last part of the axis gets {@link TickAlign.End}, so its label does not pass the axis end. */
const END_ALIGN_FROM = 88

/**
 * Ticks for a span of `spanMs`: the smallest round step that gives at most `maxTicks` intervals, from 0 to the span end.
 * A span of 0 or less has one tick at 0.
 */
export function axisTicks(spanMs: number, maxTicks = 6): Axis {
  const total = spanMs / 1000
  if (!(total > 0)) return { ticks: [{ seconds: 0, at: 0, align: TickAlign.Start }], step: 100 }
  const step =
    TICK_STEPS.find((candidate) => total / candidate <= maxTicks) ?? Math.ceil(total / maxTicks / 604_800) * 604_800
  const ticks: AxisTick[] = []
  for (let seconds = 0; seconds <= total; seconds += step) {
    const at = (seconds / total) * 100
    ticks.push({
      seconds,
      at,
      align: seconds === 0 ? TickAlign.Start : at >= END_ALIGN_FROM ? TickAlign.End : TickAlign.Center,
    })
  }
  return { ticks, step: (step / total) * 100 }
}

/**
 * The agent types with their own bar color, by slot (`--type-<slot>` in `session.css`). Every other type shares {@link OTHER_TYPE_COLOR}.
 * - The common types in the data. Custom types (for example `advisor3-facts`) are mostly one-offs, so a color per name would group nothing; the row's type chip names them.
 * - A fixed map, so one type has one color in every session, in the drawer and in the reader's timeline, and a live session never repaints a type.
 */
export const ColoredAgentType = {
  GeneralPurpose: 'general-purpose',
  Explore: 'Explore',
  Fork: 'fork',
  Codex: 'subagent',
  Plan: 'Plan',
  Guide: 'claude-code-guide',
} as const
export type ColoredAgentType = (typeof ColoredAgentType)[keyof typeof ColoredAgentType]

/** Keep the same color for each type in the tree, workflow chart, and transcript markers. */
const TYPE_SLOT_ORDER: readonly string[] = Object.values(ColoredAgentType)

/** The CSS colors of the slots, by slot. `session.css` defines the `--type-<n>` tokens on `.session-view`. */
export const AGENT_TYPE_COLORS: readonly string[] = TYPE_SLOT_ORDER.map((_, slot) => `var(--type-${slot})`)
/** The shared gray of every agent type without a slot. */
export const OTHER_TYPE_COLOR = 'var(--type-other)'
/** The main session's bar color: the app accent. */
export const MAIN_SESSION_COLOR = 'var(--accent)'

/**
 * The search of a link that opens node `nodeId` on its session page: no `node` for the default node, so its link equals the page's own address.
 * - The tree drawer rows and the rail's subagent links use it.
 */
export const nodeSearch = (nodeId: string, defaultNode: string): { node?: string } =>
  nodeId === defaultNode ? {} : { node: nodeId }

/** The legend and color key of a subagent: its agent type, or "Subagent" without one. */
export const typeKey = (node: TreeNode): string => node.agent_type || 'Subagent'

/** The color slot of an agent type, or null for the shared gray. */
export function agentTypeSlot(type: string): number | null {
  const slot = TYPE_SLOT_ORDER.indexOf(type)
  return slot === -1 ? null : slot
}

/**
 * The CSS color of an agent type: its slot color, else {@link OTHER_TYPE_COLOR}.
 * <agent>The reader's timeline rail uses this too (its bot icons and stems), so a subagent has one color in the tree drawer and in the transcript. Pass a {@link typeKey} value.</agent>
 */
export function agentTypeColor(type: string): string {
  const slot = agentTypeSlot(type)
  return slot === null ? OTHER_TYPE_COLOR : (AGENT_TYPE_COLORS[slot] ?? OTHER_TYPE_COLOR)
}

/**
 * The color of a Workflow run: blue (`--series-1`, the slot that no agent type uses).
 * - The drawer stripes a run's bar, and the rail draws a run as an outlined badge with the workflow glyph, so color is never its only cue.
 * - The workflow Gantt paints its agents' bars in it.
 */
export const WORKFLOW_COLOR = 'var(--type-workflow)'

/** The bar color of a node: {@link MAIN_SESSION_COLOR} for the main session, {@link WORKFLOW_COLOR} for a Workflow run, else its agent type's color. */
export const nodeColor = (node: TreeNode): string =>
  !node.tree_parent ? MAIN_SESSION_COLOR : isWorkflow(node) ? WORKFLOW_COLOR : agentTypeColor(typeKey(node))

/** One colored agent type of a tree's legend. */
export interface TypeSwatch {
  type: string
  slot: number
  /** The number of subagents of this type in the tree. */
  nodes: number
}

/** The legend of one tree: the colored types in it, in slot order, and the types that share the gray (dataviz: past the slots, fold into "Other"). */
export interface TypeLegend {
  swatches: TypeSwatch[]
  other: {
    /** The number of distinct gray types. */
    types: number
    /** The number of subagents of those types. */
    nodes: number
  }
  /** The number of Workflow runs: they have their own swatch, not an agent type. */
  workflows: number
}

/** The legend of the subagents of one tree. */
export function typeLegend(nodes: readonly TreeNode[]): TypeLegend {
  const counts = new Map<string, number>()
  let workflows = 0
  for (const node of nodes) {
    if (!node.tree_parent) continue
    if (isWorkflow(node)) {
      workflows += 1
      continue
    }
    const key = typeKey(node)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const swatches: TypeSwatch[] = []
  const other = { types: 0, nodes: 0 }
  for (const [type, count] of counts) {
    const slot = agentTypeSlot(type)
    if (slot === null) {
      other.types += 1
      other.nodes += count
    } else swatches.push({ type, slot, nodes: count })
  }
  swatches.sort((a, b) => a.slot - b.slot)
  return { swatches, other, workflows }
}

/** Each node's place in the drawn tree (depth first, children in query order). The rows use it for their anchor names and the bar stagger. */
export function treeOrder(root: TreeNode, children: ReadonlyMap<string, readonly TreeNode[]>): Map<string, number> {
  const order = new Map<string, number>()
  const visit = (node: TreeNode) => {
    order.set(node.session_id, order.size)
    for (const kid of children.get(node.session_id) ?? []) visit(kid)
  }
  visit(root)
  return order
}

export interface TreeFamily {
  /** All descendants, including descendants below another collapsed family. */
  descendants: number
  /** The parent and all its descendants. Gaps remain visible between separate intervals. */
  intervals: Span[]
  span: Span | null
  /**
   * The tool errors of all descendants, without the node's own.
   * - A closed family row adds them to its error badge, because the row then stands for the hidden child sessions too.
   */
  descendantToolErrors: number
  /** The failed agents of all descendant Workflow runs, without the node's own. These failures have no error marks on the track. */
  descendantFailedAgents: number
}

/** The summary of each complete family, computed before any rows are hidden. */
export function treeFamilies(
  root: TreeNode,
  children: ReadonlyMap<string, readonly TreeNode[]>,
): Map<string, TreeFamily> {
  const families = new Map<string, TreeFamily>()
  const visit = (node: TreeNode): TreeFamily => {
    const kids = children.get(node.session_id) ?? []
    const nested = kids.map(visit)
    const start = parseTime(node.first_ts)
    const end = parseTime(node.last_ts)
    const own = Number.isFinite(start) && Number.isFinite(end) && end >= start ? [{ start, end }] : []
    const intervals = [...own, ...nested.flatMap((family) => family.intervals)].sort(
      (a, b) => a.start - b.start || a.end - b.end,
    )
    const merged: Span[] = []
    for (const interval of intervals) {
      const last = merged.at(-1)
      if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end)
      else merged.push({ ...interval })
    }
    const first = merged[0]
    const last = merged.at(-1)
    const family: TreeFamily = {
      descendants: nested.reduce((total, item) => total + item.descendants + 1, 0),
      intervals: merged,
      span: first && last ? { start: first.start, end: last.end } : null,
      descendantToolErrors: nested.reduce(
        (total, item, index) => total + item.descendantToolErrors + (kids[index]?.tool_errors ?? 0),
        0,
      ),
      descendantFailedAgents: nested.reduce(
        (total, item, index) => total + item.descendantFailedAgents + (kids[index]?.failed_agents ?? 0),
        0,
      ),
    }
    families.set(node.session_id, family)
    return family
  }
  visit(root)
  return families
}

/** Three descendants make a family large enough to hide until requested. The root stays open. */
export const FAMILY_COLLAPSE_FROM = 3

/** The ancestors of the open node. Uses the drawn tree, including children with a missing parent. */
export function activeTreePath(
  root: TreeNode,
  children: ReadonlyMap<string, readonly TreeNode[]>,
  activeId: string,
): Set<string> {
  const parents = new Map<string, string>()
  for (const [parent, kids] of children) for (const kid of kids) parents.set(kid.session_id, parent)
  const path = new Set<string>()
  let id = parents.get(activeId)
  while (id && !path.has(id)) {
    path.add(id)
    if (id === root.session_id) break
    id = parents.get(id)
  }
  return path
}

/** One row of `queries/session_previews.sql`: the start and end text of one node, for its quick-look card. */
export const previewSchema = z.object({
  session_id: z.string(),
  /** The first useful user prompt, at most 1,200 characters. */
  prompt: text,
  /** The last assistant text, at most 1,200 characters. */
  response: text,
})
export type Preview = z.infer<typeof previewSchema>
