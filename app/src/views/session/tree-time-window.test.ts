import { describe, expect, it } from 'vitest'
import {
  activityBuckets,
  activityRowSchema,
  activityStep,
  binActivity,
  compactDuration,
  elapsedLabel,
  errorTimes,
  estimateRangeTotals,
  familyErrorTimes,
  fitTimeWindow,
  isFullWindow,
  MIN_WINDOW_MS,
  panWindow,
  rangeAgents,
  rangeTotals,
  timeRuler,
  windowBarPosition,
  windowFromEdges,
  windowFromOffsets,
  windowOffsets,
  zoomWindow,
} from './tree-time-window'
import { type Span, type TreeNode, treeNodeSchema } from './tree-model'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const origin = Date.parse('2026-11-16T10:00:00.000Z')
const span = (start: number, end: number): Span => ({ start: origin + start, end: origin + end })
const recordedNode = (session_id: string, start: number, end: number, tree_parent = 'root'): TreeNode =>
  treeNodeSchema.parse({
    session_id,
    tree_parent,
    first_ts: new Date(origin + start).toISOString(),
    last_ts: new Date(origin + end).toISOString(),
  })

describe('visible Gantt bars', () => {
  const window = span(100, 200)

  it('clips bars before and after the selected window', () => {
    expect(windowBarPosition(span(60, 140), window)).toEqual({ left: 0, width: 40 })
    expect(windowBarPosition(span(160, 220), window)).toEqual({ left: 60, width: 40 })
    expect(windowBarPosition(span(60, 220), window)).toEqual({ left: 0, width: 100 })
    expect(windowBarPosition(span(125, 175), window)).toEqual({ left: 25, width: 50 })
  })

  it('does not promote adjoining runs to point markers', () => {
    expect(windowBarPosition(span(50, 100), window)).toBeNull()
    expect(windowBarPosition(span(200, 250), window)).toBeNull()
    expect(windowBarPosition(span(40, 70), window)).toBeNull()
  })

  it('preserves true point records, including the recording endpoint', () => {
    expect(windowBarPosition(span(100, 100), window)).toEqual({ left: 0, width: 0 })
    expect(windowBarPosition(span(150, 150), window)).toEqual({ left: 50, width: 0 })
    expect(windowBarPosition(span(200, 200), window)).toEqual({ left: 100, width: 0 })
    expect(windowBarPosition(span(201, 201), window)).toBeNull()
    expect(windowBarPosition(span(190, 195), span(191, 191))).toBeNull()
    expect(windowBarPosition(span(191, 191), span(191, 191))).toEqual({ left: 0, width: 0 })
  })

  it('rejects broken intervals and windows', () => {
    expect(windowBarPosition(span(130, 120), window)).toBeNull()
    expect(windowBarPosition({ start: NaN, end: origin + 120 }, window)).toBeNull()
    expect(windowBarPosition(span(130, 140), { start: origin, end: Infinity })).toBeNull()
  })
})

describe('fit an elapsed window', () => {
  const full = span(0, 100)

  it('floors the width and start to milliseconds', () => {
    expect(fitTimeWindow(full, origin + 50.9, 21.7)).toEqual(span(40, 61))
    expect(fitTimeWindow(full, origin + 18, 0)).toEqual(span(17, 18))
  })

  it('slides at each edge while keeping its width', () => {
    expect(fitTimeWindow(full, origin - 50, 40)).toEqual(span(0, 40))
    expect(fitTimeWindow(full, origin + 200, 40)).toEqual(span(60, 100))
    expect(fitTimeWindow(full, origin + 40, 200)).toEqual(full)
  })

  it('uses the whole span for a missing width and centers when the center is missing', () => {
    expect(fitTimeWindow(full, origin + 4, Infinity)).toEqual(full)
    expect(fitTimeWindow(full, NaN, 30)).toEqual(span(35, 65))
    expect(fitTimeWindow(span(10, 10), Infinity, NaN)).toEqual(span(10, 10))
    expect(fitTimeWindow({ start: origin, end: NaN }, origin, 10)).toEqual(span(0, 0))
  })

  it('keeps integer bounds inside a fractional source span', () => {
    expect(fitTimeWindow(span(10.25, 29.75), origin + 4, 12)).toEqual(span(11, 23))
    expect(fitTimeWindow(span(10.25, 10.75), origin + 10, 12)).toEqual(span(10.25, 10.75))
  })
})

