import { describe, expect, it } from 'vitest'
import { fitCount, type LineBox, pullRequestValue } from './context-line-model'

const box = (patch: Partial<LineBox> = {}): LineBox => ({
  width: 300,
  used: 100,
  gap: 10,
  lines: 1,
  more: 30,
  moreAlways: false,
  ...patch,
})

describe(fitCount.name, () => {
  it('shows every item that fits on one line, with no "+N"', () => {
    expect(fitCount([50, 50], box())).toBe(2)
  })

  it('leaves room for "+N" after the last shown item when one item is hidden', () => {
    expect(fitCount([80, 80, 80], box())).toBe(1)
    expect(fitCount([40, 40, 120], box())).toBe(2)
  })

  it('keeps room for "+N" when more pull requests than chips exist', () => {
    expect(fitCount([90, 90], box())).toBe(2)
    expect(fitCount([90, 90], box({ moreAlways: true }))).toBe(1)
  })

  it('wraps to a second line on a phone', () => {
    expect(fitCount([150, 150, 150], box({ lines: 2 }))).toBe(2)
    expect(fitCount([150, 140], box({ lines: 2 }))).toBe(2)
  })

  it('shows no item when the start of the line takes all the room', () => {
    expect(fitCount([20], box({ used: 400 }))).toBe(0)
  })
})

describe(pullRequestValue.name, () => {
  it('counts older own pull requests and links to other repositories in "+N"', () => {
    expect(pullRequestValue(5, 9, 3)).toEqual({ othersOnly: false, extra: 7 })
    expect(pullRequestValue(2, 2, 0)).toEqual({ othersOnly: false, extra: 0 })
  })

  it('shows one text control when the session has only links to other repositories', () => {
    expect(pullRequestValue(0, 0, 3)).toEqual({ othersOnly: true, extra: 0 })
    expect(pullRequestValue(0, 0, 0)).toEqual({ othersOnly: false, extra: 0 })
  })
})
