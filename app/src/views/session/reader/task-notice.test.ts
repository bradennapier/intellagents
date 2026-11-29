import { describe, expect, test } from 'vitest'
import { isFailedStatus, parseTaskNotice, TaskKind, TaskStatus, usageLabel } from './task-notice'

/** Invented notices in the 5 shapes that Claude Code writes (spec transcript-agent-cards, measurement M7). */
const COMMAND = [
  '<task-notification>',
  '<task-id>b7k2m9q4x</task-id>',
  '<tool-use-id>toolu_01DemoCommandCall0000000</tool-use-id>',
  '<output-file>/home/alex/.claude/tasks/b7k2m9q4x.output</output-file>',
  '<status>completed</status>',
  '<summary>Background command "Run the unit tests" completed (exit code 0)</summary>',
  '</task-notification>',
].join('\n')

const WORKFLOW = [
  '<task-notification>',
  '<task-id>w4q8z1c6v</task-id>',
  '<tool-use-id>toolu_01DemoWorkflowCall000000</tool-use-id>',
  '<output-file>/home/alex/.claude/tasks/w4q8z1c6v.output</output-file>',
  '<status>completed</status>',
  '<summary>Dynamic workflow "Review the checkout" completed</summary>',
  '<result>{"report": "# Findings\\n- <status>failed</status> is text here"}</result>',
  '<diagnostics>Per-agent results: /home/alex/.claude/runs/journal.jsonl</diagnostics>',
  '<usage><agent_count>6</agent_count><agents_done>5</agents_done><agents_error>1</agents_error><subagent_tokens>1200345</subagent_tokens><tool_uses>87</tool_uses><duration_ms>654321</duration_ms></usage>',
  '</task-notification>',
].join('\n')

const STOPPED_RUN = [
  '<task-notification>',
  '<task-id>w0n3s7d2p</task-id>',
  '<tool-use-id>toolu_01DemoStoppedRun00000000</tool-use-id>',
  '<status>stopped</status>',
  '<summary>Background workflow "checkout-review" stopped</summary>',
  '<note>No completion record was found for it.</note>',
  '</task-notification>',
].join('\n')

const STOPPED_SHELLS = [
  '<task-notification>',
  '<task-id>b1a2b3c4d</task-id>',
  '<task-id>b5e6f7g8h</task-id>',
  '<task-id>__orphan_summary__:shell</task-id>',
  '<status>stopped</status>',
  "<summary>2 background shell command tasks didn't finish before the session ended</summary>",
  '<note>They have been marked stopped.</note>',
  '</task-notification>',
].join('\n')

const AGENT = [
  '<task-notification>',
  '<task-id>a1b2c3d4e5f6a7b8c</task-id>',
  '<tool-use-id>toolu_01DemoAgentCall000000000</tool-use-id>',
  '<output-file>/home/alex/.claude/tasks/a1b2c3d4e5f6a7b8c.output</output-file>',
  '<status>completed</status>',
  '<summary>Agent "Check the copy" finished</summary>',
  '<note>A task-notification fires each time this agent stops.</note>',
  '<result>The copy is consistent.</result>',
  '<usage>subagent_tokens: 43210\ntool_uses: 2\nduration_ms: 62000</usage>',
  '</task-notification>',
].join('\n')