describe('elapsed labels', () => {
  it.each([
    [0, '0ms'],
    [1, '1ms'],
    [999, '999ms'],
    [SECOND, '1s'],
    [59_999, '59.999s'],
    [MINUTE, '1m'],
    [MINUTE + 1, '1m0.001s'],
    [MINUTE + 10, '1m0.01s'],
    [HOUR, '1h'],
    [HOUR + 1, '1:00:00.001'],
    [2 * DAY, '2d'],
    [2 * DAY + 1, '2d 00:00:00.001'],
    [13 * DAY + 999, '13d 00:00:00.999'],
    [2 * DAY + HOUR + MINUTE + SECOND, '2d 01:01:01'],
    [-1_500, '−1.5s'],
    [Infinity, '—'],
  ])('formats %s elapsed milliseconds as %s', (ms, label) => {
    expect(elapsedLabel(ms)).toBe(label)
  })
})

describe('time ruler', () => {
  it('aligns the grid to the recording start when the window starts between nice ticks', () => {
    const axis = timeRuler(span(0, 30_000), span(2_250, 12_250), 800)
    expect(axis.step).toBeCloseTo(20)
    expect(axis.offset).toBeCloseTo(17.5)
    expect(axis.ticks[0]).toEqual({ at: 0, label: '2.25s', align: 'start' })
    expect(axis.ticks.find((tick) => tick.label === '4s')?.at).toBeCloseTo(17.5)
    expect(axis.ticks.at(-1)).toEqual({ at: 100, label: '12.25s', align: 'end' })
  })

  it('keeps well separated and distinct ticks in a 20ms window 16 days into the recording', () => {
    const start = 16 * DAY + 123
    const duration = 20
    const width = 1_200
    const axis = timeRuler(span(0, 17 * DAY), span(start, start + duration), width)
    const numericOffsets = axis.ticks.map(({ at }) => start + (at / 100) * duration)
    expect(axis.ticks.length).toBeGreaterThan(3)
    expect(new Set(axis.ticks.map(({ label }) => label)).size).toBe(axis.ticks.length)
    expect(axis.ticks[0]?.label).toBe('16d 00:00:00.123')
    expect(axis.ticks.at(-1)?.label).toBe('16d 00:00:00.143')
    for (const [index, offset] of numericOffsets.entries()) {
      if (index > 0) expect(offset).toBeGreaterThan(numericOffsets[index - 1] ?? 0)
      if (index > 0 && index < numericOffsets.length - 1) {
        const stepMs = (axis.step / 100) * duration
        expect(offset % stepMs).toBeCloseTo(0)
      }
    }
  })

  it('leaves the end label alone when both endpoint labels do not fit', () => {
    expect(timeRuler(span(0, 10 * DAY), span(9 * DAY + 100, 9 * DAY + 200), 140).ticks).toEqual([
      { at: 100, label: '9d 00:00:00.200', align: 'end' },
    ])
    expect(timeRuler(span(0, WEEK_MS), span(0, WEEK_MS), 600).offset).toBe(0)
    expect(timeRuler(span(0, 100), span(60, 60), 10).ticks).toEqual([{ at: 0, label: '60ms', align: 'start' }])
  })

  it('returns safe styles when timing or available width is invalid', () => {
    expect(timeRuler({ start: NaN, end: 0 }, span(0, 100), 300)).toEqual({ ticks: [], step: 100, offset: 0 })
    expect(timeRuler(span(0, 100), span(0, 100), Infinity).ticks).toEqual([{ at: 100, label: '100ms', align: 'end' }])
  })
})

