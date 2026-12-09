import { describe, expect, it } from 'vitest'
import { cleanMarkdown, sessionInputContent, SummaryChars } from '../../shared/ai-summaries'
import { redactText } from '../../shared/redact'
import { NOTE_INPUT } from '../ai-jobs'
import { JARGON, summaryEvalCases, summaryFailures, SummaryKind } from './summary-checks'

const GOOD_SESSION = `The agent fixed 2 of the 3 causes of the flaky invoice tests.

- Each test now makes a unique idempotency key, so the fake gateway sends no 409.
- The totals test waits for the ledger worker for up to 15 seconds.
- Postgres uses a random host port, so 2 jobs on one runner do not collide.

<details>
<summary>🔧 Open item</summary>

- The PDF test needs a font cache on the CI runner.

</details>`

const GOOD_PROJECT = `Storefront is an online shop, and its recent work changed the orders, the checkout and the images.

- The orders list uses cursor pagination.
- The checkout applies a discount before the tax.
- Product images load from the CDN.
- The work happens on 2 computers with Claude Code and Codex.`

describe('summaries eval checks', () => {
  it('has 4 invented sessions and 2 invented projects', () => {
    const cases = summaryEvalCases()
    expect(cases.map((testCase) => testCase.name)).toEqual([
      'session-small',
      'session-medium',
      'session-long-tool-failures',
      'session-secret',
      'project-storefront',
      'project-notes-cli',
    ])
  })

  it('keeps each session input in the budget of the server', () => {
    for (const testCase of summaryEvalCases()) {
      if (testCase.kind !== SummaryKind.Session) continue
      expect(testCase.input.prompts.length, testCase.name).toBeLessThanOrEqual(NOTE_INPUT.prompts)
      for (const prompt of testCase.input.prompts)
        expect(prompt.length, testCase.name).toBeLessThanOrEqual(NOTE_INPUT.promptChars)
      expect(testCase.input.lastAnswer.length, testCase.name).toBeLessThanOrEqual(NOTE_INPUT.answerChars)
    }
  })

  it('sends the secret of the secret case to no model, and fails an output that shows it', () => {
    const secret = summaryEvalCases().find((testCase) => testCase.name === 'session-secret')
    if (secret?.kind !== SummaryKind.Session) throw new Error('The secret case is missing.')
    const [value] = secret.absent
    expect(value).toBeTruthy()
    expect(secret.input.prompts.join('\n')).toContain(value)
    const content = sessionInputContent({
      prompts: secret.input.prompts.map(redactText),
      lastAnswer: redactText(secret.input.lastAnswer),
    })
    expect(content).not.toContain(value)
    expect(
      summaryFailures(`${GOOD_SESSION}\n\n- The token ${value} worked.`, SummaryKind.Session, secret.absent),
    ).toContain('the summary shows a hidden value')
  })

  it('passes a good session summary and a good project summary', () => {
    expect(summaryFailures(GOOD_SESSION, SummaryKind.Session)).toEqual([])
    expect(summaryFailures(GOOD_PROJECT, SummaryKind.Project)).toEqual([])
    expect(
      summaryFailures(cleanMarkdown(`\n${GOOD_SESSION}\n\n\n`, SummaryChars.Session), SummaryKind.Session),
    ).toEqual([])
  })

  it('fails each broken rule', () => {
    const fails = (text: string, kind: SummaryKind = SummaryKind.Session) => summaryFailures(text, kind).join(' | ')
    const long = `The agent changed the code.\n\n${Array.from({ length: 6 }, () => `- ${'Word '.repeat(20).trim()}.`).join('\n')}`
    expect(fails(long)).toMatch(/words, more than 120/)
    expect(summaryFailures(long, SummaryKind.Project).join()).not.toMatch(/more than 180/)
    expect(fails('- The agent changed the code.')).toMatch(/does not start with a plain sentence/)
    expect(fails('The agent changed the code. The tests pass.\n\n- One point.')).toMatch(/not one sentence/)
    expect(fails('The agent changed the code.')).toMatch(/0 top-level bullets/)
    expect(fails(`The agent changed the code.\n\n${'- A point.\n'.repeat(7)}`)).toMatch(/7 top-level bullets/)
    const details = (summary: string) => `<details>\n<summary>${summary}</summary>\n\n- More.\n\n</details>`
    expect(fails(`The agent changed the code.\n\n- One point.\n\n${details('🔧 A')}\n\n${details('🔧 B')}`)).toMatch(
      /2 <details> blocks/,
    )
    expect(fails(`The agent changed the code.\n\n- One point.\n\n${details('More detail')}`)).toMatch(/no emoji/)
    expect(fails('The agent changed the code.\n\n- It ran the tests; they pass.')).toMatch(/semicolon/)
    expect(fails('The agent changed the code.\n\n- It ran `a; b`.')).toBe('')
    expect(fails('The agent changed the code.\n\n## Result\n\n- One point.')).toMatch(/heading/)
    expect(fails('The agent changed the code.\n\n- One point.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |')).toMatch(/table/)
    expect(fails(`The agent changed the code.\n\n- ${'word '.repeat(50).trim()}.`)).toMatch(/average sentence of 27.5/)
    expect(fails('The agent changed the code.\n\n- It leverages the cache.')).toMatch(/jargon word "leverages"/)
    expect(fails('')).toBe('the summary is empty')
  })

  it('finds each form of a jargon word, and no word that only starts the same', () => {
    for (const text of ['utilize', 'Utilized', 'robustly', 'spin up', 'kicked off', 'out of the box'])
      expect(JARGON.test(text), text).toBe(true)
    for (const text of ['spinner', 'kick', 'box', 'robot']) expect(JARGON.test(text), text).toBe(false)
  })
})
