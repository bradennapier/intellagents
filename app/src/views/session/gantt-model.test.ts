import { describe, expect, it } from 'vitest'
import {
  agentToRestore,
  clipSlices,
  DENSITY_SLICES,
  densitySlices,
  ganttMemory,
  MIN_DENSITY,
  PHASE_OPEN_MAX,
  phaseGroups,
  phaseLabel,
  phaseLanes,
  PREVIEW_ROWS,
  previewOpen,
  rememberGantt,
  ROW_CHUNK,
  rowsFor,
  startsOpen,
} from './gantt-model'
import { RunStatus, type Span, type WorkflowRun, workflowRunSchema } from './tree-model'
import { isPlainClick } from './SessionTree'

const at = (minute: number) => `2026-11-16T10:${String(minute).padStart(2, '0')}:00.000Z`
const agent = (
  session_id: string,
  phase: string,
  phase_order: number,
  from: number,
  to: number,
  status: RunStatus = RunStatus.Done,
): WorkflowRun =>
  workflowRunSchema.parse({
    session_id,
    tree_parent: 'wf_1',
    workflow_phase: phase,
    phase_order,
    start_order: from,
    first_ts: at(from),
    last_ts: at(to),
    status,
  })
const span = (from: number, to: number): Span => ({ start: Date.parse(at(from)), end: Date.parse(at(to)) })

describe(phaseGroups.name, () => {
  it('groups a run by phase in phase order, with agents without a phase last', () => {
    const groups = phaseGroups([
      agent('fix', 'Fix', 2, 30, 31),
      agent('old', '', 0, 5, 6),
      agent('b2', 'Build', 1, 20, 21),
      agent('b1', 'Build', 1, 10, 11),
    ])
    expect(groups.map((group) => [group.phase, group.runs.map((run) => run.session_id)])).toEqual([
      ['Build', ['b1', 'b2']],
      ['Fix', ['fix']],
      ['', ['old']],
    ])
  })
})

describe(densitySlices.name, () => {
  it('counts each agent in every slice its run time touches, and scales heights to the busiest slice', () => {
    const slices = densitySlices(
      [agent('a', 'P', 1, 0, 10), agent('b', 'P', 1, 0, 4), agent('c', 'P', 1, 8, 10)],
      span(0, 10),
      10,
    )
    expect(slices.map((slice) => [slice.at, slice.count])).toEqual([
      [0, 2],
      [10, 2],
      [20, 2],
      [30, 2],
      [40, 2],
      [50, 1],
      [60, 1],
      [70, 1],
      [80, 2],
      [90, 2],
    ])
    expect(slices[0]!.height).toBe(1)
    expect(slices[5]!.height).toBe(MIN_DENSITY)
  })

  it('leaves out empty slices, and returns nothing without a span', () => {
    const slices = densitySlices([agent('a', 'P', 1, 0, 1), agent('b', 'P', 1, 9, 10)], span(0, 10), 10)
    expect(slices.map((slice) => slice.at)).toEqual([0, 10, 90])
    expect(densitySlices([agent('a', 'P', 1, 0, 1)], null)).toEqual([])
  })

  it('puts every agent in the first slice when the span has no length', () => {
    const slices = densitySlices([agent('a', 'P', 1, 5, 5), agent('b', 'P', 1, 5, 5)], span(5, 5), 10)
    expect(slices).toEqual([{ at: 0, width: 10, count: 2, height: 1 }])
  })

  it('uses the default slice count over the whole axis', () => {
    const slices = densitySlices([agent('a', 'P', 1, 0, 50)], span(0, 50))
    expect(slices).toHaveLength(DENSITY_SLICES)
    expect(slices.every((slice) => slice.height === 1)).toBe(true)
  })
})

describe(clipSlices.name, () => {
  it('cuts the first and last slices to the phase band and drops slices outside it', () => {
    const slices = [
      { at: 0, width: 10, count: 1, height: 1 },
      { at: 10, width: 10, count: 1, height: 1 },
      { at: 20, width: 10, count: 1, height: 1 },
      { at: 30, width: 10, count: 1, height: 1 },
    ]
    expect(clipSlices(slices, { left: 15, width: 10 }).map((slice) => [slice.at, slice.width])).toEqual([
      [15, 5],
      [20, 5],
    ])
  })
})