const WEEK_MS = 7 * DAY

describe('Gantt activity overview', () => {
  it('counts each child run once per intersected half-open bucket', () => {
    const nodes = [
      recordedNode('root', 0, 400, ''),
      recordedNode('clips-left', -40, 20),
      recordedNode('early', 0, 100),
      recordedNode('middle', 100, 300),
      recordedNode('crossing', 50, 201),
      recordedNode('boundary-point', 200, 200),
      recordedNode('last-point', 400, 400),
      recordedNode('starts-at-end', 400, 410),
      recordedNode('outside', -80, -20),
    ]
    expect(activityBuckets(nodes, span(0, 400), 4)).toEqual([3, 2, 3, 1])
  })

  it('puts an instant on a shared boundary only in the next bucket', () => {
    const counts = activityBuckets([recordedNode('edge', 3, 3)], span(0, 11), 55)
    expect(counts[14]).toBe(0)
    expect(counts[15]).toBe(1)
    expect(counts.reduce((total, count) => total + count, 0)).toBe(1)
  })

  it('does not count an interval that ends exactly at a fractional bucket boundary twice', () => {
    const counts = activityBuckets([recordedNode('edge', 0, 3)], span(0, 11), 55)
    expect(counts.slice(0, 15)).toEqual(Array(15).fill(1))
    expect(counts.slice(15)).toEqual(Array(40).fill(0))
  })

  it('keeps a point in a zero-length recording and handles malformed inputs', () => {
    const nodes = [
      recordedNode('point', 0, 0),
      recordedNode('backwards', 10, 0),
      treeNodeSchema.parse({ session_id: 'invalid', tree_parent: 'root', first_ts: 'bad date' }),
    ]
    expect(activityBuckets(nodes, span(0, 0), 3)).toEqual([1, 0, 0])
    expect(activityBuckets(nodes, { start: Infinity, end: 0 }, 3)).toEqual([0, 0, 0])
    expect(activityBuckets(nodes, span(0, 100), NaN)).toEqual([])
    expect(activityBuckets(nodes, span(0, 100), 0)).toEqual([])
  })
})

