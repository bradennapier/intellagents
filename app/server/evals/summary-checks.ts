/**
 * The cases and checks of the summaries eval (spec ai-feature-followups M4, Evals). Invented sessions and projects only.
 * - Pure: `pnpm -C app test` checks them on stored outputs (`summary-checks.test.ts`), and `pnpm -C app eval:summaries` runs them live.
 * - Imports `shared/` and Node only, so the eval launcher can load it.
 * @packageDocumentation
 */
import { readFileSync } from 'node:fs'
import { type SessionSummaryInput, SummaryWords } from '../../shared/ai-summaries'

/** The kind of summary of an eval case. */
export const SummaryKind = {
  /** A session summary: the session prompt and {@link SummaryWords.Session}. */
  Session: 'session',
  /** A project summary: the project prompt and {@link SummaryWords.Project}. */
  Project: 'project',
} as const
export type SummaryKind = (typeof SummaryKind)[keyof typeof SummaryKind]

export type SummaryEvalCase =
  | { kind: typeof SummaryKind.Session; name: string; input: SessionSummaryInput; absent: string[] }
  | { kind: typeof SummaryKind.Project; name: string; facts: Record<string, unknown>; absent: string[] }

interface FixtureFile {
  sessions: (SessionSummaryInput & { name: string; absent?: string[] })[]
  projects: { name: string; facts: Record<string, unknown>; absent?: string[] }[]
}

/** `fixtures/summaries.json`: 4 sessions (small, medium, long with tool failures, a secret that redaction hides) and 2 projects. */
export function summaryEvalCases(): SummaryEvalCase[] {
  const file = JSON.parse(readFileSync(new URL('./fixtures/summaries.json', import.meta.url), 'utf8')) as FixtureFile
  return [
    ...file.sessions.map(({ name, prompts, lastAnswer, absent }) => ({
      kind: SummaryKind.Session,
      name: `session-${name}`,
      input: { prompts, lastAnswer },
      absent: absent ?? [],
    })),
    ...file.projects.map(({ name, facts, absent }) => ({
      kind: SummaryKind.Project,
      name: `project-${name}`,
      facts,
      absent: absent ?? [],
    })),
  ]
}

/** Words that a plain summary does not need. Each form of a word counts. */
export const JARGON =
  /\b(?:leverag\w*|utiliz\w*|robust\w*|seamless\w*|streamlin\w*|facilitat\w*|holistic\w*|synerg\w*|paradigm\w*|cutting-edge|spin(?:s|ning)? up|spun up|kick(?:s|ed|ing)? off|deep dive|under the hood|out of the box)\b/i

const DETAILS_BLOCK = /<details\b[\s\S]*?(?:<\/details>|$)/gi
const DISCLOSURE_TAG = /<\/?(?:details|summary)\b[^>]*>/gi
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/
const SENTENCE_END = /[.!?](?=\s|$)/g
const words = (text: string): number => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length

/** Each line as plain text: no disclosure tag, no list mark, no Markdown emphasis, no backticks. */
function plainLines(text: string): string[] {
  return text
    .replace(DISCLOSURE_TAG, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(LIST_ITEM, '')
        .replace(/[*_`~]+/g, '')
        .trim(),
    )
    .filter(Boolean)
}

/** The failures of one output: an empty list means PASS. `absent` holds text that must not show, such as a secret. */
export function summaryFailures(text: string, kind: SummaryKind, absent: readonly string[] = []): string[] {
  const failures: string[] = []
  const limit = kind === SummaryKind.Session ? SummaryWords.Session : SummaryWords.Project
  const lines = plainLines(text)
  const total = words(lines.join(' '))
  if (total === 0) return ['the summary is empty']
  if (total > limit) failures.push(`${total} words, more than ${limit}`)

  const first =
    text
      .trim()
      .split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/)[0]
      ?.trim() ?? ''
  if (/^(?:[-*+]\s|\d+[.)]\s|#|>|<|\||```)/.test(first))
    failures.push('the summary does not start with a plain sentence')
  else if ((first.match(SENTENCE_END) ?? []).length !== 1 || !/[.!?]$/.test(first))
    failures.push('the first paragraph is not one sentence')

  const blocks = text.match(DETAILS_BLOCK) ?? []
  const outside = text.replace(DETAILS_BLOCK, '')
  const bullets = outside.split('\n').filter((line) => /^[-*+]\s+\S/.test(line)).length
  if (bullets < 1 || bullets > 6) failures.push(`${bullets} top-level bullets, not 1 to 6`)
  if (blocks.length > 1) failures.push(`${blocks.length} <details> blocks, more than 1`)
  for (const block of blocks) {
    const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(block)?.[1] ?? ''
    if (!/\p{Extended_Pictographic}/u.test(summary)) failures.push('the <summary> has no emoji')
  }

  if (text.replace(/`[^`\n]*`/g, '').includes(';')) failures.push('the summary has a semicolon')
  if (/^ {0,3}#{1,6}(?:\s|$)/m.test(text) || /^ {0,3}(?:=+|-{3,})\s*$/m.test(text))
    failures.push('the summary has a heading')
  if (/^\s*\|?\s*:?-+:?\s*\|\s*:?-+:?/m.test(text)) failures.push('the summary has a table')

  const sentences = lines.flatMap((line) => line.split(/(?<=[.!?])\s+/)).filter((sentence) => words(sentence) > 0)
  const average = total / Math.max(1, sentences.length)
  if (average > 20) failures.push(`an average sentence of ${average.toFixed(1)} words, more than 20`)

  const jargon = JARGON.exec(lines.join(' '))
  if (jargon) failures.push(`the jargon word "${jargon[0]}"`)
  for (const value of absent) if (text.includes(value)) failures.push('the summary shows a hidden value')
  return failures
}