describe('parseTaskNotice', () => {
  test('a background command gives its ids, file, status and summary', () => {
    const notice = parseTaskNotice(COMMAND)
    expect(notice).toMatchObject({
      kind: TaskKind.Command,
      taskIds: ['b7k2m9q4x'],
      toolUseId: 'toolu_01DemoCommandCall0000000',
      outputFile: '/home/alex/.claude/tasks/b7k2m9q4x.output',
      status: TaskStatus.Completed,
      result: '',
      resultCut: false,
      usage: null,
    })
  })

  test('a workflow notice keeps tag-like text inside its result and reads the usage sub-tags', () => {
    const notice = parseTaskNotice(WORKFLOW)
    expect(notice?.kind).toBe(TaskKind.Workflow)
    expect(notice?.status).toBe(TaskStatus.Completed)
    expect(notice?.result).toContain('<status>failed</status> is text here')
    expect(notice?.diagnostics).toContain('journal.jsonl')
    expect([...(notice?.usage ?? [])]).toEqual([
      ['agent_count', 6],
      ['agents_done', 5],
      ['agents_error', 1],
      ['subagent_tokens', 1200345],
      ['tool_uses', 87],
      ['duration_ms', 654321],
    ])
    expect(notice?.extra).toEqual([])
  })

  test('a stopped run gives its note and no result', () => {
    const notice = parseTaskNotice(STOPPED_RUN)
    expect(notice).toMatchObject({ kind: TaskKind.Workflow, status: TaskStatus.Stopped, result: '' })
    expect(notice?.note).toBe('No completion record was found for it.')
  })

  test('a notice about several shells drops the internal marker and has no call', () => {
    const notice = parseTaskNotice(STOPPED_SHELLS)
    expect(notice?.taskIds).toEqual(['b1a2b3c4d', 'b5e6f7g8h'])
    expect(notice?.toolUseId).toBe('')
    expect(notice?.kind).toBe(TaskKind.Other)
  })

  test('an agent notice reads usage lines in the key: value form', () => {
    const notice = parseTaskNotice(AGENT)
    expect(notice?.kind).toBe(TaskKind.Agent)
    expect(notice?.result).toBe('The copy is consistent.')
    expect([...(notice?.usage ?? [])]).toEqual([
      ['subagent_tokens', 43210],
      ['tool_uses', 2],
      ['duration_ms', 62000],
    ])
  })

  test('a text cut inside the result keeps the head and the start of the result', () => {
    const cut = WORKFLOW.slice(0, WORKFLOW.indexOf('is text here'))
    const notice = parseTaskNotice(cut)
    expect(notice?.toolUseId).toBe('toolu_01DemoWorkflowCall000000')
    expect(notice?.resultCut).toBe(true)
    expect(notice?.result.startsWith('{"report"')).toBe(true)
    expect(notice?.usage).toBeNull()
  })

  test('a text cut inside a head tag drops the part of the closing tag', () => {
    const cut = COMMAND.slice(0, COMMAND.indexOf('</summary>') + 4)
    const notice = parseTaskNotice(cut)
    expect(notice?.summary).toBe('Background command "Run the unit tests" completed (exit code 0)')
    expect(notice?.result).toBe('')
  })

  test('a text cut inside the result drops a partial tag at its end', () => {
    const cut = AGENT.slice(0, AGENT.indexOf('</result>') + 3)
    expect(parseTaskNotice(cut)).toMatchObject({ result: 'The copy is consistent.', resultCut: true })
  })

  test('an unknown tag is listed once, with and without a result', () => {
    const extra = { tag: 'retry-hint', value: 'Run it again with resume.' }
    const stopped = STOPPED_RUN.replace(
      '</task-notification>',
      '<retry-hint>Run it again with resume.</retry-hint>\n</task-notification>',
    )
    expect(parseTaskNotice(stopped)?.extra).toEqual([extra])
    const done = AGENT.replace(
      '</task-notification>',
      '<retry-hint>Run it again with resume.</retry-hint>\n</task-notification>',
    )
    expect(parseTaskNotice(done)?.extra).toEqual([extra])
  })

  test('a tag inside the result is part of the result, not an extra tag', () => {
    expect(parseTaskNotice(WORKFLOW)?.extra).toEqual([])
  })

  test('other text is not a notice', () => {
    expect(parseTaskNotice('<system-reminder>x</system-reminder>')).toBeNull()
    expect(parseTaskNotice('Please read <task-notification> later')).toBeNull()
  })
})

test('failed and killed take the error tone, other statuses do not', () => {
  expect(isFailedStatus(TaskStatus.Failed)).toBe(true)
  expect(isFailedStatus(TaskStatus.Killed)).toBe(true)
  expect(isFailedStatus(TaskStatus.Stopped)).toBe(false)
  expect(isFailedStatus(TaskStatus.Completed)).toBe(false)
})

test('a usage key without a label shows in words', () => {
  expect(usageLabel('tool_uses')).toBe('tool calls')
  expect(usageLabel('agents_retried')).toBe('agents retried')
})
