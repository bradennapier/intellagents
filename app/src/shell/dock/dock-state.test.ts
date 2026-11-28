import { describe, expect, it } from 'vitest'
import { clampDockWidth, DOCK_WIDTH_PRESETS, maxDockWidth, nextPreset, prefsFromStored } from './dock-state'

describe('dock width', () => {
  it('opens at 400 px by default', () => {
    expect(prefsFromStored(null).width).toBe(400)
    expect(DOCK_WIDTH_PRESETS[0]).toBe(400)
  })

  it('treats an unversioned 460 or 560 px, the old defaults, as never chosen', () => {
    expect(prefsFromStored(JSON.stringify({ open: true, width: 460 }))).toEqual({ open: true, width: 400 })
    expect(prefsFromStored(JSON.stringify({ open: true, width: 560 }))).toEqual({ open: true, width: 400 })
    expect(prefsFromStored(JSON.stringify({ open: true, width: 560, v: 2 }))).toEqual({ open: true, width: 560 })
  })

  it('keeps any other saved width, whatever the window size', () => {
    expect(prefsFromStored(JSON.stringify({ open: false, width: 500 })).width).toBe(500)
    expect(prefsFromStored(JSON.stringify({ open: false, width: 900 })).width).toBe(760)
  })

  it('caps the docked width at 35 % of the window, and the floating panel at 70 %', () => {
    expect(maxDockWidth(1440)).toBe(504)
    expect(maxDockWidth(1920)).toBe(672)
    expect(maxDockWidth(1024)).toBe(358)
    expect(maxDockWidth(940)).toBe(658)
    expect(clampDockWidth(720, 1440)).toBe(504)
  })

  it('steps through the presets that fit, then the cap, then back to 400', () => {
    expect([nextPreset(400), nextPreset(560), nextPreset(720)]).toEqual([560, 720, 400])
    expect([nextPreset(400, 504), nextPreset(504, 504)]).toEqual([504, 400])
  })
})
