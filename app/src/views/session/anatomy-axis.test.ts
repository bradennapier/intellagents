import { describe, expect, it } from 'vitest'
import { requestTicks, valueTicks } from './anatomy-axis'

describe(requestTicks.name, () => {
  it('ends and labels whole requests for 0 to 5 requests', () => {
    expect(requestTicks(0, 4)).toEqual([])
    expect(requestTicks(1, 4)).toEqual([1])
    expect(requestTicks(2, 4)).toEqual([1, 2])
    expect(requestTicks(3, 4)).toEqual([1, 2, 3])
    expect(requestTicks(4, 4)).toEqual([1, 2, 3, 4])
    expect(requestTicks(5, 4)).toEqual([1, 2, 4])
  })

  it('labels request 1 and each round step of a long transcript', () => {
    expect(requestTicks(439, 4)).toEqual([1, 200, 400])
    expect(requestTicks(100, 4)).toEqual([1, 25, 50, 75, 100])
  })
})

describe(valueTicks.name, () => {
  it('starts at 0 and stops at the tallest bar', () => {
    expect(valueTicks(1_000_000, 4)).toEqual([0, 250_000, 500_000, 750_000, 1_000_000])
    expect(valueTicks(0, 4)).toEqual([0])
  })
})
