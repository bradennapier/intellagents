import { AgentKind, type ModelUse, type SessionCard, SnippetSource, type WorkflowRun } from '../../data/session-cards'
import { Harness, harnessLabel, modelLabel } from '../../gallery/format'

/** The kind of one segment of the agent line. */
export const SegmentKind = {
  /** The top-level session: the orchestrator. The only segment with a model name. */
  Main: 'main',
  /** The subagents and the delegated sessions from all agent programs. */
  Agents: 'agents',
  /** Every Workflow run of the tree. Its agents count here, not in an {@link SegmentKind.Agents} segment. */
  Workflows: 'workflows',
} as const
export type SegmentKind = (typeof SegmentKind)[keyof typeof SegmentKind]

export interface MainSegment {
  kind: typeof SegmentKind.Main
  harness: string
  provider: string
  /** The models with a real name, most fresh tokens first. Empty when the session has no stored request. */
  models: readonly ModelUse[]
  /** Requests of `<synthetic>` and of unnamed models: they show in the card, never in the segment. */
  otherRequests: number
}

/** One agent program of an {@link AgentsSegment}. */
export interface AgentProgram {
  harness: string
  nodes: number
  /** The named model of most nodes of the program, for its mark. `''` when no node has a named model. */
  model: string
}

export interface AgentsSegment {
  kind: typeof SegmentKind.Agents
  programs: readonly AgentProgram[]
  /** Subagent and delegated nodes in the session family. */
  nodes: number
  fresh_tokens: number
}

export interface WorkflowsSegment {
  kind: typeof SegmentKind.Workflows
  runs: readonly WorkflowRun[]
}

export type AgentSegment = MainSegment | AgentsSegment | WorkflowsSegment

/** A model id that names a model. `<synthetic>` (a message that Claude Code wrote), `''` and `(none)` do not. */
export const isNamedModel = (model: string): boolean => model !== '' && model !== '<synthetic>' && model !== '(none)'

/** The provider that each agent program uses when nothing routes it elsewhere. A card names the provider only when it differs (`gateway`, `openrouter`, `bedrock`). */
const USUAL_PROVIDER: Readonly<Record<string, string>> = {
  [Harness.claude_code]: 'anthropic',
  [Harness.codex]: 'openai',
  /** The route of a T3 Code instance that signs in with a Google account. A CLI session has no route (''), so it shows none. */
  [Harness.antigravity]: 'google-account',
}

/** The provider when it is not the usual one of the program, else `''`. */
export const unusualProvider = (harness: string, provider: string): string =>
  provider && provider !== USUAL_PROVIDER[harness] ? provider : ''

/** The display name of a program, never empty. */
export const programName = (harness: string): string => harnessLabel(harness) || 'Unknown agent'

/** The short model name of a model id ("Fable 5.2"). A model of another maker keeps its maker: `z-ai/glm-5.3` stays as it is. */
export const shortModel = (model: string): string => (model.includes('/') ? model : modelLabel(model))

/**
 * The segments of one session tree, in reading order: main agent, then all subagents and delegated sessions in one segment (most common program first), then the workflows.
 * - A tree with no subagent and no workflow gives the main segment only.
 */
export function agentSegments(card: SessionCard): AgentSegment[] {
  const named = card.main.models.filter((use) => isNamedModel(use.model))
  const main: MainSegment = {
    kind: SegmentKind.Main,
    harness: card.main.harness,
    provider: card.main.provider,
    models: named,
    otherRequests: card.main.models
      .filter((use) => !isNamedModel(use.model))
      .reduce((total, use) => total + use.requests, 0),
  }
  const groups = card.agents.filter((group) => group.kind !== AgentKind.WorkflowAgent && group.nodes > 0)
  const byProgram = new Map<string, { nodes: number; models: Map<string, number> }>()
  for (const group of groups) {
    const program = byProgram.get(group.harness) ?? { nodes: 0, models: new Map<string, number>() }
    program.nodes += group.nodes
    if (isNamedModel(group.model)) program.models.set(group.model, (program.models.get(group.model) ?? 0) + group.nodes)
    byProgram.set(group.harness, program)
  }
  /** A tie keeps the model of the group with more fresh tokens: the groups come most fresh tokens first. */
  const topModel = (models: Map<string, number>): string =>
    [...models].reduce<[string, number]>((top, entry) => (entry[1] > top[1] ? entry : top), ['', 0])[0]
  const programs = Array.from(byProgram, ([harness, { nodes, models }]): AgentProgram => ({
    harness,
    nodes,
    model: topModel(models),
  })).sort((a, b) => b.nodes - a.nodes)
  const agents: AgentsSegment[] = groups.length
    ? [
        {
          kind: SegmentKind.Agents,
          programs,
          nodes: groups.reduce((sum, group) => sum + group.nodes, 0),
          fresh_tokens: groups.reduce((sum, group) => sum + group.fresh_tokens, 0),
        },
      ]
    : []
  const workflows: WorkflowsSegment[] =
    card.workflows.length > 0 ? [{ kind: SegmentKind.Workflows, runs: card.workflows }] : []
  return [main, ...agents, ...workflows]
}

