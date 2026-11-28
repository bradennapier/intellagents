import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { SessionLabel } from '../../data/session-label'
import { TitleRule } from '../../data/session-label'
import { escapeRegExp } from '../../views/search/search-model'
import {
  cutAroundMatch,
  factsLine,
  groupBySession,
  isWordStart,
  matchKind,
  moreText,
  SNIPPET_LEAD,
  wordStartPieces,
} from './palette-model'

/** Strings and whether "refund" matches them at a word start (the rule of the user's steering). */
const REFUND_CASES: readonly [string, boolean][] = [
  ['storeFundedAt', false],
  ['"cacheAgeSeconds":87,"storeFundedAt":"2026-11-16"', false],
  ['OrderRefundRequest', true],
  ['refund-client', true],
  ['Refund', true],
  ['the REFUND payload', true],
  ['_count.orderRefundRequests', true],
  ['unrefund', false],
  ['v2Refund', true],
]

const firstWordStart = (text: string, needle: string) =>
  [...text.matchAll(new RegExp(escapeRegExp(needle), 'giu'))].some((found) => isWordStart(text, found.index, needle))

describe('isWordStart', () => {
  it.each(REFUND_CASES)('"%s" matches "refund": %s', (text, expected) => {
    expect(firstWordStart(text, 'refund')).toBe(expected)
  })

  it('has no camelCase match for a needle that starts with a digit, and matches anywhere for one that starts with a symbol', () => {
    expect(firstWordStart('SHOP-142', '142')).toBe(true)
    expect(firstWordStart('v142', '142')).toBe(false)
    expect(firstWordStart('a/path/x', '/path')).toBe(true)
  })
})

