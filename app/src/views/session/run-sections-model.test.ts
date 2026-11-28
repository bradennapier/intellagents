import { describe, expect, it } from 'vitest'
import { EventKind, eventRowSchema } from './reader/timeline-model'
import {
  buildRun,
  FAILURES_MAX,
  percentText,
  phaseAtTurn,
  PhaseKind,
  pickRunFloor,
  plainExcerpt,
  RunLimit,
  type SectionTurn,
  sectionTurnSchema,
  SegmentKind,
  turnAgentMs,
} from './run-sections-model'
import { NodeKind, treeNodeSchema } from './tree-model'

const DAY = '2026-11-16'
const MIN = 60_000
let nextN = 1

/** A turn whose prompt comes at `start` and whose last part comes at `end` (both `hh:mm:ss` on one day), with 10 parts. */
const turn = (
  number: number,
  start: string,
  end: string,
  fields: Partial<Record<keyof SectionTurn, unknown>> = {},
): SectionTurn => {
  const first = nextN
  nextN += 10
  return sectionTurnSchema.parse({
    turn: number,
    n: first,
    first_n: first,
    last_n: first + 9,
    ts: `${DAY} ${start}`,
    last_ts: `${DAY} ${end}`,
    ...fields,
  })
}

/** A subagent that the call `call` started, from `start` to `end`. */
const subagent = (id: string, call: string, start: string, end: string) =>
  treeNodeSchema.parse({
    session_id: id,
    tree_parent: 'main',
    node_kind: NodeKind.Subagent,
    spawn_tool_call_id: call,
    agent_type: 'Explore',
    first_ts: `${DAY} ${start}`,
    last_ts: `${DAY} ${end}`,
  })

const phasesOf = (turns: readonly SectionTurn[]) => buildRun(turns).periods.flatMap((period) => period.phases)
const shape = (turns: readonly SectionTurn[]) =>
  phasesOf(turns).map((phase) => [phase.kind, phase.stretches.map((stretch) => stretch.turn.turn)])

describe(turnAgentMs.name, () => {
  it('measures from the prompt to the last part of the turn, and gives 0 for a missing time', () => {
    expect(turnAgentMs(turn(1, '10:00:00', '10:12:30'))).toBe(12.5 * MIN)
    expect(turnAgentMs(sectionTurnSchema.parse({ turn: 1, ts: '', last_ts: '' }))).toBe(0)
    expect(turnAgentMs(turn(1, '10:05:00', '10:00:00'))).toBe(0)
  })

  it('uses the active time of the query when the server returns it, also when it is 0', () => {
    expect(turnAgentMs(turn(1, '10:00:00', '18:00:00', { active_ms: 90_000 }))).toBe(90_000)
    expect(turnAgentMs(turn(1, '10:00:00', '18:00:00', { active_ms: 0 }))).toBe(0)
  })
})

describe(plainExcerpt.name, () => {
  it('removes the Markdown marks, keeps the text of a link and the underscores of a name, and gives one line', () => {
    expect(
      plainExcerpt(
        '## Done\n**Yes.** Both `ACCOUNT_ROUTE_OK` checks passed: see [the docs](https://example.test/a), 5 * 3 = 15',
        200,
      ),
    ).toBe('Done Yes. Both ACCOUNT_ROUTE_OK checks passed: see the docs, 5 * 3 = 15')
  })

  it('cuts the text at the limit with an ellipsis', () => {
    expect(plainExcerpt('**abcdefghij**', 6)).toBe('abcde…')
  })
})

