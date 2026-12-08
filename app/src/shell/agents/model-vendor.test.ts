import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Harness } from '../../gallery/format'
import { BrandVendor, markVendor, modelVendor, vendorLabel } from './model-vendor'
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
  it('gives each vendor a one-color brand component that draws one svg', () => {
    for (const { Icon } of Object.values(VENDOR_ICONS)) {
      const markup = renderToStaticMarkup(createElement(Icon))
      expect(markup).toMatch(/^<svg [^>]*viewBox="0 0 24 24"/)
      expect(markup).toContain('fill="currentColor"')
      expect(markup).not.toMatch(/(fill|stop-color)="#/)
    }
  })

  it('gives each vendor a different brand component', () => {
    const icons = Object.values(VENDOR_ICONS).map(({ Icon }) => Icon)
    expect(new Set(icons).size).toBe(icons.length)
  })
})

describe(markVendor.name, () => {
  it.each([
    [Harness.claude_code, 'x-ai/grok-4', VendorIconKey.grok],
    [Harness.claude_code, 'z-ai/glm-5.4', VendorIconKey.zai],
    [Harness.codex, 'qwen/qwen3-coder', VendorIconKey.qwen],
    [Harness.antigravity, 'claude-sonnet-5-5', BrandVendor.claude],
    [Harness.pi, 'x-ai/grok-4', VendorIconKey.grok],
    [Harness.pi, 'claude-sonnet-5-5', BrandVendor.claude],
    [Harness.pi, 'gemini-4-neon', VendorIconKey.gemini],
    ['other-agent', 'gpt-5.4-mini', BrandVendor.openai],
  ])('gives a %s session on %s the %s mark', (harness, model, vendor) => {
    expect(markVendor(harness, model)).toBe(vendor)
  })

  it.each([
    [Harness.claude_code, 'claude-sonnet-5-5'],
    [Harness.claude_code, 'anthropic/claude-sonnet-5.5'],
    [Harness.claude_code, '<synthetic>'],
    [Harness.codex, 'gpt-6.1-sol'],
    [Harness.antigravity, 'gemini-4-neon'],
    [Harness.pi, 'stealth/tinsel-alpha'],
    [Harness.pi, ''],
  ])('keeps the program mark of a %s session on %s', (harness, model) => {
    expect(markVendor(harness, model)).toBeUndefined()
  })
})
