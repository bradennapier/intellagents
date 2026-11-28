import { describe, expect, it } from 'vitest'
import { repeatsText, tipPosition } from './text-tip'

const view = { width: 1000, height: 600 }
const tip = { width: 200, height: 30 }

describe('tipPosition', () => {
  it('puts the tooltip below a narrow element, centered on it', () => {
    expect(tipPosition({ left: 400, top: 100, width: 40, height: 20 }, tip, view, 410)).toEqual({ left: 320, top: 126 })
  })

  it('centers the tooltip on the pointer for a wide element', () => {
    expect(tipPosition({ left: 0, top: 100, width: 900, height: 40 }, tip, view, 700).left).toBe(600)
  })

  it('centers on a wide element for keyboard focus, which has no pointer', () => {
    expect(tipPosition({ left: 0, top: 100, width: 900, height: 40 }, tip, view, null).left).toBe(350)
  })

  it('puts the tooltip above an element at the bottom of the window', () => {
    expect(tipPosition({ left: 400, top: 570, width: 40, height: 20 }, tip, view, 410).top).toBe(534)
  })

  it('keeps the tooltip inside the window at each side', () => {
    expect(tipPosition({ left: 0, top: 100, width: 20, height: 20 }, tip, view, 5).left).toBe(8)
    expect(tipPosition({ left: 980, top: 100, width: 20, height: 20 }, tip, view, 990).left).toBe(792)
  })

  it('stays below, inside the window, when the tooltip fits on neither side', () => {
    expect(tipPosition({ left: 400, top: 10, width: 40, height: 580 }, tip, view, 410).top).toBe(562)
  })
})

describe('repeatsText', () => {
  it('ignores white space differences', () => {
    expect(repeatsText('feature/tree  pane', ' feature/tree\npane ')).toBe(true)
  })

  it('is false when the tooltip adds text', () => {
    expect(repeatsText('Nov 19, 2026, 2:14 PM EST', '3 hours ago')).toBe(false)
    expect(repeatsText('Close Ask', '')).toBe(false)
  })
})
