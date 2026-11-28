import { describe, expect, test } from 'vitest'
import {
  HIT_MIN_PX,
  hitExtents,
  Activity,
  activityShares,
  adjacentTurn,
  AGENT_GAP_PX,
  agentColumn,
  anchorClusters,
  badgeCount,
  type BinRow,
  binBars,
  binHint,
  binsFor,
  chainClusters,
  collapseRuns,
  dominantActivity,
  EventKind,
  eventMarks,
  nearestEvent,
  type EventRow,
  inRange,
  listedRuns,
  listRows,
  ListRowKind,
  loadedRange,
  MIN_BAR,
  middlePath,
  packColumns,
  RailLane,
  railStops,
  slotEnd,
  slotStart,
  topActivities,
  turnMarks,
  type TurnRow,
} from './timeline-model'
import { jumpText, runsTitle } from './TimelineCards'

const counts = { tool_calls: 0, reads: 0, edits: 0, runs: 0, other_tools: 0, thinking: 0, talk: 0 }
const bin = (first_n: number, last_n: number, extra: Partial<BinRow> = {}): BinRow => ({
  bin: 0,
  first_n,
  last_n,
  total: 100,
  ...counts,
  ...extra,
})
const turn = (n: number, first_n: number, last_n: number, tool_calls: number): TurnRow => ({
  turn: 0,
  n,
  first_n,
  last_n,
  total: 100,
  ts: '',
  last_ts: '',
  active_ms: null,
  idle_ms: 0,
  ...counts,
  tool_calls,
  errors: 0,
  spawn_ids: [],
  fresh_tokens: 0,
  files: [],
  file_edits: [],
  file_count: 0,
  commands: [],
  exit_codes: [],
  command_count: 0,
  prompt: '',
  reply: '',
})
const whole = (total: number) => ({ from: 1, to: total })
const event = (kind: EventRow['kind'], n: number, end_n = n): EventRow => ({
  kind,
  n,
  end_n,
  ts: '',
  label: '',
  text: '',
  exit_code: null,
  tool_name: '',
  tool_call_id: `t${n}`,
  total: 100,
})

describe('middlePath', () => {
  test('keeps the file name and cuts the middle', () => {
    expect(middlePath('/home/me/projects/app/src/views/session/reader/Timeline.tsx', 40)).toBe(
      '~/projects/app/src/views/s…/Timeline.tsx',
    )
    expect(middlePath('/home/me/a.ts', 40)).toBe('~/a.ts')
    const cut = middlePath('/x/a-very-long-file-name-that-does-not-fit.ts', 20)
    expect(cut).toHaveLength(20)
    expect(cut.startsWith('…') && cut.endsWith('does-not-fit.ts')).toBe(true)
  })
})

describe('rail positions', () => {
  test('part n owns the slot (n - from) / span to (n - from + 1) / span', () => {
    expect(slotStart(1, whole(200))).toBe(0)
    expect(slotStart(51, whole(200))).toBe(0.25)
    expect(slotEnd(200, whole(200))).toBe(1)
    expect(slotStart(251, { from: 201, to: 400 })).toBe(0.25)
  })

  test('ranges overlap when they share a part', () => {
    expect(inRange(10, 20, 20, 30)).toBe(true)
    expect(inRange(10, 19, 20, 30)).toBe(false)
  })
})

