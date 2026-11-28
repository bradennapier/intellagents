import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWheelLatch,
  LATCH_DELAY_MS,
  pickLatch,
  POINTER_RELEASE_PX,
  ScrollAxis,
  type Scroller,
  type WheelStep,
  wheelDirection,
} from './scroll-latch'

/** A fake scroll container: `room` is how far it can still move down (positive sign) and up (negative sign). */
function box(
  node: string,
  room: { down: number; up: number },
  contains = false,
): Scroller<string> & { room: { down: number; up: number } } {
  return {
    node,
    room,
    canScroll: (_axis, sign) => (sign > 0 ? room.down > 0 : room.up > 0),
    containsChain: () => contains,
  }
}

const step = (
  chain: readonly Scroller<string>[],
  sign: 1 | -1,
  extra: Partial<WheelStep<string>> = {},
): WheelStep<string> => ({
  axis: ScrollAxis.Y,
  sign,
  zoom: false,
  optedOut: false,
  x: 100,
  y: 100,
  chain: () => chain,
  ...extra,
})

describe('pickLatch', () => {
  it('picks the innermost container that can move in the wheel direction', () => {
    const inner = box('inner', { down: 50, up: 0 })
    const page = box('page', { down: 900, up: 900 })
    expect(pickLatch([inner, page], ScrollAxis.Y, 1)).toBe('inner')
  })

  it('passes over a nested container at its edge in the wheel direction', () => {
    const inner = box('inner', { down: 0, up: 300 })
    const page = box('page', { down: 900, up: 900 })
    expect(pickLatch([inner, page], ScrollAxis.Y, 1)).toBe('page')
    expect(pickLatch([inner, page], ScrollAxis.Y, -1)).toBe('inner')
  })

  it('stops at a container whose own overscroll-behavior contains the chain', () => {
    const inner = box('inner', { down: 0, up: 0 }, true)
    const page = box('page', { down: 900, up: 900 })
    expect(pickLatch([inner, page], ScrollAxis.Y, 1)).toBe('inner')
  })

  it('latches the outermost container when nothing can move', () => {
    expect(pickLatch([box('inner', { down: 0, up: 0 }), box('page', { down: 0, up: 0 })], ScrollAxis.Y, 1)).toBe('page')
    expect(pickLatch([], ScrollAxis.Y, 1)).toBeNull()
  })
})

