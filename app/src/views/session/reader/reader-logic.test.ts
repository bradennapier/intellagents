import { describe, expect, it } from 'vitest'
import { DiffKind, diffStats, lineDiff } from './diff'
import {
  buildItems,
  EMPTY_WINDOW,
  groupTurns,
  InjectedKind,
  injectedKind,
  recordedTypeLabel,
  isCompaction,
  isEmptyText,
  ItemKind,
  keepTurnKeys,
  matchScroll,
  settleDrift,
  targetMatchIndex,
  mergeRequests,
  mergeWindow,
  modeFor,
  nextHitOutside,
  pageCount,
  pageOfN,
  pageRange,
  PartRole,
  PartType,
  QueuedOrigin,
  sideOf,
  type RequestRow,
  requestFor,
  textEventLabel,
  totalForJump,
  type TranscriptRow,
  transcriptRowSchema,
  TurnSide,
  WindowMode,
} from './transcript-model'

const row = (n: number, patch: Partial<Record<keyof TranscriptRow, unknown>> = {}): TranscriptRow =>
  transcriptRowSchema.parse({ n, role: PartRole.Assistant, part_type: PartType.Text, part_uid: `p${n}`, ...patch })

const request = (first_n: number, parts_before: number): RequestRow =>
  ({ first_n, parts_before, request_uid: `r${first_n}` }) as RequestRow

describe('text event labels', () => {
  it.each([
    ['assistant', 'text', 'Reply'],
    ['developer', 'text', 'Developer message'],
    ['assistant', 'system_call', 'System call'],
    ['system', 'provider-checkpoint', 'Provider checkpoint'],
    ['agent', 'other', 'Agent message'],
    ['assistant', 'other', 'Other event'],
    ['new_role', 'text', 'New role'],
    ['', '', 'Transcript event'],
  ])('keeps %s / %s recognizable', (role, part_type, expected) => {
    expect(textEventLabel({ role, part_type })).toBe(expected)
  })
})

describe('lineDiff', () => {
  it('keeps changed lines and 3 lines of context, and folds the rest', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')
    const after = before.replace('line 10', 'line ten')
    const diff = lineDiff(before, after)
    expect(diff[0]).toEqual([DiffKind.Skipped, '7 unchanged lines'])
    expect(diff.filter(([kind]) => kind === DiffKind.Removed)).toEqual([[DiffKind.Removed, 'line 10']])
    expect(diff.filter(([kind]) => kind === DiffKind.Added)).toEqual([[DiffKind.Added, 'line ten']])
    expect(diff.at(-1)).toEqual([DiffKind.Skipped, '6 unchanged lines'])
    expect(diffStats(diff)).toEqual({ added: 1, removed: 1 })
  })

  it('diffs an insertion with no removal', () => {
    expect(lineDiff('a\nc', 'a\nb\nc')).toEqual([
      [DiffKind.Same, 'a'],
      [DiffKind.Added, 'b'],
      [DiffKind.Same, 'c'],
    ])
  })

  it('shows all old lines, then all new lines, above the LCS limit', () => {
    const before = Array.from({ length: 600 }, (_, i) => `old ${i}`).join('\n')
    const after = Array.from({ length: 600 }, (_, i) => `new ${i}`).join('\n')
    const diff = lineDiff(before, after)
    expect(diff[0]).toEqual([DiffKind.Removed, 'old 0'])
    expect(diff[600]).toEqual([DiffKind.Added, 'new 0'])
  })
})

describe('paging', () => {
  it('maps a part to its page of 200', () => {
    expect(pageOfN(1)).toBe(0)
    expect(pageOfN(200)).toBe(0)
    expect(pageOfN(201)).toBe(1)
    expect(pageCount(0)).toBe(1)
    expect(pageCount(401)).toBe(3)
  })

  it('asks the transcript query for the part range of one page', () => {
    expect(pageRange(0)).toEqual({ n_from: 1, n_to: 200 })
    expect(pageRange(35)).toEqual({ n_from: 7001, n_to: 7200 })
  })

  it('lets a link jump to a part past the count that the page knows', () => {
    const known = 7057
    const target = 7353
    expect(pageOfN(target)).toBeGreaterThanOrEqual(pageCount(known))
    const total = totalForJump(known, 7360, target)
    expect(total).toBe(7360)
    expect(pageOfN(target)).toBeLessThan(pageCount(total))
    expect(totalForJump(known, 0, target)).toBe(target)
    expect(totalForJump(known, 7000, 12)).toBe(known)
  })

  it('appends or prepends next to the window, and replaces otherwise', () => {
    const window = mergeWindow(EMPTY_WINDOW, 3, [row(601)], WindowMode.Replace)
    expect(modeFor(EMPTY_WINDOW, 0)).toBe(WindowMode.Replace)
    expect(modeFor(window, 3)).toBeNull()
    expect(modeFor(window, 4)).toBe(WindowMode.Append)
    expect(modeFor(window, 2)).toBe(WindowMode.Prepend)
    expect(modeFor(window, 7)).toBe(WindowMode.Replace)
    const grown = mergeWindow(mergeWindow(window, 4, [row(801)], WindowMode.Append), 2, [row(401)], WindowMode.Prepend)
    expect(grown).toMatchObject({ first: 2, last: 4 })
    expect(grown.rows.map((r) => r.n)).toEqual([401, 601, 801])
  })
})