describe('activity lane', () => {
  test('the work group with the most calls wins; ties go to edits, then runs, then reads; quiet only without work', () => {
    expect(dominantActivity({ ...counts, reads: 3, runs: 3 })).toBe(Activity.Run)
    expect(dominantActivity({ ...counts, edits: 2, reads: 2 })).toBe(Activity.Edit)
    expect(dominantActivity({ ...counts, thinking: 40, talk: 30, reads: 1 })).toBe(Activity.Read)
    expect(dominantActivity({ ...counts, thinking: 4, other_tools: 2 })).toBe(Activity.Quiet)
    expect(dominantActivity(counts)).toBeNull()
  })

  test('bar length runs from the fewest calls (at most a third of the most) to the most, with a floor for slices without tool calls', () => {
    const bars = binBars(
      [
        bin(1, 50, { tool_calls: 10, runs: 10 }),
        bin(51, 100, { tool_calls: 0, talk: 8 }),
        bin(101, 120, {}),
        bin(121, 130, { tool_calls: 4, reads: 4 }),
        bin(131, 140, { tool_calls: 7, edits: 7 }),
      ],
      whole(140),
    )
    expect(bars[0]!.length).toBe(1)
    expect(bars[4]!.length).toBeGreaterThan(bars[3]!.length)
    expect(bars[0]!.length).toBeGreaterThan(bars[4]!.length)
    expect(bars[3]!.length).toBeGreaterThan(MIN_BAR)
    expect(bars[1]!.length).toBe(MIN_BAR)
    expect(bars[1]!.kind).toBe(Activity.Quiet)
    expect(bars[2]!.length).toBe(0)
    expect(bars[0]!.start).toBe(0)
    expect(bars[0]!.size).toBeCloseTo(50 / 140)
  })

  test('equal call counts give full bars; short ranges get fewer slices', () => {
    expect(
      binBars([bin(1, 2, { tool_calls: 1, runs: 1 }), bin(3, 4, { tool_calls: 1, reads: 1 })], whole(4)).map(
        (bar) => bar.length,
      ),
    ).toEqual([1, 1])
    expect([9393, 193, 3].map(binsFor)).toEqual([120, 49, 1])
  })

  test('the hint names the range and every count above 0', () => {
    expect(binHint(bin(1201, 1280, { reads: 12, runs: 1200, talk: 3 }))).toBe(
      'Parts 1,201 to 1,280: 12 reads, 1,200 shell runs, 3 text parts',
    )
    expect(binHint(bin(4, 6, { reads: 1, edits: 1 }))).toBe('Parts 4 to 6: 1 read, 1 edit')
    expect(binHint(bin(7, 7))).toBe('Part 7: tool results only')
  })

  test('stacked shares keep the fixed order, top groups sort by count, quiet parts only without work', () => {
    expect(topActivities({ ...counts, thinking: 9, talk: 3 }, 3)).toEqual([{ kind: Activity.Quiet, count: 12 }])
    expect(activityShares({ ...counts, thinking: 90, edits: 1 })).toEqual([{ kind: Activity.Edit, share: 1 }])
    const row = { ...counts, reads: 1, edits: 6, runs: 3, talk: 40 }
    expect(activityShares(row).map((item) => item.kind)).toEqual([Activity.Read, Activity.Edit, Activity.Run])
    expect(activityShares(row)[1]!.share).toBe(0.6)
    expect(topActivities(row, 2)).toEqual([
      { kind: Activity.Edit, count: 6 },
      { kind: Activity.Run, count: 3 },
    ])
  })
})

describe('turn lane', () => {
  test('a turn spans its part range; weight is the root of its share of the busiest turn', () => {
    const marks = turnMarks([turn(1, 1, 25, 0), turn(26, 26, 100, 64), turn(101, 101, 200, 16)], whole(200))
    expect(marks[1]!.start).toBe(0.125)
    expect(marks[1]!.size).toBe(0.375)
    expect(marks[1]!.weight).toBe(1)
    expect(marks[2]!.weight).toBe(0.5)
    expect(marks.some((mark) => mark.badge)).toBe(false)
  })

  test('the biggest turns get badges: none under 4 turns, then 3 to 5', () => {
    expect([3, 4, 19, 20, 60].map(badgeCount)).toEqual([0, 3, 3, 4, 5])
    const calls = [5, 50, 0, 9, 40, 30, 1]
    const marks = turnMarks(
      calls.map((value, index) => turn(index * 10 + 1, index * 10 + 1, index * 10 + 10, value)),
      whole(70),
    )
    expect(marks.filter((mark) => mark.badge).map((mark) => mark.index)).toEqual([1, 4, 5])
  })

  test('previous and next prompt from a part', () => {
    const turns = [{ n: 1 }, { n: 40 }, { n: 90 }]
    expect(adjacentTurn(turns, 40, 1)).toBe(2)
    expect(adjacentTurn(turns, 40, -1)).toBe(0)
    expect(adjacentTurn(turns, 95, 1)).toBe(-1)
    expect(adjacentTurn(turns, 1, -1)).toBe(-1)
  })
})