describe(phaseLanes.name, () => {
  it('gives each phase its span on the axis, its peak, its failed agents and a strip inside its band', () => {
    const runs = [
      agent('f1', 'Find', 1, 0, 20),
      agent('f2', 'Find', 1, 5, 15),
      agent('v1', 'Verify', 2, 20, 40, RunStatus.Failed),
      agent('v2', 'Verify', 2, 30, 40),
    ]
    const lanes = phaseLanes(runs, span(0, 40))
    expect(lanes.map((lane) => [lane.phase, lane.peak, lane.failed])).toEqual([
      ['Find', 2, 0],
      ['Verify', 2, 1],
    ])
    expect(lanes[0]!.bar).toEqual({ left: 0, width: 50 })
    expect(lanes[1]!.bar).toEqual({ left: 50, width: 50 })
    expect(lanes[1]!.density.every((slice) => slice.at >= 50 && slice.at + slice.width <= 100.000001)).toBe(true)
  })

  it('opens a phase of exactly the limit, and closes a phase of one more', () => {
    const phase = (name: string, order: number, size: number) =>
      Array.from({ length: size }, (_, index) => agent(`${name}${index}`, name, order, 0, 1))
    const lanes = phaseLanes([...phase('Edge', 1, PHASE_OPEN_MAX), ...phase('Over', 2, PHASE_OPEN_MAX + 1)], span(0, 1))
    expect(lanes.map((lane) => [lane.phase, lane.runs.length, startsOpen(lane)])).toEqual([
      ['Edge', 30, true],
      ['Over', 31, false],
    ])
  })

  it('opens small phases at the start, and names a phase without a name by its run', () => {
    const many = Array.from({ length: PHASE_OPEN_MAX + 1 }, (_, index) => agent(`v${index}`, 'Verify', 2, 1, 2))
    const lanes = phaseLanes([agent('f1', 'Find', 1, 0, 1), ...many, agent('old', '', 0, 0, 1)], span(0, 2))
    expect(lanes.map(startsOpen)).toEqual([true, false, true])
    expect(lanes.map((lane) => phaseLabel(lane, lanes))).toEqual(['Find', 'Verify', 'Agents without a phase'])
    const single = phaseLanes([agent('old', '', 0, 0, 1)], span(0, 1))
    expect(phaseLabel(single[0]!, single)).toBe('All agents')
  })
})

describe(rowsFor.name, () => {
  it('renders whole steps up to the row that Back brings back, at most the phase size', () => {
    expect([
      rowsFor(-1, 303),
      rowsFor(0, 303),
      rowsFor(ROW_CHUNK - 1, 303),
      rowsFor(ROW_CHUNK, 303),
      rowsFor(150, 303),
      rowsFor(302, 303),
      rowsFor(-1, 8),
    ]).toEqual([ROW_CHUNK, ROW_CHUNK, ROW_CHUNK, 2 * ROW_CHUNK, 160, 303, 8])
  })
})

describe('the memory of a Gantt across a remount', () => {
  it('keeps the phases, and brings the opened agent back only on the history entry of its click', () => {
    expect(ganttMemory('wf_new')).toEqual({ toggled: new Set(), opened: null })
    rememberGantt('wf_mem', { toggled: new Set(['Verify']) })
    rememberGantt('wf_mem', { opened: { agent: 'a151', entry: 'k1' } })
    const memo = ganttMemory('wf_mem')
    expect([...memo.toggled]).toEqual(['Verify'])
    expect([
      agentToRestore(memo, 'k1'),
      agentToRestore(memo, 'k2'),
      agentToRestore(memo, ''),
      agentToRestore(ganttMemory('wf_new'), 'k1'),
    ]).toEqual(['a151', null, null, null])
  })
})

describe(isPlainClick.name, () => {
  it('is true only for a primary click without a modifier key, which navigates in this tab', () => {
    const click = (
      fields: Partial<Record<'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', number | boolean>>,
    ) =>
      ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...fields }) as Parameters<
        typeof isPlainClick
      >[0]
    expect(
      [
        click({}),
        click({ metaKey: true }),
        click({ ctrlKey: true }),
        click({ shiftKey: true }),
        click({ altKey: true }),
        click({ button: 1 }),
      ].map(isPlainClick),
    ).toEqual([true, false, false, false, false, false])
  })
})

describe(previewOpen.name, () => {
  const lane = (phase: string, count: number) => ({
    phase,
    runs: Array.from({ length: count }, (_, i) => agent(`${phase}${i}`, phase, 1, i, i + 1)),
  })

  it('opens phases in start order while their rows fit the budget', () => {
    expect([...previewOpen([lane('Plan', 1), lane('Build', 3), lane('Report', 1)])]).toEqual([
      'Plan',
      'Build',
      'Report',
    ])
  })

  it('keeps a phase closed when it does not fit, and still opens a later phase that fits', () => {
    expect([...previewOpen([lane('Plan', 1), lane('Audit', 3), lane('Fix', 51), lane('Report', 1)])]).toEqual([
      'Plan',
      'Audit',
      'Report',
    ])
  })

  it('opens a phase that uses the whole budget, and not one more row', () => {
    expect([...previewOpen([lane('A', PREVIEW_ROWS), lane('B', 1)])]).toEqual(['A'])
    expect([...previewOpen([lane('A', PREVIEW_ROWS + 1)])]).toEqual([])
  })
})
