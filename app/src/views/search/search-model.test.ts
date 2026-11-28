import { describe, expect, it } from 'vitest'
import {
  createLoadGate,
  groupBySession,
  kindCountText,
  MatchKind,
  openIds,
  pageInfo,
  parseSessionHit,
  partKindText,
  setOpen,
  snippetPieces,
  unescapeSnippet,
} from './search-model'

describe('snippetPieces', () => {
  it('marks every match and ignores case', () => {
    expect(snippetPieces('Migration failed. MIGRATION retried.', 'migration')).toEqual([
      { text: 'Migration', match: true },
      { text: ' failed. ', match: false },
      { text: 'MIGRATION', match: true },
      { text: ' retried.', match: false },
    ])
  })

  it('treats the needle as text, not as a pattern', () => {
    expect(snippetPieces('a.b axb', 'a.b')).toEqual([
      { text: 'a.b', match: true },
      { text: ' axb', match: false },
    ])
  })

  it('keeps the original offsets when case folding changes the length', () => {
    const pieces = snippetPieces('İstanbul and istanbul', 'istanbul')
    expect(pieces.map((piece) => piece.text).join('')).toBe('İstanbul and istanbul')
    expect(pieces.filter((piece) => piece.match).map((piece) => piece.text)).toContain('istanbul')
  })

  it('returns one plain piece for an empty needle', () => {
    expect(snippetPieces('text', '')).toEqual([{ text: 'text', match: false }])
    expect(snippetPieces('', 'x')).toEqual([])
  })
})

describe('partKindText', () => {
  it('names tool input with its tool, as the old explorer did', () => {
    expect(partKindText({ part_type: 'tool_call', tool_name: 'Bash' })).toBe('Tool input: Bash')
    expect(partKindText({ part_type: 'tool_call', tool_name: '' })).toBe('Tool input')
    expect(partKindText({ part_type: 'tool_result' })).toBe('Tool output')
    expect(partKindText({ part_type: 'text', role: 'user' })).toBe('Prompt')
    expect(partKindText({ part_type: 'text', role: 'assistant' })).toBe('Reply')
    expect(partKindText({ part_type: 'text', role: 'system' })).toBe('Other text')
  })
})

describe('pageInfo', () => {
  it('counts from 1 and rounds the pages up', () => {
    expect(pageInfo(0, 50, 120, 50)).toEqual({ first: 1, last: 50, total: 120, pages: 3 })
    expect(pageInfo(2, 20, 120, 50)).toEqual({ first: 101, last: 120, total: 120, pages: 3 })
  })

  it('has one page and no range without a match', () => {
    expect(pageInfo(0, 0, 0, 50)).toEqual({ first: 0, last: 0, total: 0, pages: 1 })
  })
})

describe(unescapeSnippet.name, () => {
  it('turns stored escapes into the characters they stand for', () => {
    expect(unescapeSnippet(String.raw`one\ntwo\t\"three\" \\(uncached\\)`)).toBe('one\ntwo "three" \\(uncached\\)')
  })

  it('keeps text without escapes as it is', () => {
    expect(unescapeSnippet('plain text')).toBe('plain text')
  })
})

describe(groupBySession.name, () => {
  it('groups by session in the order of first match and keeps the page order inside a group', () => {
    const rows = [
      { id: 1, s: 'a' },
      { id: 2, s: 'b' },
      { id: 3, s: 'a' },
    ]
    expect(groupBySession(rows, (row) => row.s)).toEqual([
      { sessionId: 'a', rows: [rows[0], rows[2]] },
      { sessionId: 'b', rows: [rows[1]] },
    ])
  })
})