describe('event lane', () => {
  test('overlapping bands take side-by-side columns, at most the cap', () => {
    expect(
      packColumns(
        [
          { a: 1, b: 10 },
          { a: 2, b: 3 },
          { a: 4, b: 5 },
          { a: 11, b: 12 },
        ],
        3,
      ),
    ).toEqual({ columns: [0, 1, 1, 0], used: 2 })
    expect(
      packColumns(
        [
          { a: 1, b: 9 },
          { a: 2, b: 9 },
          { a: 3, b: 9 },
          { a: 4, b: 5 },
        ],
        3,
      ).columns,
    ).toEqual([0, 1, 2, 0])
  })

  test('clusters chain neighbours closer than the gap', () => {
    expect(chainClusters([0, 2, 4, 9, 10, 20], (y) => y, 3)).toEqual([[0, 2, 4], [9, 10], [20]])
  })

  test('errors 8 px apart stay apart and errors 6 px apart merge (gap 7)', () => {
    const pair = [event(EventKind.Error, 100), event(EventKind.Error, 108)]
    expect(eventMarks(pair, whole(1000), 1000).map((mark) => mark.events.length)).toEqual([1, 1])
    expect(eventMarks(pair, whole(1000), 750).map((mark) => mark.events.length)).toEqual([2])
  })

  test('a click on a merged bar lands on the event nearest to the pointer', () => {
    const run = [event(EventKind.Error, 100), event(EventKind.Error, 150), event(EventKind.Error, 300)]
    expect(nearestEvent(run, 0).n).toBe(100)
    expect(nearestEvent(run, 0.3).n).toBe(150)
    expect(nearestEvent(run, 0.9).n).toBe(300)
  })

  test('anchor clusters start at least the gap apart, so a long close run splits', () => {
    expect(anchorClusters([0, 5, 10, 15, 20, 40], (y) => y, 12)).toEqual([[0, 5, 10], [15, 20], [40]])
  })

  test('errors that would touch merge into one bar; commits need a wider gap; spawns leave the event lane', () => {
    const events = [
      event(EventKind.Spawn, 10, 30),
      event(EventKind.Error, 100),
      event(EventKind.Error, 110),
      event(EventKind.Error, 900),
      event(EventKind.Commit, 400),
      event(EventKind.Commit, 425),
      event(EventKind.Compaction, 500),
    ]
    /** 1 px per part: errors 10 px apart stay apart (gap 7), commits 25 px apart stay apart (gap 10). */
    expect(eventMarks(events, whole(1000), 1000).map((mark) => [mark.kind, mark.n, mark.events.length])).toEqual([
      [EventKind.Error, 100, 1],
      [EventKind.Error, 110, 1],
      [EventKind.Commit, 400, 1],
      [EventKind.Commit, 425, 1],
      [EventKind.Compaction, 500, 1],
      [EventKind.Error, 900, 1],
    ])
    /** 0.3 px per part: the errors are 3 px apart and merge; the commits are 7.5 px apart and merge too. */
    const merged = eventMarks(events, whole(1000), 300)
    expect(merged.map((mark) => [mark.kind, mark.n, mark.events.length])).toEqual([
      [EventKind.Error, 100, 2],
      [EventKind.Commit, 400, 2],
      [EventKind.Compaction, 500, 1],
      [EventKind.Error, 900, 1],
    ])
    expect(merged[0]!.last).toBe(110)
  })
})

describe('subagent column', () => {
  test('each run gets a stem from its call to its result; parallel runs take side-by-side columns', () => {
    const column = agentColumn(
      [
        event(EventKind.Spawn, 100, 300),
        event(EventKind.Spawn, 120, 200),
        event(EventKind.Spawn, 400, 410),
        event(EventKind.Error, 150),
      ],
      whole(1000),
      1000,
    )
    expect(column.stems.map((stem) => [stem.event.n, stem.column])).toEqual([
      [100, 0],
      [120, 1],
      [400, 0],
    ])
    expect(column.columns).toBe(2)
    expect(column.stems[0]!.start).toBe(0.099)
    expect(column.stems[0]!.end).toBe(0.3)
  })

  test('icons closer than the icon gap merge at the first call, with the latest result as the end', () => {
    const calls = [
      event(EventKind.Spawn, 100, 101),
      event(EventKind.Spawn, 102, 140),
      event(EventKind.Spawn, 100 + AGENT_GAP_PX, 130),
      event(EventKind.Spawn, 700, 701),
    ]
    const { marks } = agentColumn(calls, whole(1000), 1000)
    expect(marks.map((mark) => [mark.n, mark.events.length, mark.last])).toEqual([
      [100, 2, 140],
      [100 + AGENT_GAP_PX, 1, 130],
      [700, 1, 701],
    ])
  })
})

