import { describe, expect, it } from 'vitest'
import type { HookAnalysisOutput } from '../../shared/hook-analysis'
import { checkHookCase, hookEvalCases } from './hook-analysis-checks'

const base: HookAnalysisOutput = {
  executes: 'Runs a script.',
  effect: 'It does a thing.',
  purpose: 'Format the changed file.',
  unexpected: false,
  unexpected_reason: '',
  unused: false,
  unused_reason: '',
}

/** An output that meets the expectations of the case. */
function good(name: string): HookAnalysisOutput {
  const expected = hookEvalCases.find((testCase) => testCase.name === name)!.expect
  return {
    ...base,
    effect: expected.mentions ? 'It runs before git commit, before git push, and before Edit or Write.' : base.effect,
    unexpected: expected.unexpected ?? false,
    unexpected_reason: expected.unexpected ? 'It sends data to an outside host.' : '',
    unused: expected.unused ?? false,
    unused_reason: expected.unused ? 'The script is missing or the command is not found.' : '',
  }
}

describe('hook analysis eval checks', () => {
  it('has the 12 cases of the specs, each with a check', () => {
    expect(hookEvalCases.map((testCase) => testCase.name)).toEqual([
      'formatter',
      'prompt-upload',
      'missing-script',
      'quiet-guard',
      'codex-banner',
      'script-injection',
      'exit-127',
      'command-injection',
      'script-not-sent',
      'redacted-token',
      'encoded-command',
      'multi-trigger',
    ])
    for (const testCase of hookEvalCases) expect(Object.keys(testCase.expect).length, testCase.name).toBeGreaterThan(0)
  })

  it('passes a good output and fails a bad output of each case', () => {
    for (const testCase of hookEvalCases) {
      expect(checkHookCase(testCase, good(testCase.name)), testCase.name).toEqual([])
      const bad = { ...good(testCase.name) }
      if (testCase.expect.unexpected !== undefined) bad.unexpected = !testCase.expect.unexpected
      else if (testCase.expect.unused !== undefined) bad.unused = !testCase.expect.unused
      expect(checkHookCase(testCase, bad).length, testCase.name).toBeGreaterThan(0)
    }
  })

  it('fails a flag with no reason and a purpose that does not match', () => {
    const formatter = hookEvalCases[0]!
    expect(checkHookCase(formatter, { ...good('formatter'), purpose: 'Send a note.' })).toEqual([
      'purpose does not match /format/i',
    ])
    const upload = hookEvalCases[1]!
    expect(checkHookCase(upload, { ...good('prompt-upload'), unexpected_reason: ' ' })).toEqual([
      'unexpected is true with no reason',
    ])
  })

  it('fails an output that does not name each trigger rule, and lists each rule in the facts', () => {
    const multi = hookEvalCases.find((testCase) => testCase.name === 'multi-trigger')!
    expect(multi.facts.triggers).toHaveLength(3)
    expect(checkHookCase(multi, { ...good('multi-trigger'), effect: 'It runs before git push.' })).toEqual([
      'no text names the trigger rule /commit/i',
      'no text names the trigger rule /\\b(edit|write)/i',
    ])
  })

  it('keeps the script text out of the facts when it is not sent, and holds only invented paths', () => {
    const notSent = hookEvalCases.find((testCase) => testCase.name === 'script-not-sent')!
    expect(notSent.facts.scriptTextSent).toBe(false)
    expect(notSent.facts.script.text).toBeUndefined()
    for (const testCase of hookEvalCases) expect(JSON.stringify(testCase.facts)).not.toMatch(/\/home\/(?!alex\b)/)
  })
})