describe('parseSessionHit', () => {
  const row = {
    session_id: 'child-1',
    root_session_id: 'root-1',
    project: 'storefront',
    host: 'workstation',
    harness: 'claude-code',
    model: 'claude-opus-5-5',
    first_ts: '2026-11-19 10:00:00.000',
    last_ts: '2026-11-19 11:00:00.000',
    matches: '7',
    prompts: '2',
    replies: '0',
    thinking: '1',
    tool_inputs: '3',
    tool_outputs: '1',
    other_matches: '0',
    tools: ['Bash', 'Read'],
    top: [
      ['2026-11-19 11:00:00.000', 'p2', 'assistant', 'tool_call', 'Bash', '…git status…'],
      {
        ts: '2026-11-19 10:30:00.000',
        part_uid: 'p1',
        role: 'user',
        part_type: 'text',
        tool_name: '',
        snippet: 'run the migration',
      },
    ],
    total_matches: '19418',
    total_sessions: 1271,
  }

  it('reads the counts by part type, in reading order, without the empty types', () => {
    const hit = parseSessionHit(row)
    expect(hit?.kinds).toEqual([
      { kind: MatchKind.Prompt, count: 2, text: '2 prompts' },
      { kind: MatchKind.Thinking, count: 1, text: '1 thinking part' },
      { kind: MatchKind.ToolInput, count: 3, text: '3 tool inputs' },
      { kind: MatchKind.ToolOutput, count: 1, text: '1 tool output' },
    ])
    expect(hit?.matches).toBe(7)
    expect(hit?.totalMatches).toBe(19418)
    expect(hit?.totalSessions).toBe(1271)
  })

  it('reads the newest matches from array and object tuples, with the session ids of a search.sql row', () => {
    expect(parseSessionHit(row)?.top).toEqual([
      {
        ts: '2026-11-19 11:00:00.000',
        part_uid: 'p2',
        role: 'assistant',
        part_type: 'tool_call',
        tool_name: 'Bash',
        snippet: '…git status…',
        session_id: 'child-1',
        root_session_id: 'root-1',
      },
      {
        ts: '2026-11-19 10:30:00.000',
        part_uid: 'p1',
        role: 'user',
        part_type: 'text',
        tool_name: '',
        snippet: 'run the migration',
        session_id: 'child-1',
        root_session_id: 'root-1',
      },
    ])
  })

  it('uses the session as its own root when the row has no root, and drops a row without a session', () => {
    expect(parseSessionHit({ ...row, root_session_id: '' })?.rootId).toBe('child-1')
    expect(parseSessionHit({ ...row, session_id: '' })).toBeNull()
  })

  it('names one and many of each part type', () => {
    expect(kindCountText(MatchKind.Reply, 1)).toBe('1 reply')
    expect(kindCountText(MatchKind.Reply, 1200)).toBe('1,200 replies')
    expect(kindCountText(MatchKind.Other, 2)).toBe('2 other parts')
  })
})

describe('open rows', () => {
  it('reads the comma-joined ids without repeats', () => {
    expect(openIds(undefined)).toEqual([])
    expect(openIds('a,b,a')).toEqual(['a', 'b'])
  })

  it('adds an opened row at the end and removes a closed row, and leaves the URL when none is open', () => {
    expect(setOpen(undefined, 'a', true)).toBe('a')
    expect(setOpen('a,b', 'a', true)).toBe('b,a')
    expect(setOpen('a,b', 'a', false)).toBe('b')
    expect(setOpen('a', 'a', false)).toBeUndefined()
  })
})

describe(createLoadGate.name, () => {
  it('runs at most the limit, and starts the waiting keys in request order', () => {
    const gate = createLoadGate(2)
    let changes = 0
    gate.subscribe(() => changes++)
    for (const key of ['a', 'b', 'c', 'd']) gate.request(key)
    expect(['a', 'b', 'c', 'd'].map(gate.allows)).toEqual([true, true, false, false])
    gate.release('a')
    expect(['a', 'b', 'c', 'd'].map(gate.allows)).toEqual([false, true, true, false])
    expect(changes).toBe(5)
  })

  it('ignores a repeated request, and drops a waiting key that leaves', () => {
    const gate = createLoadGate(1)
    gate.request('a')
    gate.request('a')
    gate.request('b')
    gate.request('c')
    gate.release('b')
    gate.release('a')
    expect(gate.allows('c')).toBe(true)
    expect(gate.allows('b')).toBe(false)
  })
})