describe('workflow runs in the subagent column (spec unified-explorer U16)', () => {
  const call = (n: number, id: string, end_n = n + 1): EventRow => ({
    ...event(EventKind.Workflow, n, end_n),
    tool_call_id: id,
  })
  /** Calls c1, c2 and c3 are one resumed run; c4 is another run; c9 has no tree node. */
  const runOf = (id: string) => ({ c1: 'wf_a', c2: 'wf_a', c3: 'wf_a', c4: 'wf_b' })[id]

  test('a resumed run is one event at its first call, with the latest result of all its calls', () => {
    const events = [
      call(500, 'c2', 501),
      call(100, 'c1', 101),
      event(EventKind.Error, 200),
      call(300, 'c4'),
      call(700, 'c3', 705),
      call(800, 'c9'),
    ]
    const collapsed = collapseRuns(events, runOf)
    expect(collapsed.map((item) => [item.kind, item.n, item.end_n, item.tool_call_id])).toEqual([
      [EventKind.Workflow, 100, 705, 'c1'],
      [EventKind.Error, 200, 200, 't200'],
      [EventKind.Workflow, 300, 301, 'c4'],
      [EventKind.Workflow, 800, 801, 'c9'],
    ])
  })

  test('Workflow calls sit in the subagent column and never in the event lane', () => {
    const events = [event(EventKind.Spawn, 100, 101), call(400, 'c4'), event(EventKind.Error, 600)]
    expect(agentColumn(events, whole(1000), 1000).marks.map((mark) => mark.n)).toEqual([100, 400])
    expect(eventMarks(events, whole(1000), 1000).map((mark) => mark.kind)).toEqual([EventKind.Error])
  })

  test('a merged card names both kinds, in part order, within its 3 items', () => {
    const merged = [event(EventKind.Spawn, 1), event(EventKind.Spawn, 2), event(EventKind.Spawn, 3), call(4, 'c4')]
    expect(listedRuns(merged, 3).map((item) => item.n)).toEqual([1, 2, 4])
    expect(listedRuns(merged.slice(0, 3), 3).map((item) => item.n)).toEqual([1, 2, 3])
    expect([runsTitle(merged), runsTitle(merged.slice(0, 1)), runsTitle([call(4, 'c4'), call(5, 'c5')])]).toEqual([
      '3 subagents and 1 workflow run',
      '1 subagent',
      '2 workflow runs',
    ])
  })
})

describe('loaded pages scope', () => {
  test('the loaded range covers the window pages, cut at the total', () => {
    expect(loadedRange(0, 0, 200, 9393)).toEqual({ from: 1, to: 200 })
    expect(loadedRange(46, 46, 200, 9393)).toEqual({ from: 9201, to: 9393 })
  })

  test('only marks in the range show, clipped to it', () => {
    const range = { from: 201, to: 400 }
    const turns = turnMarks([turn(1, 1, 250, 4), turn(251, 251, 600, 9), turn(601, 601, 900, 50)], range)
    expect(turns.map((mark) => mark.index)).toEqual([0, 1])
    expect(turns[0]!.start).toBe(0)
    expect(turns[1]!.start + turns[1]!.size).toBe(1)
    expect(turns[1]!.weight).toBe(1)
    const all = [
      event(EventKind.Error, 150),
      event(EventKind.Error, 250),
      event(EventKind.Spawn, 180, 210),
      event(EventKind.Commit, 500),
    ]
    expect(eventMarks(all, range, 600).map((mark) => [mark.kind, mark.n])).toEqual([[EventKind.Error, 250]])
    const column = agentColumn(all, range, 600)
    expect(column.stems.map((stem) => stem.event.n)).toEqual([180])
    expect(column.stems[0]!.start).toBe(0)
    expect(column.marks[0]!.start).toBe(0)
  })
})

