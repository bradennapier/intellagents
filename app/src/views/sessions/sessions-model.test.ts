import { describe, expect, it } from 'vitest'
import { sessionsSearchSchema, SessionGrouping } from './search'
import {
  autoOpenIds,
  cachedShare,
  childNest,
  groupMembers,
  groupOpenPatch,
  groupTotals,
  groupTree,
  ListFit,
  listFitCss,
  listFitSteps,
  matchNote,
  openGroups,
  railLayers,
  rangeNote,
  rangeParams,
  ROW_CHROME_REM,
  sessionGrouping,
  SessionSort,
  sortAnnouncement,
  statColumns,
  TITLE_MIN_REM,
} from './sessions-model'

describe('sessions ranges', () => {
  it('says nothing without a range', () => {
    expect(rangeNote({})).toBeNull()
    expect(rangeParams({ max_subagents: 0 })).toEqual({})
  })

  it('names each bound, and "or more" without an upper bound', () => {
    expect(rangeNote({ min_subagents: 2, max_subagents: 5, min_tool_calls: 100 })).toBe(
      'Only session trees with subagents from 2 below 5 and tool calls from 100 or more.',
    )
    expect(rangeNote({ max_duration_s: 3600 })).toMatch(/^Only session trees with duration below /)
    expect(rangeParams({ min_subagents: 2, max_subagents: 0 })).toEqual({ min_subagents: 2 })
  })

  it('announces time sorts as newest and oldest', () => {
    expect(sortAnnouncement(SessionSort.LastTs, false)).toBe('Sorted by Last activity, newest first')
    expect(sortAnnouncement(SessionSort.OutputTokens, true)).toBe('Sorted by Output, smallest first')
  })
})

describe(statColumns.name, () => {
  it('shows Last activity, Duration, Tool calls, Errors, Fresh tokens, Cache reads, then Cached %', () => {
    expect(statColumns(SessionSort.LastTs).map((column) => column.key)).toEqual([
      SessionSort.LastTs,
      SessionSort.DurationS,
      SessionSort.ToolCalls,
      SessionSort.ToolErrors,
      SessionSort.FreshTokens,
      SessionSort.CacheReadTokens,
      SessionSort.CacheHitRate,
    ])
  })

  it('keeps Cached % last for a sort key that has its own column', () => {
    for (const sort of [
      SessionSort.FreshTokens,
      SessionSort.CacheReadTokens,
      SessionSort.CacheHitRate,
      SessionSort.ToolErrors,
    ]) {
      expect(statColumns(sort).at(-1)?.key).toBe(SessionSort.CacheHitRate)
    }
  })

  it('shows the value of a sort key without a column in the place of Cached %', () => {
    for (const sort of [
      SessionSort.AvgContextTokens,
      SessionSort.Requests,
      SessionSort.Subagents,
      SessionSort.OutputTokens,
      SessionSort.Prompts,
      SessionSort.FirstTs,
    ]) {
      expect(statColumns(sort).at(-1)?.key).toBe(sort)
      expect(statColumns(sort)).toHaveLength(7)
    }
  })

  it('drops Duration first, then Tool calls, and keeps the token columns', () => {
    const drops = Object.fromEntries(statColumns(SessionSort.LastTs).map((column) => [column.key, column.drop]))
    expect(drops).toEqual({
      [SessionSort.LastTs]: 0,
      [SessionSort.DurationS]: 1,
      [SessionSort.ToolCalls]: 2,
      [SessionSort.ToolErrors]: 0,
      [SessionSort.FreshTokens]: 0,
      [SessionSort.CacheReadTokens]: 0,
      [SessionSort.CacheHitRate]: 0,
    })
  })
})

describe(cachedShare.name, () => {
  it('is the cache reads over the whole input side', () => {
    expect(cachedShare(100, 900, 0)).toBe(0.9)
    expect(cachedShare(524, 100_815_685, 615_597)).toBeCloseTo(0.993926, 6)
  })

  it('has no value for a session with no input', () => {
    expect(cachedShare(0, 0, 0)).toBeNull()
  })
})

