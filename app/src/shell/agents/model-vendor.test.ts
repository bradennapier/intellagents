import { describe, expect, it } from 'vitest'
import { BrandVendor, modelVendor, vendorLabel } from './model-vendor'
import { VENDOR_ICONS, VendorIconKey } from './vendor-icons'

describe('modelVendor', () => {
  it.each([
    ['x-ai/grok-4.7', VendorIconKey.grok],
    ['~x-ai/grok-latest', VendorIconKey.grok],
    ['z-ai/glm-5.4', VendorIconKey.zai],
    ['deepseek/deepseek-v4.1-flash-1017', VendorIconKey.deepseek],
    ['moonshotai/kimi-k2.7-code', VendorIconKey.kimi],
    ['meta-llama/llama-5-70b', VendorIconKey.meta],
    ['anthropic/claude-sonnet-5.5', BrandVendor.claude],
    ['openai/gpt-6.2', BrandVendor.openai],
    ['claude-sonnet-5-5', BrandVendor.claude],
    ['gpt-5.4-mini', BrandVendor.openai],
    ['gemini-4-neon', VendorIconKey.gemini],
  ])('gives %s the %s mark', (model, vendor) => {
    expect(modelVendor(model)).toBe(vendor)
  })

  it.each(['stealth/tinsel-alpha', 'recursive/flint-v1.1', 'constructor/x', 'mystery-model', ''])(
    'gives %s no mark',
    (model) => {
      expect(modelVendor(model)).toBeUndefined()
    },
  )

  it('names each vendor', () => {
    expect(vendorLabel(VendorIconKey.grok)).toBe('Grok')
    expect(vendorLabel(BrandVendor.claude)).toBe('Claude')
  })
})

describe('VENDOR_ICONS', () => {
  it('has paths with distinct values, which VendorMark uses as React keys', () => {
    for (const icon of Object.values(VENDOR_ICONS)) {
      expect(icon.paths.length).toBeGreaterThan(0)
      expect(new Set(icon.paths).size).toBe(icon.paths.length)
    }
  })
})
