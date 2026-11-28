import { describe, expect, it } from 'vitest'
import { hookDetails } from './hook-event'
import { buildItems, PartType, transcriptRowSchema } from './transcript-model'

describe('recorded hook events', () => {
  it('shows the installed emitter and does not label an invocation as completed', () => {
    const hook = hookDetails({
      tool_name: 'Stop',
      tool_input: JSON.stringify({
        kind: 'invocation',
        source: 'collector',
        name: 'idb kick',
        launcher: '/usr/bin/python3',
        emitter: '/usr/local/bin/idb',
        version: '0.4.0',
      }),
      is_error: false,
    })
    expect(hook.outcome).toBe('Invoked')
    expect(hook.duration).toBeNull()
    expect(hook.details).toContainEqual(['Emitter path', '/usr/local/bin/idb'])
    expect(hook.details).toContainEqual(['Collector version', '0.4.0'])
  })

  it('retains a native error even when its tool call is in the same page', () => {
    const call = transcriptRowSchema.parse({ n: 1, part_type: PartType.ToolCall })
    const hook = transcriptRowSchema.parse({
      n: 2,
      part_type: PartType.Hook,
      call_n: 1,
      tool_name: 'PostToolUse',
      is_error: 1,
      tool_input: JSON.stringify({
        source: 'transcript',
        kind: 'hook_non_blocking_error',
        durationMs: '48',
        exitCode: '127',
      }),
    })
    expect(buildItems([call, hook]).map(({ row }) => row.n)).toEqual([1, 2])
    expect(hookDetails(hook)).toMatchObject({ outcome: 'Error', duration: 48, exitCode: 127 })
  })

  it('keeps fallback rows readable when the metadata is missing or incomplete', () => {
    expect(hookDetails({ tool_name: '', is_error: false, tool_input: '{' })).toEqual({
      event: 'Hook',
      outcome: 'Recorded',
      duration: null,
      exitCode: null,
      details: [],
    })
    expect(
      hookDetails({ tool_name: 'Stop', is_error: false, tool_input: '{"kind":"hook_success","exitCode":"0"}' }),
    ).toMatchObject({ outcome: 'Completed', exitCode: 0 })
  })
})