describe(listFitSteps.name, () => {
  it('hides Duration, then Tool calls, then changes to cards, from the real column widths', () => {
    expect(listFitSteps(statColumns(SessionSort.LastTs), SessionSort.LastTs)).toEqual([
      { below: ROW_CHROME_REM + TITLE_MIN_REM + 47.75, fit: ListFit.Drop1 },
      { below: ROW_CHROME_REM + TITLE_MIN_REM + 39.75, fit: ListFit.Drop2 },
      { below: ROW_CHROME_REM + TITLE_MIN_REM + 34, fit: ListFit.Card },
    ])
  })

  it('never hides the sort column: its step is skipped and its width stays', () => {
    expect(listFitSteps(statColumns(SessionSort.DurationS), SessionSort.DurationS).map((step) => step.fit)).toEqual([
      ListFit.Drop2,
      ListFit.Card,
    ])
    const tools = listFitSteps(statColumns(SessionSort.ToolCalls), SessionSort.ToolCalls)
    expect(tools.map((step) => step.fit)).toEqual([ListFit.Drop1, ListFit.Card])
    expect(tools[1]?.below).toBe(ROW_CHROME_REM + TITLE_MIN_REM + 39.75)
  })

  it('takes the width of the sort-only last column', () => {
    const [first] = listFitSteps(statColumns(SessionSort.FirstTs), SessionSort.FirstTs)
    expect(first?.below).toBe(ROW_CHROME_REM + TITLE_MIN_REM + 41 + 8.5)
  })

  it('writes one container query per step, widest first, rounded up to 1 px', () => {
    const css = listFitCss([
      { below: 66.61, fit: ListFit.Drop1 },
      { below: 52.875, fit: ListFit.Card },
    ])
    expect(css.split('\n')).toEqual([
      '@container results-list (width < 66.625rem) { .sessions-list > table { --sl-fit: drop-1; } }',
      '@container results-list (width < 52.875rem) { .sessions-list > table { --sl-fit: card; } }',
    ])
  })
})

describe('sessions grouping params', () => {
  it('reads the grouping and the open groups, and drops values of another shape', () => {
    expect(sessionsSearchSchema.parse({ group: 'parent', open: 'a1b2,c3d4', closed: 'e5f6' })).toMatchObject({
      group: SessionGrouping.Parent,
      open: 'a1b2,c3d4',
      closed: 'e5f6',
    })
    expect(sessionsSearchSchema.parse({ group: 'tree', open: 'a b', closed: 'x;y' })).toMatchObject({
      group: undefined,
      open: undefined,
      closed: undefined,
    })
  })
})

/** A member row of `sessions_groups.sql` with the fields that the totals read. */
const member = (id: string, parent: string, fields: Record<string, unknown> = {}) => ({
  session_id: id,
  parent_id: parent,
  title: `Session ${id}`,
  first_ts: '2026-11-18T01:00:00.000Z',
  last_ts: '2026-11-18T02:00:00.000Z',
  duration_s: 3600,
  tool_calls: 10,
  tool_errors: 1,
  requests: 10,
  input_tokens: 100,
  cache_read_tokens: 900,
  cache_write_tokens: 0,
  output_tokens: 50,
  ...fields,
})

describe(sessionGrouping.name, () => {
  it('groups by parent session when the URL has no group', () => {
    expect(sessionGrouping({})).toBe(SessionGrouping.Parent)
    expect(sessionGrouping({ group: SessionGrouping.Parent })).toBe(SessionGrouping.Parent)
  })

  it('shows a flat list only when the reader chose None', () => {
    expect(sessionGrouping({ group: SessionGrouping.Flat })).toBe(SessionGrouping.Flat)
  })

  it('keeps a tag list flat, also with no group in the URL', () => {
    expect(sessionGrouping({ tag: 'release' })).toBe(SessionGrouping.Flat)
    expect(sessionGrouping({ tag: 'release', group: SessionGrouping.Parent })).toBe(SessionGrouping.Flat)
  })
})