describe(pickRunFloor.name, () => {
  const minutes = (...values: number[]) => values.map((value) => value * MIN)

  it('keeps the first floor of 5 minutes when its runs hold half of the work or more', () => {
    expect(pickRunFloor(minutes(15, 14, 11, 4, 4, 3, 3, 0.7, 0.2))).toBe(RunLimit.RunFloorMs)
    expect(pickRunFloor(minutes(60, 9, 2, 1))).toBe(5 * MIN)
  })

  it('raises the floor until at most 12 runs remain', () => {
    expect(pickRunFloor(minutes(...Array<number>(13).fill(6), 30, 30, 30, 30, 30))).toBe(7 * MIN)
  })

  it('never raises the floor to one whose runs hold less than half of the work', () => {
    /** At 7 minutes, 3 runs hold 60 of 138 minutes: 43 %. */
    expect(pickRunFloor(minutes(...Array<number>(13).fill(6), 20, 20, 20))).toBe(5 * MIN)
  })

  it('never raises the floor to one that leaves fewer than 3 runs', () => {
    /** At 7 minutes, 2 runs hold 120 of 198 minutes, but 2 runs are too few. */
    expect(pickRunFloor(minutes(...Array<number>(13).fill(6), 60, 60))).toBe(5 * MIN)
  })

  it('lowers the floor until the runs hold half of the work', () => {
    expect(pickRunFloor(minutes(6, 4, 4, 3))).toBe(3 * MIN)
    expect(pickRunFloor(minutes(4, 3, 2, 0.5))).toBe(3 * MIN)
  })

  it('never lowers the floor to one with more than 12 runs', () => {
    expect(pickRunFloor(minutes(6, ...Array<number>(13).fill(4)))).toBe(5 * MIN)
  })

  it('gives no floor for a session of talk only', () => {
    expect(pickRunFloor(minutes(0.3, 0.5, 0))).toBeNull()
    expect(pickRunFloor([])).toBeNull()
  })
})