/** The visible text of the main segment: its top model and "+N" for its other named models, else the program name. */
export function mainText(segment: MainSegment): { model: string; more: number } {
  const top = segment.models[0]
  return top
    ? { model: shortModel(top.model), more: segment.models.length - 1 }
    : { model: programName(segment.harness), more: 0 }
}

/** "24 Claude Code subagents", "1 Codex subagent". Delegated sessions count as subagents of the program here. */
export const agentsTitle = (segment: AgentsSegment): string =>
  `${segment.nodes.toLocaleString('en-US')} ${segment.nodes === 1 ? 'subagent' : 'subagents'}`

/** "3 workflow runs". */
export const workflowsTitle = (runs: number): string =>
  `${runs.toLocaleString('en-US')} ${runs === 1 ? 'workflow run' : 'workflow runs'}`

/**
 * The text of a workflow segment: "3 workflows". The segment trigger uses it as its visible text and its accessible name.
 * - The card title says "workflow runs" ({@link workflowsTitle}). The name of the trigger must hold its visible text (Lighthouse label-content-name-mismatch).
 */
export const workflowsText = (runs: number): string =>
  `${runs.toLocaleString('en-US')} ${runs === 1 ? 'workflow' : 'workflows'}`

/** The accessible name of a segment trigger: what the segment shows, in words. */
export function segmentName(segment: AgentSegment): string {
  if (segment.kind === SegmentKind.Main) {
    const { model, more } = mainText(segment)
    const models = segment.models.length
      ? `, ${model}${more ? ` and ${more} more ${more === 1 ? 'model' : 'models'}` : ''}`
      : ''
    return `Main agent: ${programName(segment.harness)}${models}`
  }
  if (segment.kind === SegmentKind.Agents) return agentsTitle(segment)
  return workflowsText(segment.runs.length)
}

/** The seconds between the first and the last stored line of a run. 0 when a time is missing. */
export function runSeconds(run: Pick<WorkflowRun, 'first_ts' | 'last_ts'>): number {
  const from = Date.parse(run.first_ts)
  const to = Date.parse(run.last_ts)
  return Number.isNaN(from) || Number.isNaN(to) ? 0 : Math.max(0, Math.round((to - from) / 1000))
}

/** A slash command at the start of a prompt (`/spec-lite SHOP-12`): the command name is noise in a snippet. */
const LEADING_COMMAND = /^\/[\w:.-]+\s+/
/**
 * Quote marks at the start of a prompt (a pasted reply: `> The builder had…`).
 * <agent>The snippet rule of `queries/session_cards.sql` already skips prompts that start with `<` (command and system markup), so only quote marks stay to remove.</agent>
 */
const LEADING_MARKUP = /^(?:>\s+)+/

/** The title as plain text: white space joined, a trailing ellipsis removed. */
const titleHead = (title: string): string =>
  title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:…|\.\.\.)$/, '')
    .trimEnd()

/**
 * The snippet text that a row shows, or `''` for none.
 * - A prompt or a reply loses a leading slash-command name and leading quote marks. A summary stays as the query cleaned it.
 * - Only a prompt can repeat the title (a title is the first 160 characters of the first prompt). A prompt equal to the title gives `''`. A prompt that starts with the title continues after it, after "…", but only when the rest starts at a word: after a space, or at the start of the word that the title cut. Else the full text stays.
 * @param source - {@link SnippetSource} of the card.
 */
export function snippetText(snippet: string, source: string, title: string): string {
  let text = snippet.replace(/\s+/g, ' ').trim()
  if (source === SnippetSource.Summary) return text
  text = text.replace(LEADING_MARKUP, '').replace(LEADING_COMMAND, '').trim()
  const head = titleHead(title)
  if (source !== SnippetSource.Prompt || head === '' || !text.toLowerCase().startsWith(head.toLowerCase())) return text
  if (text.length === head.length) return ''
  const word = /[\p{L}\p{N}]/u
  const next = text[head.length] ?? ''
  const start =
    next === ' '
      ? head.length + 1
      : word.test(next) && word.test(head.at(-1) ?? '')
        ? text.lastIndexOf(' ', head.length) + 1
        : -1
  if (start <= 0) return text
  return start >= text.length ? '' : `…${text.slice(start)}`
}