describe('buildItems and groupTurns', () => {
  it('drops a result whose call is loaded and stubs a result whose call is before the window', () => {
    const rows = [
      row(5, { part_type: PartType.ToolResult, call_n: 3 }),
      row(6, { part_type: PartType.ToolCall }),
      row(7, { part_type: PartType.ToolResult, call_n: 6 }),
    ]
    expect(buildItems(rows).map((item) => [item.kind, item.row.n])).toEqual([
      [ItemKind.Stub, 5],
      [ItemKind.Part, 6],
    ])
  })

  it('starts a new turn where the side changes', () => {
    const rows = [
      row(1, { role: PartRole.User }),
      row(2, { role: PartRole.User }),
      row(3),
      row(4, { part_type: PartType.ToolCall }),
      row(5, { role: PartRole.User }),
    ]
    const turns = groupTurns(buildItems(rows))
    expect(turns.map((turn) => [turn.side, turn.key, turn.items.length])).toEqual([
      [TurnSide.User, 1, 2],
      [TurnSide.Agent, 3, 2],
      [TurnSide.User, 5, 1],
    ])
  })

  it('keeps the turn keys when Load earlier adds parts to the front of the first turn', () => {
    const later = groupTurns(buildItems([row(201), row(202), row(203, { role: PartRole.User })]))
    const keys = keepTurnKeys(later, new Map())
    const both = groupTurns(
      buildItems([
        row(1, { role: PartRole.User }),
        row(199),
        row(200),
        row(201),
        row(202),
        row(203, { role: PartRole.User }),
      ]),
    )
    keepTurnKeys(both, keys)
    expect(both.map((turn) => [turn.side, turn.key, turn.items.length])).toEqual([
      [TurnSide.User, 1, 1],
      [TurnSide.Agent, 201, 4],
      [TurnSide.User, 203, 1],
    ])
  })
})

describe('history parts in turns (docs/specs/app-shots D9)', () => {
  const part = (n: number, patch: Partial<Record<keyof TranscriptRow, unknown>> = {}) => buildItems([row(n, patch)])[0]!
  const taskNotice = {
    role: PartRole.User,
    text: '<task-notification>done</task-notification>',
    tool_input: `queued:${QueuedOrigin.TaskNotification}`,
  }
  const note = { role: PartRole.System, part_type: PartType.Note, tool_input: 'local_command' }

  it('puts notes and mid-turn task notifications on the agent side, and a human mid-turn message on the user side', () => {
    expect(sideOf(part(1, note))).toBe(TurnSide.Agent)
    expect(sideOf(part(1, taskNotice))).toBe(TurnSide.Agent)
    expect(
      sideOf(part(1, { role: PartRole.User, text: 'Also check --json.', tool_input: `queued:${QueuedOrigin.Human}` })),
    ).toBe(TurnSide.User)
  })

  it('keeps a mid-turn task notification inside the agent turn, and starts a turn for a human mid-turn message', () => {
    const turns = groupTurns(
      buildItems([
        row(1, { role: PartRole.User, text: 'Fix it.' }),
        row(2),
        row(3, taskNotice),
        row(4),
        row(5, { role: PartRole.User, text: 'Also check --json.', tool_input: `queued:${QueuedOrigin.Human}` }),
        row(6),
      ]),
    )
    expect(turns.map((turn) => [turn.side, turn.key, turn.items.length])).toEqual([
      [TurnSide.User, 1, 1],
      [TurnSide.Agent, 2, 3],
      [TurnSide.User, 5, 1],
      [TurnSide.Agent, 6, 1],
    ])
  })

  it('gives each kept key to one turn when Load earlier adds rows before a leading note', () => {
    const later = groupTurns(buildItems([row(10, note), row(11, { role: PartRole.User, text: 'Go on.' }), row(12)]))
    const keys = keepTurnKeys(later, new Map())
    const both = groupTurns(
      buildItems([row(5), row(10, note), row(11, { role: PartRole.User, text: 'Go on.' }), row(12)]),
    )
    keepTurnKeys(both, keys)
    expect(both.map((turn) => [turn.side, turn.key])).toEqual([
      [TurnSide.Agent, 10],
      [TurnSide.User, 11],
      [TurnSide.Agent, 12],
    ])
    expect(new Set(both.map((turn) => turn.key)).size).toBe(both.length)
  })
})