describe(groupTotals.name, () => {
  it('adds up counts and durations, and takes the oldest start and the newest activity', () => {
    const totals = groupTotals([
      member('a', '', { first_ts: '2026-11-18T01:00:00.000Z', last_ts: '2026-11-18T02:00:00.000Z' }),
      member('b', 'a', { first_ts: '2026-11-19T01:00:00.000Z', last_ts: '2026-11-20T03:00:00.000Z', duration_s: 60 }),
    ])
    expect(totals).toMatchObject({
      first_ts: '2026-11-18T01:00:00.000Z',
      last_ts: '2026-11-20T03:00:00.000Z',
      duration_s: 3660,
      tool_calls: 20,
      tool_errors: 2,
      fresh_tokens: 300,
    })
  })

  it('computes cached % from the summed token parts, not from an average of the rates', () => {
    const totals = groupTotals([
      member('a', '', { input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 1000, requests: 1 }),
      member('b', 'a', { input_tokens: 0, cache_read_tokens: 9000, cache_write_tokens: 0, requests: 9 }),
    ])
    expect(totals.cache_hit_rate).toBe(0.9)
    expect(totals.avg_context_tokens).toBe(1000)
  })
})

describe(groupTree.name, () => {
  const head = { ...member('a', ''), tool_calls: 999 }

  it('nests each child session under its parent, several levels deep, oldest first', () => {
    const tree = groupTree(head, [
      member('a', ''),
      member('c', 'b', { first_ts: '2026-11-19T05:00:00.000Z' }),
      member('b', 'a', { first_ts: '2026-11-19T01:00:00.000Z' }),
      member('d', 'a', { first_ts: '2026-11-18T09:00:00.000Z' }),
    ])
    expect(tree.size).toBe(4)
    expect(tree.row.tool_calls).toBe(999)
    expect(tree.children.map((node) => node.row.session_id)).toEqual(['d', 'b'])
    const b = tree.children[1]
    expect(b?.children.map((node) => node.row.session_id)).toEqual(['c'])
    expect(b?.row.tool_calls).toBe(20)
    expect(b?.size).toBe(2)
    expect(tree.children[0]?.row.tool_calls).toBe(10)
  })

  it('nests a member whose parent is not in the group, or that is in a loop, under the head', () => {
    const tree = groupTree(head, [member('x', 'missing'), member('p', 'q'), member('q', 'p')])
    expect(tree.size).toBe(4)
    const ids = (node: { row: { session_id?: unknown }; children: readonly unknown[] }): unknown[] => [
      node.row.session_id,
      ...node.children.flatMap((kid) => ids(kid as typeof node)),
    ]
    expect(ids(tree).sort()).toEqual(['a', 'p', 'q', 'x'])
  })

  it('has no children for a group of one session', () => {
    expect(groupTree(head, [])).toEqual({ row: head, children: [], size: 1, levels: 0, matched: true })
  })

  it('counts the levels and reads the match of each session, the head from its own member row', () => {
    const tree = groupTree(head, [
      member('a', '', { matched: 0 }),
      member('b', 'a', { matched: 1 }),
      member('c', 'b', { matched: 0 }),
      member('d', 'a'),
    ])
    expect(tree.levels).toBe(2)
    expect(tree.matched).toBe(false)
    expect(tree.children.map((node) => [node.row.session_id, node.matched, node.levels])).toEqual([
      ['b', true, 1],
      ['d', true, 0],
    ])
    expect(tree.children[0]?.children[0]?.matched).toBe(false)
  })
})

