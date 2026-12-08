import { describe, expect, it } from 'vitest'
import rows from '../../data/fixtures/session-cards.json'
import { AgentKind, parseSessionCards, SnippetSource } from '../../data/session-cards'
import { Harness } from '../../gallery/format'
import {
  type AgentSegment,
  agentSegments,
  mainText,
  runSeconds,
  SegmentKind,
  segmentName,
  shortModel,
  snippetText,
  unusualProvider,
  workflowsText,
} from './agent-line-model'

/** The rows of `data/fixtures/session-cards.json`: 7fe8d8c8 (workflows, subagents), b5f0fd70 (`<synthetic>`), d606e83d (Codex through a gateway provider), 69ba96d7 (delegated Claude Code and Codex threads). */
const cards = parseSessionCards(rows)
const card = (id: string) => {
  const found = [...cards.values()].find((item) => item.session_id.startsWith(id))
  if (!found) throw new Error(`no card ${id}`)
  return found
}

describe(agentSegments.name, () => {
  it('reads main agent, subagents, then workflows, and counts workflow agents only in the workflow segment', () => {
    const segments = agentSegments(card('7fe8d8c8'))
    expect(segments.map((segment) => segment.kind)).toEqual([
      SegmentKind.Main,
      SegmentKind.Agents,
      SegmentKind.Workflows,
    ])
    const agents = segments[1]
    expect(agents?.kind === SegmentKind.Agents && agents.nodes).toBe(6)
    expect(segments[2]?.kind === SegmentKind.Workflows && segments[2].runs.length).toBe(19)
  })

  it('combines delegated sessions and subagents in one control with the most common program first', () => {
    const segments = agentSegments(card('69ba96d7')).filter((segment) => segment.kind === SegmentKind.Agents)
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({
      nodes: 140,
      programs: [
        { harness: 'claude-code', nodes: 107, model: 'claude-opus-5-5' },
        { harness: 'codex', nodes: 33, model: 'gpt-6.1-sol' },
      ],
    })
  })

  it('gives each program the named model of most of its nodes, for its mark', () => {
    const group = { kind: AgentKind.Subagent, harness: Harness.pi, provider: '', agent_type: '', fresh_tokens: 0 }
    const segment = agentSegments({
      ...card('69ba96d7'),
      agents: [
        { ...group, model: '(none)', nodes: 5 },
        { ...group, model: 'x-ai/grok-4', nodes: 3 },
        { ...group, model: 'z-ai/glm-5.4', nodes: 2 },
        { ...group, model: 'z-ai/glm-5.4', nodes: 2 },
      ],
    }).find((item) => item.kind === SegmentKind.Agents)
    expect(segment).toMatchObject({ programs: [{ harness: Harness.pi, nodes: 12, model: 'z-ai/glm-5.4' }] })
  })

  it('shows only the main segment for a session alone, and never counts <synthetic> as a model', () => {
    const segments = agentSegments(card('b5f0fd70'))
    expect(segments).toHaveLength(1)
    const main = segments[0]
    if (main?.kind !== SegmentKind.Main) throw new Error('no main segment')
    expect(mainText(main)).toEqual({ model: 'Opus 5.5', more: 0 })
    expect(main.otherRequests).toBe(28)
  })

  it('names the segments in words', () => {
    const [main, ...rest] = agentSegments(card('69ba96d7'))
    if (!main) throw new Error('no main segment')
    expect(segmentName(main)).toBe('Main agent: Claude Code, Opus 5.5 and 1 more model')
    expect(rest.map(segmentName)).toEqual(['140 subagents'])
    expect(segmentName({ kind: SegmentKind.Workflows, runs: [] } as unknown as AgentSegment)).toBe('0 workflows')
    expect(workflowsText(1)).toBe('1 workflow')
    expect(workflowsText(1234)).toBe('1,234 workflows')
  })
})

describe('agent card parts', () => {
  it('names a provider only when the program does not use it by default', () => {
    expect(unusualProvider('codex', 'gateway')).toBe('gateway')
    expect(unusualProvider('claude-code', 'anthropic')).toBe('')
    expect(unusualProvider('codex', 'openai')).toBe('')
  })

  it('keeps the maker of a model from another maker', () => {
    expect(shortModel('claude-fable-5-2')).toBe('Fable 5.2')
    expect(shortModel('z-ai/glm-5.3')).toBe('z-ai/glm-5.3')
  })

  it('measures a run from its first to its last line', () => {
    expect(runSeconds({ first_ts: '2026-11-04T22:48:34.244Z', last_ts: '2026-11-04T22:53:18.457Z' })).toBe(284)
    expect(runSeconds({ first_ts: '', last_ts: '2026-11-04T22:53:18.457Z' })).toBe(0)
  })
})

describe(snippetText.name, () => {
  it('removes a leading slash command and quote marks from a prompt, not from a summary', () => {
    expect(snippetText('/spec-lite fix the login form', SnippetSource.Prompt, 'Login')).toBe('fix the login form')
    expect(snippetText('> The builder had counted them.', SnippetSource.Prompt, 'Other')).toBe(
      'The builder had counted them.',
    )
    expect(snippetText('/keep this', SnippetSource.Summary, 'Other')).toBe('/keep this')
  })

  it('removes the title from a prompt only when the rest starts at a word', () => {
    expect(snippetText('Fix the login form', SnippetSource.Prompt, 'Fix the login form')).toBe('')
    expect(snippetText('Fix the login form then run the tests', SnippetSource.Prompt, 'Fix the login form')).toBe(
      '…then run the tests',
    )
    expect(snippetText('Find the issue because the ids conflict', SnippetSource.Prompt, 'Find the issue beca…')).toBe(
      '…because the ids conflict',
    )
    expect(snippetText('Fix the login form. Then run the tests.', SnippetSource.Prompt, 'Fix the login form')).toBe(
      'Fix the login form. Then run the tests.',
    )
  })

  it('keeps a reply whole, also when it starts with the title (Codex session adc515e9)', () => {
    expect(snippetText('Hi! What would you like to work on?', SnippetSource.Reply, 'hi')).toBe(
      'Hi! What would you like to work on?',
    )
  })
})