describe('requestFor', () => {
  const requests = mergeRequests([request(1, 4), request(5, 9)], [request(10, 12), request(5, 9)])

  it('merges requests once each, in order', () => {
    expect(requests.map((r) => r.first_n)).toEqual([1, 5, 10])
  })

  it('finds the request that owns a part', () => {
    expect(requestFor(requests, 1)?.first_n).toBe(1)
    expect(requestFor(requests, 9)?.first_n).toBe(5)
    expect(requestFor(requests, 11)?.first_n).toBe(10)
    expect(requestFor(requests, 13)).toBeNull()
  })
})

describe('nextHitOutside', () => {
  const hits = [{ target_n: 10 }, { target_n: 250 }, { target_n: 900 }]

  it('finds the next and previous match outside the loaded parts', () => {
    expect(nextHitOutside(hits, 201, 400, 1)).toEqual({ hit: { target_n: 900 }, wrapped: false })
    expect(nextHitOutside(hits, 201, 400, -1)).toEqual({ hit: { target_n: 10 }, wrapped: false })
  })

  it('wraps around past the last match', () => {
    expect(nextHitOutside(hits, 801, 1000, 1)).toEqual({ hit: { target_n: 10 }, wrapped: true })
    expect(nextHitOutside(hits, 1, 200, -1)).toEqual({ hit: { target_n: 900 }, wrapped: true })
    expect(nextHitOutside([{ target_n: 5 }], 1, 200, 1)).toBeNull()
  })
})

describe(recordedTypeLabel.name, () => {
  it('names a part type that the reader has no renderer for, ahead of its role', () => {
    expect(recordedTypeLabel({ part_type: 'system_call' })).toBe('System call')
    expect(recordedTypeLabel({ part_type: 'web-search_RESULT' })).toBe('Web search result')
  })

  it('returns null for every type that the reader renders', () => {
    for (const type of Object.values(PartType)) expect(recordedTypeLabel({ part_type: type })).toBeNull()
  })

  it('returns null for an empty type, so the role names the part', () => {
    expect(recordedTypeLabel({ part_type: '' })).toBeNull()
    expect(recordedTypeLabel({ part_type: '__' })).toBeNull()
  })
})

describe(injectedKind.name, () => {
  const user = (text: string) => row(1, { role: PartRole.User, text, text_chars: text.length })

  it('names skill bodies, command context and system text, and keeps typed prompts as prompts', () => {
    expect(injectedKind(user('Base directory for this skill: /x\n# Skill'))).toBe(InjectedKind.Skill)
    expect(injectedKind(user('<command-message>review</command-message>'))).toBe(InjectedKind.Command)
    expect(injectedKind(user('Caveat: The messages below were generated by the user'))).toBe(InjectedKind.Command)
    expect(injectedKind(user('<system-reminder>x</system-reminder>'))).toBe(InjectedKind.System)
    expect(injectedKind(user('# AGENTS.md instructions for /repo'))).toBe(InjectedKind.System)
    expect(injectedKind(user('[Workflow harness — computed task] Review the diff'))).toBe(InjectedKind.System)
    expect(injectedKind(row(1, { role: PartRole.Developer, text: 'You are Codex' }))).toBe(InjectedKind.System)
    expect(injectedKind(user('Fix the failing test in parts.tsx'))).toBeNull()
    expect(injectedKind(row(1, { text: '<b>reply</b>' }))).toBeNull()
  })

  it('finds the compaction summary and empty replies', () => {
    expect(
      isCompaction(user('This session is being continued from a previous conversation that ran out of context.')),
    ).toBe(true)
    expect(isCompaction(user('Continue the session'))).toBe(false)
    expect(isEmptyText(row(2))).toBe(true)
    expect(isEmptyText(row(2, { thinking_encrypted: 1 }))).toBe(false)
    expect(isEmptyText(row(2, { role: PartRole.User }))).toBe(false)
  })
})

describe('jumps to a part (review B, M2)', () => {
  it('picks the first match of the target part, also an inner part of a joined row', () => {
    expect(targetMatchIndex([27, 28, 29, 29, 31], 29)).toBe(2)
    expect(targetMatchIndex([27, 28], 29)).toBe(-1)
  })

  it('scrolls a match only when it is out of view, into the top third below the bars', () => {
    expect(matchScroll(300, 320, 100, 900)).toBe(0)
    expect(matchScroll(1409, 1429, 100, 900)).toBeCloseTo(1409 - 100 - 800 / 3)
    expect(matchScroll(40, 60, 100, 900)).toBeCloseTo(40 - 100 - 800 / 3)
  })

  it('ignores a drift of 2 px or less', () => {
    expect(settleDrift(143.5, 142)).toBe(0)
    expect(settleDrift(150, 142)).toBe(8)
    expect(settleDrift(130, 142)).toBe(-12)
  })
})