describe('keyboard order', () => {
  test('turns, event marks and subagent icons walk in part order: turn, then event, then subagent at the same part', () => {
    const turns = turnMarks([turn(5, 1, 49, 1), turn(50, 50, 100, 1)], whole(100))
    const events = eventMarks([event(EventKind.Error, 3), event(EventKind.Commit, 50)], whole(100), 1000)
    const agents = agentColumn([event(EventKind.Spawn, 50, 60), event(EventKind.Spawn, 4, 6)], whole(100), 1000).marks
    expect(
      railStops(turns, events, agents).map((stop) =>
        stop.lane === RailLane.Turn
          ? `turn ${stop.mark.row.n}`
          : stop.lane === RailLane.Event
            ? `${stop.mark.kind} ${stop.mark.n}`
            : `agent ${stop.mark.n}`,
      ),
    ).toEqual(['error 3', 'agent 4', 'turn 5', 'turn 50', 'commit 50', 'agent 50'])
  })
})

describe('card footer', () => {
  test('a mark on a loaded page says how to jump; on another page it names that page first', () => {
    const pages = { first: 0, last: 1, count: 47 }
    expect(jumpText(false, 150, pages)).toBe('Click to jump')
    expect(jumpText(true, 150, pages)).toBe('Enter to jump')
    expect(jumpText(false, 3601, pages)).toBe('Page 19 of 47. Click to open it.')
    expect(jumpText(false, 3601, { first: -1, last: -1, count: 47 })).toBe('Click to jump')
  })
})

describe(hitExtents.name, () => {
  test('a lone small mark grows to the minimum, centered', () => {
    expect(hitExtents([{ top: 100, bottom: 104 }])).toEqual([{ up: (HIT_MIN_PX - 4) / 2, down: (HIT_MIN_PX - 4) / 2 }])
  })

  test('a hit area stops at the middle of the gap to each neighbor, in any input order', () => {
    const boxes = [
      { top: 113, bottom: 115 },
      { top: 100, bottom: 102 },
      { top: 140, bottom: 142 },
    ]
    expect(hitExtents(boxes)).toEqual([
      { up: 5.5, down: 11 },
      { up: 11, down: 5.5 },
      { up: 11, down: 11 },
    ])
  })

  test('touching, overlapping and tall marks do not grow', () => {
    expect(
      hitExtents([
        { top: 0, bottom: 3 },
        { top: 2, bottom: 5 },
        { top: 40, bottom: 80 },
      ]),
    ).toEqual([
      { up: 10.5, down: 0 },
      { up: 0, down: 10.5 },
      { up: 0, down: 0 },
    ])
  })
})

describe(listRows.name, () => {
  const turns = [turn(1, 1, 10, 2), turn(11, 11, 30, 5), turn(31, 31, 50, 0)]
  const events = [
    event(EventKind.Compaction, 20),
    event(EventKind.Commit, 12),
    event(EventKind.Commit, 15),
    event(EventKind.Spawn, 13),
    event(EventKind.Workflow, 40),
    event(EventKind.Error, 14),
  ]
  const shape = (rows: ReturnType<typeof listRows>) =>
    rows.map((row) =>
      row.kind === ListRowKind.Turn
        ? `t${row.row.n}:${row.commits}c${row.subagents}s${row.workflows}w`
        : `x${row.event.n}`,
    )

  test('puts a compaction inside a turn after that turn, and counts commits and runs per turn', () => {
    expect(shape(listRows(turns, events, whole(50)))).toEqual(['t1:0c0s0w', 't11:2c1s0w', 'x20', 't31:0c0s1w'])
  })

  test('keeps only the turns and compactions in the range', () => {
    expect(shape(listRows(turns, events, { from: 25, to: 50 }))).toEqual(['t11:2c1s0w', 't31:0c0s1w'])
    expect(shape(listRows(turns, events, { from: 1, to: 10 }))).toEqual(['t1:0c0s0w'])
  })

  test('puts a compaction after the last turn at the end', () => {
    expect(shape(listRows(turns.slice(0, 1), [event(EventKind.Compaction, 8)], whole(50)))).toEqual(['t1:0c0s0w', 'x8'])
  })
})
