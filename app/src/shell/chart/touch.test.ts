import type { PointerEvent } from 'react'
import { describe, expect, it } from 'vitest'
import { createTapToConfirm } from './touch'

const down = (pointerType: string) => ({ pointerType }) as PointerEvent

describe(createTapToConfirm.name, () => {
  it('acts on every mouse select', () => {
    const tap = createTapToConfirm()
    tap.frameProps.onPointerDown(down('mouse'))
    expect(tap.shouldAct('a')).toBe(true)
    expect(tap.shouldAct('a')).toBe(true)
  })

  it('shows the readout on the first touch tap and acts on a second tap on the same mark', () => {
    const tap = createTapToConfirm()
    tap.frameProps.onPointerDown(down('touch'))
    expect(tap.shouldAct('a')).toBe(false)
    expect(tap.shouldAct('b')).toBe(false)
    expect(tap.shouldAct('b')).toBe(true)
    expect(tap.shouldAct('b')).toBe(false)
  })

  it('acts on a keyboard select after a touch tap', () => {
    const tap = createTapToConfirm()
    tap.frameProps.onPointerDown(down('touch'))
    tap.frameProps.onKeyDown()
    expect(tap.shouldAct('a')).toBe(true)
  })
})
