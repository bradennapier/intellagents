import { describe, expect, it } from 'vitest'
import { whenIdle } from './idle'

describe(whenIdle.name, () => {
  it('runs the work with a timer where requestIdleCallback is missing, as in Safari', async () => {
    expect(typeof globalThis.requestIdleCallback).toBe('undefined')
    let ran = false
    whenIdle(() => {
      ran = true
    }, 5000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toBe(true)
  })

  it('does not run the work after cancel', async () => {
    let ran = false
    const cancel = whenIdle(() => {
      ran = true
    })
    cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toBe(false)
  })
})