describe('createWheelLatch', () => {
  const calls: string[] = []
  const effects = {
    latch: (node: string, axis: string) => calls.push(`latch ${node} ${axis}`),
    release: (node: string) => calls.push(`release ${node}`),
  }

  beforeEach(() => {
    vi.useFakeTimers()
    calls.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('keeps the page latched while the scroll passes over a nested container', () => {
    const latch = createWheelLatch(effects)
    const page = box('page', { down: 900, up: 900 })
    const nested = box('tool-output', { down: 400, up: 0 })
    expect(latch.wheel(step([page], 1))).toBe('page')
    vi.advanceTimersByTime(60)
    /** The content moved: the tool output is under the pointer now. The gesture still scrolls the page. */
    expect(latch.wheel(step([nested, page], 1))).toBe('page')
    vi.advanceTimersByTime(60)
    expect(latch.wheel(step([nested, page], 1))).toBe('page')
    expect(calls).toEqual(['latch page y'])
  })

  it('lets the nested container take the scroll only after a pause', () => {
    const latch = createWheelLatch(effects)
    const page = box('page', { down: 900, up: 900 })
    const nested = box('tool-output', { down: 400, up: 0 })
    latch.wheel(step([page], 1))
    vi.advanceTimersByTime(LATCH_DELAY_MS - 1)
    expect(latch.state().latched).toBe('page')
    vi.advanceTimersByTime(1)
    expect(latch.state().latched).toBeNull()
    expect(latch.wheel(step([nested, page], 1))).toBe('tool-output')
    expect(calls).toEqual(['latch page y', 'release page', 'latch tool-output y'])
  })

  it('keeps a nested container latched at its edge, in both directions, until a pause', () => {
    const latch = createWheelLatch(effects)
    const page = box('page', { down: 900, up: 900 })
    const nested = box('tool-output', { down: 120, up: 0 })
    expect(latch.wheel(step([nested, page], 1))).toBe('tool-output')
    nested.room.down = 0
    nested.room.up = 120
    vi.advanceTimersByTime(100)
    /** At the bottom edge, still scrolling down: the page does not take the scroll. */
    expect(latch.wheel(step([nested, page], 1))).toBe('tool-output')
    vi.advanceTimersByTime(100)
    expect(latch.wheel(step([nested, page], -1))).toBe('tool-output')
    vi.advanceTimersByTime(100)
    expect(latch.wheel(step([nested, page], 1))).toBe('tool-output')
    expect(calls).toEqual(['latch tool-output y'])
  })

  it('after a pause at the bottom edge: down scrolls the page, up scrolls the nested container', () => {
    const latch = createWheelLatch(effects)
    const page = box('page', { down: 900, up: 900 })
    const nested = box('tool-output', { down: 0, up: 300 })
    expect(latch.wheel(step([nested, page], 1))).toBe('page')
    vi.advanceTimersByTime(LATCH_DELAY_MS)
    expect(latch.wheel(step([nested, page], -1))).toBe('tool-output')
    /** A reversal inside the gesture keeps the latch: the nested container scrolls back down. */
    vi.advanceTimersByTime(50)
    expect(latch.wheel(step([nested, page], 1))).toBe('tool-output')
  })

  it('ends the gesture when the pointer moves to act, so hover and clicks come back', () => {
    const latch = createWheelLatch(effects)
    latch.wheel(step([box('page', { down: 900, up: 900 })], 1))
    latch.pointerMove(100 + POINTER_RELEASE_PX - 1, 100)
    expect(latch.state().latched).toBe('page')
    latch.pointerMove(100, 100 + POINTER_RELEASE_PX)
    expect(latch.state().latched).toBeNull()
    expect(calls).toEqual(['latch page y', 'release page'])
  })

  it('never latches a zoom, and a zoom ends a gesture', () => {
    const latch = createWheelLatch(effects)
    const page = box('page', { down: 900, up: 900 })
    latch.wheel(step([page], 1))
    expect(latch.wheel(step([page], 1, { zoom: true }))).toBeNull()
    expect(latch.state().latched).toBeNull()
    expect(latch.wheel(step([page], 1, { zoom: true }))).toBeNull()
    expect(calls).toEqual(['latch page y', 'release page'])
  })

  it('does not start a gesture on an element that opted out', () => {
    const latch = createWheelLatch(effects)
    expect(latch.wheel(step([box('timeline', { down: 9, up: 9 })], 1, { optedOut: true }))).toBeNull()
    expect(calls).toEqual([])
  })

  it('records the axis of the gesture', () => {
    const latch = createWheelLatch(effects)
    latch.wheel(step([box('code', { down: 40, up: 0 })], 1, { axis: ScrollAxis.X }))
    expect(latch.state()).toEqual({ latched: 'code', axis: ScrollAxis.X })
    expect(calls).toEqual(['latch code x'])
  })
})

describe('wheelDirection', () => {
  it('reads the larger delta, and Shift with a vertical wheel as sideways', () => {
    expect(wheelDirection({ deltaX: 0, deltaY: 100, shiftKey: false })).toEqual({ axis: ScrollAxis.Y, sign: 1 })
    expect(wheelDirection({ deltaX: 0, deltaY: -3, shiftKey: false })).toEqual({ axis: ScrollAxis.Y, sign: -1 })
    expect(wheelDirection({ deltaX: -40, deltaY: 4, shiftKey: false })).toEqual({ axis: ScrollAxis.X, sign: -1 })
    expect(wheelDirection({ deltaX: 0, deltaY: 100, shiftKey: true })).toEqual({ axis: ScrollAxis.X, sign: 1 })
  })
})