describe(buildRun.name, () => {
  it('returns no period for a node with no turn', () => {
    expect(buildRun([])).toEqual({
      periods: [],
      summary: {
        startMs: 0,
        wallMs: 0,
        withinMs: 0,
        betweenMs: 0,
        sections: 0,
        untimed: 0,
        workMs: 0,
        runMs: 0,
        steerMs: 0,
        idleMs: 0,
        prompts: 0,
        runs: 0,
        steerings: 0,
        floorMs: null,
        toolCalls: 0,
        subagents: 0,
        errors: 0,
        freshTokens: 0,
        longestMs: 0,
        longestId: null,
      },
    })
  })

  it('makes each long stretch a run and joins every stretch between two runs into one steering phase', () => {
    expect(
      shape([
        turn(1, '10:00:00', '10:00:20'),
        turn(2, '10:01:00', '10:01:30'),
        turn(3, '10:02:00', '10:20:00'),
        turn(4, '10:21:00', '10:21:10'),
        turn(5, '10:22:00', '10:23:00'),
        turn(6, '10:24:00', '10:33:00'),
        turn(7, '10:34:00', '10:34:30'),
      ]),
    ).toEqual([
      [PhaseKind.Steering, [1, 2]],
      [PhaseKind.Run, [3]],
      [PhaseKind.Steering, [4, 5]],
      [PhaseKind.Run, [6]],
      [PhaseKind.Steering, [7]],
    ])
  })

  it('numbers the runs in time order and names the steering by its first turn', () => {
    const phases = phasesOf([
      turn(1, '10:00:00', '10:10:00'),
      turn(2, '10:11:00', '10:11:20'),
      turn(3, '10:12:00', '10:30:00'),
    ])
    expect(phases.map((phase) => [phase.id, phase.run])).toEqual([
      ['r1', 1],
      ['g2', 0],
      ['r2', 2],
    ])
  })

  it('keeps 100 short prompts in 5 minutes as one steering phase', () => {
    const talk = Array.from({ length: 100 }, (_, index) => {
      const second = index * 3
      const at = (offset: number) =>
        `10:0${Math.floor((second + offset) / 60)}:${String((second + offset) % 60).padStart(2, '0')}`
      return turn(index + 1, at(0), at(1))
    })
    const run = buildRun([...talk, turn(101, '10:05:00', '10:45:00')])
    const [steering, work] = run.periods[0]?.phases ?? []
    expect(run.periods[0]?.phases).toHaveLength(2)
    expect(steering).toMatchObject({ kind: PhaseKind.Steering, workMs: 100_000, idleMs: 0 })
    expect(steering?.stretches).toHaveLength(100)
    /** From the first prompt to the prompt of the run: 5 minutes of exchange. */
    expect(steering?.spanMs).toBe(5 * MIN)
    expect(work).toMatchObject({ kind: PhaseKind.Run, run: 1, workMs: 40 * MIN })
    expect(run.summary).toMatchObject({ prompts: 101, runs: 1, steerings: 1, runMs: 40 * MIN, steerMs: 5 * MIN })
  })

  it('draws a wait of 2 minutes or more as no activity, and adds a shorter wait to the steering', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:10:00'),
      turn(2, '10:11:00', '10:11:30'),
      turn(3, '10:16:30', '10:17:00'),
      turn(4, '10:18:59', '10:30:00'),
      turn(5, '10:40:00', '10:50:00'),
    ])
    const period = run.periods[0]
    expect(period?.segments.map((segment) => [segment.kind, segment.ms, segment.phaseId])).toEqual([
      [SegmentKind.Run, 10 * MIN, 'r1'],
      [SegmentKind.Steering, 90_000, 'g2'],
      [SegmentKind.Idle, 5 * MIN, 'g2'],
      [SegmentKind.Steering, 30_000 + 119_000, 'g2'],
      [SegmentKind.Run, 11 * MIN + 1000, 'r2'],
      [SegmentKind.Idle, 10 * MIN, ''],
      [SegmentKind.Run, 10 * MIN, 'r3'],
    ])
    expect(period?.phases.map((phase) => [phase.id, phase.spanMs, phase.idleMs, phase.idleBeforeMs])).toEqual([
      ['r1', 10 * MIN, 0, 0],
      ['g2', 90_000 + 30_000 + 119_000, 5 * MIN, 0],
      ['r2', 11 * MIN + 1000, 0, 0],
      ['r3', 10 * MIN, 0, 10 * MIN],
    ])
    expect(period).toMatchObject({ runMs: 31 * MIN + 1000, steerMs: 239_000, idleMs: 15 * MIN, prompts: 5 })
    expect(run.summary.idleMs).toBe(50 * MIN - (31 * MIN + 1000) - 239_000)
  })

  it('starts a new period after a wait of 30 minutes, and never joins steering across it', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:00:20'),
      turn(2, '10:30:20', '10:30:40'),
      turn(3, '10:31:00', '10:31:20'),
      turn(4, '11:01:19', '11:10:00'),
    ])
    expect(
      run.periods.map((period) =>
        period.phases.map((phase) => [phase.kind, phase.stretches.map((stretch) => stretch.turn.turn)]),
      ),
    ).toEqual([
      [[PhaseKind.Steering, [1]]],
      [
        [PhaseKind.Steering, [2, 3]],
        [PhaseKind.Run, [4]],
      ],
    ])
    expect(run.periods.map((period) => period.waitBeforeMs)).toEqual([null, RunLimit.PeriodGapMs])
    /** The wait before the first prompt of a period is not in its map. */
    expect(run.periods[1]?.segments[0]?.kind).toBe(SegmentKind.Steering)
  })

  it('marks a run whose prompt came at most 10 s after the last part: the user redirected the work', () => {
    const phases = phasesOf([
      turn(1, '10:00:00', '10:20:00'),
      turn(2, '10:20:10', '10:30:00'),
      turn(3, '10:30:11', '10:40:00'),
    ])
    expect(phases.map((phase) => phase.redirect)).toEqual([false, true, false])
  })

  it('ends a section at the last output of the agent: a text from outside after it is the wait before the next prompt, counted once', () => {
    /** Run 13 of session 69ba96d7: 29 minutes of work, then a compaction notice 11 hours later, 1 s before the next prompt. */
    const run = buildRun([
      turn(1, '05:46:00', '17:18:00', {
        work_end_ts: `${DAY} 06:15:00`,
        active_ms: 29 * MIN,
        idle_ms: 11 * 60 * MIN + 3 * MIN,
      }),
      turn(2, '17:18:01', '17:48:00', { active_ms: 29 * MIN + 59_000 }),
    ])
    const [first, second] = run.periods.flatMap((period) => period.phases)
    expect(first).toMatchObject({ kind: PhaseKind.Run, workMs: 29 * MIN, clockMs: 29 * MIN })
    expect(first?.stretches[0]).toMatchObject({ pausedMs: 0, workEndMs: Date.parse(`${DAY}T06:15:00Z`) })
    /** The 11 hours are the wait before the next period, and only there. */
    expect(run.periods.map((period) => [period.waitBeforeMs, period.endMs - period.startMs])).toEqual([
      [null, 29 * MIN],
      [11 * 60 * MIN + 3 * MIN + 1000, 29 * MIN + 59_000],
    ])
    /** 1 s after the compaction notice, but 11 hours after the agent's last output: the user came back, and did not redirect work that ran. */
    expect(second?.redirect).toBe(false)
    expect(run.summary).toMatchObject({
      withinMs: 29 * MIN + 29 * MIN + 59_000,
      betweenMs: 11 * 60 * MIN + 3 * MIN + 1000,
      workMs: 29 * MIN + 29 * MIN + 59_000,
      runs: 2,
    })
  })

  it('keeps a silence inside a section in its duration, and draws it on the map after the work of the section', () => {
    const run = buildRun([
      turn(1, '10:00:00', '13:00:00', { active_ms: 30 * MIN, idle_ms: 150 * MIN }),
      turn(2, '13:00:05', '13:20:00', { active_ms: 19 * MIN + 55_000 }),
    ])
    const [first, second] = run.periods[0]?.phases ?? []
    expect(run.periods).toHaveLength(1)
    expect(first).toMatchObject({ workMs: 30 * MIN, clockMs: 3 * 60 * MIN, spanMs: 30 * MIN })
    expect(first?.stretches[0]?.pausedMs).toBe(150 * MIN)
    expect(run.periods[0]?.segments.map((segment) => [segment.kind, segment.ms, segment.phaseId])).toEqual([
      [SegmentKind.Run, 30 * MIN, 'r1'],
      [SegmentKind.Idle, 150 * MIN, 'r1'],
      [SegmentKind.Run, 19 * MIN + 55_000, 'r2'],
    ])
    /** The agent's last output came 5 s before the prompt, after the silence: the user wrote while it worked. */
    expect(second?.redirect).toBe(true)
  })

  it('adds a short silence of a steering stretch to its piece of the map', () => {
    const [steering] = phasesOf([turn(1, '10:00:00', '10:02:00', { active_ms: 30_000, idle_ms: 90_000 })])
    expect(steering).toMatchObject({ kind: PhaseKind.Steering, workMs: 30_000, spanMs: 2 * MIN, clockMs: 2 * MIN })
  })

  it('splits the wall time into the sections and the measured waits between them, with no time counted twice', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:40:00', { work_end_ts: `${DAY} 10:25:00`, active_ms: 20 * MIN, idle_ms: 20 * MIN }),
      turn(2, '10:40:01', '10:41:00'),
      turn(3, '10:45:00', '12:00:00', { work_end_ts: `${DAY} 11:30:00`, active_ms: 30 * MIN, idle_ms: 45 * MIN }),
      turn(4, '13:00:00', '13:30:00', { work_end_ts: `${DAY} 13:20:00` }),
    ])
    const phases = run.periods.flatMap((period) => period.phases)
    const gaps = phases.slice(1).map((phase, index) => phase.startMs - (phases[index]?.endMs ?? 0))
    const tail = Date.parse(`${DAY}T13:30:00Z`) - (phases.at(-1)?.endMs ?? 0)
    expect(gaps.every((gap) => gap >= 0)).toBe(true)
    expect(run.summary.withinMs + gaps.reduce((sum, gap) => sum + gap, 0) + tail).toBe(run.summary.wallMs)
    expect(run.summary.withinMs + run.summary.betweenMs).toBe(run.summary.wallMs)
    /** Each no-activity line of the view shows one of these waits, so the lines never add up to more than the time between sections. */
    const lines = [
      ...run.periods.map((period) => period.waitBeforeMs ?? 0),
      ...phases.map((phase) => phase.idleBeforeMs),
    ].filter((ms) => ms > 0)
    expect(lines.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(run.summary.betweenMs)
  })

  it('ends the work at the end of a subagent that outlasts the main agent in the turn', () => {
    const [phase] =
      buildRun(
        [
          turn(1, '10:00:00', '10:40:00', {
            work_end_ts: `${DAY} 10:05:00`,
            active_ms: 5 * MIN,
            idle_ms: 35 * MIN,
            spawn_ids: ['call-a'],
          }),
        ],
        [],
        [subagent('a', 'call-a', '10:01:00', '10:30:00')],
      ).periods[0]?.phases ?? []
    expect(phase).toMatchObject({ clockMs: 30 * MIN, workMs: 29 * MIN })
  })

  it('marks the run with the longest measured duration: the figure on its card', () => {
    const run = buildRun([
      turn(1, '10:00:00', '13:00:00', { active_ms: 30 * MIN, idle_ms: 150 * MIN }),
      turn(2, '13:30:00', '14:20:00', { active_ms: 50 * MIN }),
    ])
    expect(run.summary).toMatchObject({ longestId: 'r1', longestMs: 3 * 60 * MIN })
  })

  it('counts the time of a subagent as work when the main agent was silent', () => {
    const waiting = turn(1, '10:00:00', '10:50:00', {
      active_ms: 8 * MIN,
      idle_ms: 42 * MIN,
      spawn_ids: ['call-a', 'call-b'],
    })
    const nodes = [subagent('a', 'call-a', '10:02:00', '10:30:00'), subagent('b', 'call-b', '10:20:00', '10:45:00')]
    const alone = buildRun([waiting]).periods[0]?.phases[0]
    const withCrew = buildRun([waiting], [], nodes).periods[0]?.phases[0]
    expect(alone).toMatchObject({ kind: PhaseKind.Run, workMs: 8 * MIN, subagents: 2, crew: [] })
    /** The 2 subagents ran from 10:02 to 10:45 between them: 43 minutes, more than the 8 minutes of the main agent. */
    expect(withCrew).toMatchObject({ kind: PhaseKind.Run, workMs: 43 * MIN, subagents: 2 })
    expect(withCrew?.stretches[0]).toMatchObject({ agentMs: 8 * MIN, crewMs: 43 * MIN, pausedMs: 7 * MIN })
    expect(withCrew?.crew.map((member) => [member.id, member.ms, member.type])).toEqual([
      ['a', 28 * MIN, 'Explore'],
      ['b', 25 * MIN, 'Explore'],
    ])
  })

  it('counts a Workflow run of a stretch as crew: its call comes from the events', () => {
    const work = turn(1, '10:00:00', '10:40:00', { active_ms: 6 * MIN, idle_ms: 34 * MIN })
    const workflow = treeNodeSchema.parse({
      session_id: 'w',
      tree_parent: 'main',
      node_kind: NodeKind.Workflow,
      spawn_calls: ['call-w', 'call-w2'],
      first_ts: `${DAY} 10:03:00`,
      last_ts: `${DAY} 10:33:00`,
    })
    const event = (call: string, n: number) => eventRowSchema.parse({ kind: EventKind.Workflow, n, tool_call_id: call })
    const [phase] =
      buildRun([work], [event('call-w', work.n + 1), event('call-w2', work.n + 5)], [workflow]).periods[0]?.phases ?? []
    expect(phase).toMatchObject({ workMs: 30 * MIN, subagents: 0, workflows: 1 })
    expect(phase?.crew).toMatchObject([{ id: 'w', workflow: true, ms: 30 * MIN }])
  })

  it('cuts the time of a subagent to its stretch', () => {
    const [phase] =
      buildRun(
        [turn(1, '10:00:00', '10:10:00', { spawn_ids: ['call-a'] })],
        [],
        [subagent('a', 'call-a', '10:05:00', '12:00:00')],
      ).periods[0]?.phases ?? []
    expect(phase?.stretches[0]).toMatchObject({ agentMs: 10 * MIN, crewMs: 5 * MIN })
    expect(phase?.workMs).toBe(10 * MIN)
    expect(phase?.crew).toMatchObject([{ id: 'a', ms: 5 * MIN, totalMs: 115 * MIN }])
  })

  it('sums the counts of a phase and keeps its 3 files with the most edits', () => {
    const [steering] = phasesOf([
      turn(1, '10:00:00', '10:00:30', {
        tool_calls: 5,
        reads: 2,
        edits: 2,
        runs: 1,
        errors: 1,
        fresh_tokens: 5000,
        files: ['b.ts', 'a.ts'],
        file_edits: [1, 1],
        file_count: 2,
      }),
      turn(2, '10:01:00', '10:01:30', {
        tool_calls: 7,
        reads: 1,
        edits: 4,
        other_tools: 2,
        thinking: 3,
        fresh_tokens: 2000,
        files: ['a.ts', 'c.ts', 'd.ts'],
        file_edits: [3, 2, 1],
        file_count: 3,
      }),
    ])
    expect(steering).toMatchObject({
      toolCalls: 12,
      reads: 3,
      edits: 6,
      commands: 1,
      otherTools: 2,
      thinking: 3,
      errors: 1,
      freshTokens: 7000,
      fileCount: 5,
    })
    expect(steering?.files).toEqual([
      { path: 'a.ts', edits: 4 },
      { path: 'c.ts', edits: 2 },
      { path: 'b.ts', edits: 1 },
    ])
  })

  it('counts the commits and the compactions of a phase by part number', () => {
    const first = turn(1, '10:00:00', '10:20:00')
    const second = turn(2, '10:25:00', '10:40:00')
    const event = (kind: EventKind, n: number) => eventRowSchema.parse({ kind, n })
    const run = buildRun(
      [first, second],
      [
        event(EventKind.Commit, first.n + 3),
        event(EventKind.Commit, second.n),
        event(EventKind.Compaction, second.last_n),
        event(EventKind.Error, second.n + 1),
      ],
    )
    expect(run.periods[0]?.phases.map((phase) => [phase.commits, phase.compactions])).toEqual([
      [1, 0],
      [1, 1],
    ])
  })

  it('sums the session and names the run with the most work', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:20:00', { tool_calls: 12, errors: 2, fresh_tokens: 100 }),
      turn(2, '10:21:00', '10:21:30', { tool_calls: 1 }),
      turn(3, '10:25:00', '11:05:00', { tool_calls: 12, spawn_ids: ['a'], fresh_tokens: 50 }),
    ])
    expect(run.summary).toEqual({
      startMs: Date.parse(`${DAY}T10:00:00Z`),
      wallMs: 65 * MIN,
      withinMs: 20 * MIN + 30_000 + 40 * MIN,
      betweenMs: MIN + 3.5 * MIN,
      sections: 3,
      untimed: 0,
      workMs: 60 * MIN + 30_000,
      runMs: 60 * MIN,
      steerMs: 90_000,
      idleMs: 65 * MIN - 60 * MIN - 90_000,
      prompts: 3,
      runs: 2,
      steerings: 1,
      floorMs: 5 * MIN,
      toolCalls: 25,
      subagents: 1,
      errors: 2,
      freshTokens: 150,
      longestMs: 40 * MIN,
      longestId: 'r2',
    })
  })

  it('names no longest run with fewer than 2 runs', () => {
    expect(buildRun([turn(1, '10:00:00', '10:20:00')]).summary.longestId).toBeNull()
  })
})