describe('zoom, pan and the URL range', () => {
  const full = span(0, 10 * MINUTE)

  it('zooms around the anchor and keeps the anchor in place', () => {
    const zoomed = zoomWindow(full, full, origin + 2 * MINUTE, 0.5)
    expect(zoomed.end - zoomed.start).toBe(5 * MINUTE)
    expect((origin + 2 * MINUTE - zoomed.start) / (zoomed.end - zoomed.start)).toBeCloseTo(0.2)
  })

  it('never zooms past the whole tree or below the shortest range', () => {
    expect(zoomWindow(full, span(MINUTE, 2 * MINUTE), origin, 100)).toEqual(full)
    const tiny = zoomWindow(full, span(MINUTE, MINUTE + 100), origin + MINUTE, 0.01)
    expect(tiny.end - tiny.start).toBe(MIN_WINDOW_MS)
  })

  it('pans inside the tree and keeps the width at the edges', () => {
    expect(panWindow(full, span(MINUTE, 2 * MINUTE), 30 * SECOND)).toEqual(
      span(MINUTE + 30 * SECOND, 2 * MINUTE + 30 * SECOND),
    )
    expect(panWindow(full, span(MINUTE, 2 * MINUTE), -5 * MINUTE)).toEqual(span(0, MINUTE))
    expect(panWindow(full, span(8 * MINUTE, 9 * MINUTE), 5 * MINUTE)).toEqual(span(9 * MINUTE, 10 * MINUTE))
  })

  it('orders and clips drag edges, and widens a range that is too short', () => {
    expect(windowFromEdges(full, origin + 3 * MINUTE, origin + MINUTE)).toEqual(span(MINUTE, 3 * MINUTE))
    expect(windowFromEdges(full, origin - MINUTE, origin + 20 * MINUTE)).toEqual(full)
    expect(windowFromEdges(full, origin + MINUTE, origin + MINUTE + 10)).toEqual(
      span(MINUTE + 5 - MIN_WINDOW_MS / 2, MINUTE + 5 + MIN_WINDOW_MS / 2),
    )
  })

  it('writes the range as whole milliseconds after the start and reads it back', () => {
    const window = span(MINUTE + 0.4, 2 * MINUTE)
    expect(windowOffsets(full, window)).toEqual({ from: MINUTE, to: 2 * MINUTE })
    expect(windowOffsets(full, full)).toBeNull()
    expect(windowFromOffsets(full, MINUTE, 2 * MINUTE)).toEqual(span(MINUTE, 2 * MINUTE))
    expect(windowFromOffsets(full, 0, 10 * MINUTE)).toBeNull()
    expect(windowFromOffsets(full, undefined, MINUTE)).toBeNull()
    expect(isFullWindow(full, span(0.5, 10 * MINUTE - 0.5))).toBe(true)
  })

  it('picks a bucket length that keeps about 1,500 buckets, and a coarser one when asked', () => {
    expect(activityStep(30 * MINUTE)).toBe(2 * SECOND)
    expect(activityStep(5 * DAY)).toBe(5 * MINUTE)
    expect(activityStep(10 * SECOND)).toBe(SECOND)
    expect(activityStep(5 * DAY, 4)).toBe(20 * MINUTE)
  })
})