describe(autoOpenIds.name, () => {
  const head = member('a', '')
  /** a > b > c, and a > d: c matches the search alone. */
  const tree = groupTree(head, [
    member('a', '', { matched: 0 }),
    member('b', 'a', { matched: 0 }),
    member('c', 'b', { matched: 1 }),
    member('d', 'a', { matched: 0 }),
  ])

  it('opens each session above a match while a search narrows the list', () => {
    expect(autoOpenIds(tree, true).sort()).toEqual(['a', 'b'])
  })

  it('opens the path to a match when the head does not match, also with no search', () => {
    expect(autoOpenIds(tree, false).sort()).toEqual(['a', 'b'])
  })

  it('keeps a group closed when its head matches and nothing narrows the list', () => {
    const all = groupTree(head, [member('a', '', { matched: 1 }), member('b', 'a', { matched: 1 })])
    expect(autoOpenIds(all, false)).toEqual([])
    expect(autoOpenIds(all, true)).toEqual(['a'])
  })

  it('opens nothing in a group of one session', () => {
    expect(autoOpenIds(groupTree(head, []), true)).toEqual([])
  })
})

describe(groupOpenPatch.name, () => {
  it('opens a session: it goes to open and leaves closed', () => {
    expect(groupOpenPatch({ open: 'x', closed: 'a,y' }, 'a', true, true)).toEqual({ open: 'x,a', closed: 'y' })
  })

  it('closes a session that a match opens: it goes to closed, so it stays closed', () => {
    expect(groupOpenPatch({ open: 'a' }, 'a', false, true)).toEqual({ open: undefined, closed: 'a' })
  })

  it('closes a session that the reader opened: both params lose it', () => {
    expect(groupOpenPatch({ open: 'a,b', closed: 'a' }, 'a', false, false)).toEqual({ open: 'b', closed: undefined })
  })
})

describe(openGroups.name, () => {
  it('shows the sessions that the reader opened and the ones that a match opens, less the ones the reader closed', () => {
    expect([...openGroups({ open: 'x', closed: 'b' }, ['a', 'b'])].sort()).toEqual(['a', 'x'])
    expect([...openGroups({}, [])]).toEqual([])
  })
})

describe(railLayers.name, () => {
  it('draws no line past the last child session of the head', () => {
    expect(railLayers(childNest(undefined, 1, 1, 2))).toBe('none')
  })

  it('draws the own line from the elbow down while a later sibling follows', () => {
    const first = childNest(undefined, 2, 0, 2)
    expect(first).toEqual({ depth: 1, last: false, rails: [], levels: 2 })
    expect(railLayers(first)).toBe(
      'var(--sl-rail) calc(0.5 * var(--sl-indent-step)) var(--sl-elbow-end) / 1px 100% no-repeat',
    )
  })

  it('carries the line of each upper level that goes on, to the rows below it', () => {
    const nested = childNest(childNest(undefined, 2, 0, 2), 2, 0, 1)
    expect(nested).toEqual({ depth: 2, last: true, rails: [true], levels: 2 })
    expect(railLayers(nested)).toBe('var(--sl-rail) calc(0.5 * var(--sl-indent-step)) 0px / 1px 100% no-repeat')
    expect(railLayers(childNest(childNest(undefined, 2, 1, 2), 2, 0, 1))).toBe('none')
  })
})

describe(matchNote.name, () => {
  it('names the search first, then the ranges, and nothing when neither narrows the list', () => {
    expect(matchNote({ search: 'abc', min_tool_calls: 5 })).toBe('Matches the search')
    expect(matchNote({ min_tool_calls: 5 })).toBe('Matches the ranges')
    expect(matchNote({ max_tool_calls: 0 })).toBeUndefined()
    expect(matchNote({})).toBeUndefined()
  })
})

describe(groupMembers.name, () => {
  it('keeps members with a session id and cleans their titles', () => {
    const rows = groupMembers({
      members: [{ session_id: 'a', title: '<command-name>/plan</command-name>' }, { title: 'no id' }, 'text'],
    })
    expect(rows).toEqual([{ session_id: 'a', title: '/plan' }])
    expect(groupMembers({})).toEqual([])
  })
})
