import { describe, expect, it } from 'vitest'
import { HOME_QUERY_LIMIT, HOME_SLOTS, HomeSlot, QueryQueue } from './query-queue'

describe('QueryQueue', () => {
  it('lets the first 5 Home slots run and holds the 6th until a slot before it settles', () => {
    const queue = new QueryQueue(HOME_SLOTS, HOME_QUERY_LIMIT)
    const [first, second, third, fourth, fifth, sixth] = HOME_SLOTS
    expect([first, second, third, fourth, fifth].every((slot) => slot && queue.allowed(slot))).toBe(true)
    expect(sixth && queue.allowed(sixth)).toBe(false)
    if (first) queue.report(first, false)
    expect(sixth && queue.allowed(sixth)).toBe(true)
  })

  it('counts a slot that has not reported as waiting, and an off slot as settled', () => {
    const queue = new QueryQueue(HOME_SLOTS, HOME_QUERY_LIMIT)
    for (const slot of HOME_SLOTS.slice(0, -1)) queue.report(slot, false)
    expect(queue.allowed(HomeSlot.ShellErrors)).toBe(true)
    queue.report(HomeSlot.Totals, true)
    expect(queue.allowed(HomeSlot.ShellErrors)).toBe(true)
  })

  it('takes the order and the limit of its page', () => {
    const queue = new QueryQueue(['a', 'b', 'c', 'd'], 2)
    expect(queue.allowed('b')).toBe(true)
    expect(queue.allowed('c')).toBe(false)
    queue.report('a', false)
    expect(queue.allowed('c')).toBe(true)
    expect(queue.allowed('d')).toBe(false)
  })
})