describe('range totals and agents', () => {
  const full = span(0, 10 * MINUTE)
  const step = MINUTE
  const row = (
    session_id: string,
    minute: number,
    tool_calls: number,
    tool_errors = 0,
    fresh_tokens = 0,
    cache_read_tokens = 0,
  ) =>
    activityRowSchema.parse({
      session_id,
      bucket_ms: origin + minute * MINUTE,
      tool_calls,
      tool_errors,
      fresh_tokens,
      cache_read_tokens,
    })
  const rows = [
    row('root', 0, 10, 1, 100, 1000),
    row('a', 1, 4, 0, 40, 400),
    row('a', 2, 6, 2, 60, 600),
    row('b', 9, 2, 0, 20, 200),
  ]

  it('counts every bucket once when the whole tree is visible', () => {
    expect(rangeTotals(rows, step, full, full)).toEqual({
      toolCalls: 22,
      toolErrors: 3,
      freshTokens: 220,
      cacheReadTokens: 2200,
      estimated: false,
    })
  })

  it('splits a bucket at an edge of the range and marks the totals as estimated', () => {
    expect(rangeTotals(rows, step, full, span(MINUTE + 30 * SECOND, 3 * MINUTE))).toEqual({
      toolCalls: 8,
      toolErrors: 2,
      freshTokens: 80,
      cacheReadTokens: 800,
      estimated: true,
    })
  })

  it('reads a row without cache reads as 0, so the totals are never NaN', () => {
    const old = activityRowSchema.parse({ session_id: 'root', bucket_ms: origin, tool_calls: 1, fresh_tokens: 5 })
    expect(rangeTotals([old], step, full, full)).toMatchObject({ freshTokens: 5, cacheReadTokens: 0 })
  })

  it('cuts the first bucket to the tree, so a tree that starts inside a bucket still counts in full', () => {
    const late = span(30 * SECOND, 10 * MINUTE)
    expect(rangeTotals([row('root', 0, 10)], step, late, late).toolCalls).toBe(10)
  })

  it('limits the totals to some nodes', () => {
    expect(rangeTotals(rows, step, full, full, new Set(['a'])).toolCalls).toBe(10)
  })

  it('estimates from node totals by the share of each run in the range', () => {
    const half = treeNodeSchema.parse({
      session_id: 'x',
      tree_parent: 'root',
      first_ts: new Date(origin).toISOString(),
      last_ts: new Date(origin + 2 * MINUTE).toISOString(),
      tool_calls: 10,
      fresh_tokens: 100,
      cache_read_tokens: 3000,
    })
    expect(estimateRangeTotals([half], span(MINUTE, 5 * MINUTE))).toEqual({
      toolCalls: 5,
      toolErrors: 0,
      freshTokens: 50,
      cacheReadTokens: 1500,
      estimated: true,
    })
  })

  it('counts the agents in a range and the most at once', () => {
    const nodes = [
      recordedNode('top', 0, 10 * MINUTE, ''),
      recordedNode('a', 0, 4 * MINUTE),
      recordedNode('b', MINUTE, 2 * MINUTE),
      recordedNode('c', 4 * MINUTE, 6 * MINUTE),
      recordedNode('d', 3 * MINUTE, 3 * MINUTE),
    ]
    expect(rangeAgents(nodes, full)).toEqual({ active: 4, peak: 2 })
    expect(rangeAgents(nodes, span(5 * MINUTE, 9 * MINUTE))).toEqual({ active: 1, peak: 1 })
    expect(rangeAgents(nodes, span(7 * MINUTE, 9 * MINUTE))).toEqual({ active: 0, peak: 0 })
  })

  it('bins the activity for the overview and lists the error times per node', () => {
    const bins = binActivity(rows, step, full, 10)
    expect(bins.toolCalls).toEqual([10, 4, 6, 0, 0, 0, 0, 0, 0, 2])
    expect(bins.toolErrors[2]).toBe(2)
    expect(errorTimes(rows, step).get('a')).toEqual([origin + 2.5 * MINUTE])
  })

  it('merges the error times of a family, each bucket once, so a closed family shows the errors of its hidden sessions', () => {
    const top = recordedNode('top', 0, 10 * MINUTE, '')
    const lead = recordedNode('lead', 0, 9 * MINUTE, 'top')
    const kid = recordedNode('kid', 0, 4 * MINUTE, 'lead')
    const grand = recordedNode('grand', 0, 2 * MINUTE, 'kid')
    const quiet = recordedNode('quiet', 0, MINUTE, 'top')
    const children = new Map([
      ['top', [lead, quiet]],
      ['lead', [kid]],
      ['kid', [grand]],
    ])
    const byNode = new Map([
      ['lead', [origin + 3 * MINUTE]],
      ['kid', [origin + 2 * MINUTE, origin + 3 * MINUTE]],
      ['grand', [origin + MINUTE]],
    ])
    const families = familyErrorTimes(top, children, byNode)
    expect(families.get('lead')).toEqual([origin + MINUTE, origin + 2 * MINUTE, origin + 3 * MINUTE])
    expect(families.get('kid')).toEqual([origin + MINUTE, origin + 2 * MINUTE, origin + 3 * MINUTE])
    expect(families.get('top')).toEqual([origin + MINUTE, origin + 2 * MINUTE, origin + 3 * MINUTE])
    expect(families.has('grand')).toBe(false)
    expect(families.has('quiet')).toBe(false)
  })
})

describe('compactDuration', () => {
  it('uses the two largest units', () => {
    expect(compactDuration(400)).toBe('0.4s')
    expect(compactDuration(36 * SECOND)).toBe('36s')
    expect(compactDuration(5 * MINUTE + 29 * SECOND)).toBe('5m 29s')
    expect(compactDuration(2 * HOUR + 17 * MINUTE + 5 * SECOND)).toBe('2h 17m')
    expect(compactDuration(5 * DAY + 4 * HOUR)).toBe('5d 4h')
    expect(compactDuration(3 * HOUR)).toBe('3h')
  })
})