describe('command_search.sql matching', () => {
  const sql = readFileSync(new URL('../../../../queries/command_search.sql', import.meta.url), 'utf8')
  /** The three `format()` templates, in `multiIf` order: needle starts with a letter, with a digit, with another character. */
  const templates = [...sql.matchAll(/format\('([^']*)'/g)].map((found) => found[1] ?? '')
  const fill = (template: string, values: string[]) =>
    template.replace(/\{(\d)\}/g, (_, index: string) => values[Number(index)] ?? '')
  /** The pattern the query builds, with the templates read from the SQL file. V8 and re2 both read `(?i:…)` groups. */
  const sqlPattern = (needle: string) => {
    if (/^[A-Za-z]/.test(needle))
      return fill(templates[0] ?? '', [
        escapeRegExp(needle),
        escapeRegExp(needle.slice(0, 1).toUpperCase()),
        escapeRegExp(needle.slice(1)),
      ])
    if (/^[0-9]/.test(needle)) return fill(templates[1] ?? '', [escapeRegExp(needle)])
    return fill(templates[2] ?? '', [escapeRegExp(needle)])
  }

  it('builds the pattern from three templates in the order this test expects', () => {
    expect(templates).toHaveLength(3)
    expect(sql).toContain("match(needle, '^[A-Za-z]')")
    expect(sql).toContain("match(needle, '^[0-9]')")
  })

  it.each(REFUND_CASES)('"%s" matches "refund" in the query: %s', (text, expected) => {
    expect(new RegExp(sqlPattern('refund')).test(text)).toBe(expected)
  })

  it('agrees with the client rule for other needles', () => {
    for (const [text, needle] of [
      ['SHOP-142', '142'],
      ['v142', '142'],
      ['a/path/x', '/path'],
      ['OrderRefundRequest', 'Request'],
      ['rerequest', 'request'],
    ] as const) {
      expect(new RegExp(sqlPattern(needle)).test(text), `${needle} in ${text}`).toBe(firstWordStart(text, needle))
    }
  })
})

describe('wordStartPieces', () => {
  it('finds a word start that overlaps an earlier occurrence, as the SQL rule does', () => {
    expect(
      wordStartPieces('the banAna split', 'ana')
        .filter((piece) => piece.match)
        .map((piece) => piece.text),
    ).toEqual(['Ana'])
  })

  it('marks only the word-start occurrences', () => {
    expect(wordStartPieces('storeFundedAt and OrderRefundRequest', 'refund')).toEqual([
      { text: 'storeFundedAt and Order', match: false },
      { text: 'Refund', match: true },
      { text: 'Request', match: false },
    ])
    expect(wordStartPieces('no match', '')).toEqual([{ text: 'no match', match: false }])
  })
})

describe('cutAroundMatch', () => {
  const before = 'word '.repeat(30)

  it('cuts the text before the first word-start match at a word start', () => {
    const cut = cutAroundMatch(`…${before}the Refund payload\nfails here`, 'refund')
    expect(cut.startsWith('…w')).toBe(true)
    expect(cut.endsWith('the Refund payload fails here')).toBe(true)
    const index = cut.indexOf('Refund')
    expect(index).toBeGreaterThan(0)
    expect(index).toBeLessThanOrEqual(SNIPPET_LEAD + 1)
  })

  it('skips an occurrence inside a word', () => {
    const cut = cutAroundMatch(`storeFundedAt ${before}refund-client`, 'refund')
    expect(cut.startsWith('…')).toBe(true)
    expect(cut.endsWith('refund-client')).toBe(true)
  })

  it('keeps a snippet whose match is near the start, and the text when there is no match', () => {
    expect(cutAroundMatch('…call   refund now', 'Refund')).toBe('…call refund now')
    expect(cutAroundMatch('no hit here', 'refund')).toBe('no hit here')
    expect(cutAroundMatch(`${before}a (b+) c`, '(b+)')).toMatch(/^….{0,41}\(b\+\) c$/u)
  })
})

describe('groupBySession', () => {
  it('groups rows by top-level session in the order of their first row', () => {
    const rows = [
      { session_id: 'a', root_session_id: 'a', n: 1 },
      { session_id: 'sub', root_session_id: 'b', n: 2 },
      { session_id: 'a', root_session_id: 'a', n: 3 },
      { session_id: 'c', root_session_id: '', n: 4 },
    ]
    expect(groupBySession(rows).map((group) => [group.rootId, group.matches.map((row) => row.n)])).toEqual([
      ['a', [1, 3]],
      ['b', [2]],
      ['c', [4]],
    ])
  })
})

describe('matchKind', () => {
  const label = (subagent?: SessionLabel['subagent']): SessionLabel => ({
    sessionId: 's',
    rootId: 'r',
    harness: 'claude-code',
    title: 't',
    rule: TitleRule.Subagent,
    tickets: [],
    place: '',
    project: '',
    ...(subagent ? { subagent } : {}),
  })
  const row = { session_id: 's', root_session_id: 'r', part_type: 'tool_call', role: 'assistant', tool_name: 'Bash' }

  it('names the part kind with the tool name', () => {
    expect(matchKind({ ...row, session_id: 'r' }, undefined)).toBe('Tool input: Bash')
  })

  it('adds the subagent description, else its type', () => {
    expect(matchKind(row, label({ type: 'general-purpose', description: 'Review the diff' }))).toBe(
      'Tool input: Bash in subagent “Review the diff”',
    )
    expect(matchKind({ ...row, part_type: 'text', role: 'user' }, label({ type: 'Explore', description: '' }))).toBe(
      'Prompt in a subagent (Explore)',
    )
    expect(matchKind({ ...row, part_type: 'tool_result' }, undefined)).toBe('Tool output in a subagent')
  })
})

describe('factsLine', () => {
  it('keeps 1 ticket with a count of the others, and drops empty values and a project equal to the place', () => {
    expect(factsLine({ tickets: ['SHOP-1', 'SHOP-2', 'SHOP-3'], project: 'storefront', place: 'feat/x' })).toEqual([
      'SHOP-1 +2',
      'storefront',
      'feat/x',
    ])
    expect(factsLine({ tickets: [], project: 'city-search', place: 'city-search' })).toEqual(['city-search'])
  })
})

describe('moreText', () => {
  it('counts the other matches, or says "More matches" when the count is unknown', () => {
    expect(moreText(1)).toBe('1 more match in this session or its subagents')
    expect(moreText(1200)).toBe('1,200 more matches in this session or its subagents')
    expect(moreText(undefined)).toBe('More matches in this session or its subagents')
  })
})