describe('the facts of a section (combined explorer, Astra content in Fable sections)', () => {
  it('reads the columns that only the run trace uses, and gives empty values on an older server', () => {
    const old = sectionTurnSchema.parse({ turn: 1 })
    expect([old.prompt_uid, old.model, old.tools, old.tool_uses, old.failed_uids, old.failed_codes]).toEqual([
      '',
      '',
      [],
      [],
      [],
      [],
    ])
  })

  it('measures where a section starts and how long it lasts, and splits the wall time into within and between sections', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:20:00'),
      turn(2, '10:21:00', '10:21:30'),
      turn(3, '10:25:00', '11:05:00'),
    ])
    const phases = run.periods.flatMap((period) => period.phases)
    expect(phases.map((phase) => [phase.offsetMs, phase.clockMs])).toEqual([
      [0, 20 * MIN],
      [21 * MIN, 30_000],
      [25 * MIN, 40 * MIN],
    ])
    expect(run.summary.withinMs + run.summary.betweenMs).toBe(run.summary.wallMs)
  })

  it('keeps the link targets and the part range of a section: the first prompt, the turns and the parts', () => {
    const first = turn(1, '10:00:00', '10:20:00', { prompt_uid: 'uid-1' })
    const second = turn(2, '10:21:00', '10:21:30')
    const third = turn(3, '10:22:00', '10:22:40')
    const fourth = turn(4, '10:25:00', '11:05:00')
    const steering = buildRun([first, second, third, fourth]).periods[0]?.phases[1]
    expect(
      steering && [
        steering.kind,
        steering.firstTurn,
        steering.lastTurn,
        steering.firstN,
        steering.lastN,
        steering.promptUid,
      ],
    ).toEqual([PhaseKind.Steering, 2, 3, second.first_n, third.last_n, ''])
    expect(buildRun([first]).periods[0]?.phases[0]?.promptUid).toBe('uid-1')
  })

  it('adds the tool counts of the turns, most calls first, and lists the failed calls in part order', () => {
    const run = buildRun([
      turn(1, '10:00:00', '10:00:20', {
        tools: ['Bash', 'Read'],
        tool_uses: [3, 2],
        failed_uids: ['a'],
        failed_tools: ['Bash'],
        failed_labels: ['pnpm test'],
        failed_codes: [1],
      }),
      turn(2, '10:00:30', '10:00:50', {
        tools: ['Read', 'Edit'],
        tool_uses: [4, 1],
        failed_uids: ['b'],
        failed_tools: ['Edit'],
        failed_labels: [''],
        failed_codes: [null],
      }),
    ])
    const phase = run.periods[0]?.phases[0]
    expect(phase?.tools).toEqual([
      { name: 'Read', uses: 6 },
      { name: 'Bash', uses: 3 },
      { name: 'Edit', uses: 1 },
    ])
    expect(phase?.failures).toEqual([
      { uid: 'a', tool: 'Bash', label: 'pnpm test', exitCode: 1, turn: 1 },
      { uid: 'b', tool: 'Edit', label: '', exitCode: null, turn: 2 },
    ])
  })

  it('lists at most 8 failed calls', () => {
    const many = (uids: string[]) => ({
      failed_uids: uids,
      failed_tools: uids.map(() => 'Bash'),
      failed_labels: uids.map(() => ''),
      failed_codes: uids.map(() => 1),
    })
    const run = buildRun([
      turn(1, '10:00:00', '10:00:30', many(['a', 'b', 'c', 'd', 'e'])),
      turn(2, '10:00:40', '10:01:00', many(['f', 'g', 'h', 'i', 'j'])),
    ])
    expect(run.periods[0]?.phases[0]?.failures.map((failure) => failure.uid)).toEqual(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].slice(0, FAILURES_MAX),
    )
  })

  it('counts the prompts with no valid time', () => {
    expect(
      buildRun([turn(1, '10:00:00', '10:01:00'), sectionTurnSchema.parse({ turn: 2, n: 99, ts: '', last_ts: '' })])
        .summary.untimed,
    ).toBe(1)
  })
})

describe(phaseAtTurn.name, () => {
  const run = buildRun([
    turn(1, '10:00:00', '10:20:00'),
    turn(2, '10:21:00', '10:21:30'),
    turn(3, '10:22:00', '10:22:40'),
    turn(4, '10:25:00', '11:05:00'),
  ])

  it('finds the section that starts at a turn, and the section that holds a turn inside it', () => {
    expect(phaseAtTurn(run, 1)?.id).toBe('r1')
    expect(phaseAtTurn(run, 2)?.id).toBe('g2')
    expect(phaseAtTurn(run, 3)?.id).toBe('g2')
    expect(phaseAtTurn(run, 4)?.id).toBe('r2')
  })

  it('gives null for a turn that no section holds', () => {
    expect(phaseAtTurn(run, 9)).toBeNull()
  })
})

describe(percentText.name, () => {
  it('rounds to a whole percent, says "Under 1%" for a share that rounds to 0, and never says more than 100%', () => {
    expect(percentText(12, 100)).toBe('12%')
    expect(percentText(1, 1000)).toBe('Under 1%')
    expect(percentText(0, 100)).toBe('0%')
    expect(percentText(5, 0)).toBe('0%')
    expect(percentText(150, 100)).toBe('100%')
  })
})
