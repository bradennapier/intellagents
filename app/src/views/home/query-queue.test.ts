import { describe, expect, it } from 'vitest'
import { HOME_QUERY_LIMIT, HOME_SLOTS, HomeSlot, QueryQueue, type SlotState, slotPending } from './query-queue'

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

describe('slotPending', () => {
  const slot: SlotState = {
    wanted: true,
    allowed: true,
    failed: false,
    missing: false,
    data: false,
    placeholder: false,
    fetching: false,
  }

  it('holds a place while the query has no data, keeps placeholder data or fetches', () => {
    expect(slotPending(slot)).toBe(true)
    expect(slotPending({ ...slot, data: true, placeholder: true })).toBe(true)
    expect(slotPending({ ...slot, data: true, fetching: true })).toBe(true)
    expect(slotPending({ ...slot, data: true })).toBe(false)
    expect(slotPending({ ...slot, failed: true })).toBe(false)
    expect(slotPending({ ...slot, missing: true })).toBe(false)
    expect(slotPending({ ...slot, wanted: false })).toBe(false)
  })

  it('counts a gated slot as waiting, also with cached data', () => {
    expect(slotPending({ ...slot, allowed: false, data: true })).toBe(true)
    expect(slotPending({ ...slot, allowed: false, wanted: false, data: true })).toBe(false)
  })
})
