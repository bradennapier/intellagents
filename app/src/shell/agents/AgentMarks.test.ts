import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Harness } from '../../gallery/format'
import { AntigravityMark, HarnessMark, ModelMark } from './AgentMarks'

const ids = (markup: string, name: string): string[] =>
  [...markup.matchAll(new RegExp(`<${name} [^>]*id="([^"]+)"`, 'g'))].map((m) => m[1] ?? '')

describe('AntigravityMark', () => {
  it('gives each instance its own mask and filter ids', () => {
    const markup = renderToStaticMarkup(
      createElement(Fragment, null, createElement(AntigravityMark), createElement(AntigravityMark)),
    )
    const masks = ids(markup, 'mask')
    const filters = ids(markup, 'filter')
    expect(masks).toHaveLength(2)
    expect(new Set(masks).size).toBe(2)
    expect(filters).toHaveLength(22)
    expect(new Set(filters).size).toBe(22)
    for (const mask of masks) expect(markup).toContain(`mask="url(#${mask})"`)
  })

  it('has no title element', () => {
    expect(renderToStaticMarkup(createElement(AntigravityMark, { title: 'Antigravity' }))).not.toContain('<title')
  })
})

describe('HarnessMark', () => {
  it('shows the Antigravity mark with its accessible name', () => {
    const markup = renderToStaticMarkup(createElement(HarnessMark, { harness: Harness.antigravity, title: true }))
    expect(markup).toContain('agent-mark-antigravity-color')
    expect(markup).toContain('aria-label="Antigravity"')
  })

  it('shows the vendor of the model of a Pi session, and names Pi and the model', () => {
    const markup = renderToStaticMarkup(
      createElement(HarnessMark, { harness: Harness.pi, model: '~x-ai/grok-latest', title: true }),
    )
    expect(markup).toContain('agent-mark-vendor')
    expect(markup).toContain('aria-label="Pi, Grok Latest"')
  })

  it('shows the Claude mark for a Pi session on a Claude model', () => {
    const markup = renderToStaticMarkup(createElement(HarnessMark, { harness: Harness.pi, model: 'claude-sonnet-5-5' }))
    expect(markup).toContain('agent-mark-claude')
    expect(markup).toContain('aria-hidden="true"')
  })

  it('shows the Pi mark when the model has no known vendor', () => {
    for (const props of [{ model: 'stealth/tinsel-alpha' }, {}]) {
      const markup = renderToStaticMarkup(createElement(HarnessMark, { harness: Harness.pi, title: true, ...props }))
      expect(markup).toContain('agent-mark-pi')
      expect(markup).toContain('aria-label="Pi"')
    }
  })

  it.each([
    [Harness.claude_code, 'x-ai/grok-4', 'agent-mark-vendor', 'Claude Code, Grok 4'],
    [Harness.claude_code, 'claude-sonnet-5-5', 'agent-mark-claude', 'Claude Code'],
    [Harness.codex, 'qwen/qwen3-coder', 'agent-mark-vendor', 'Codex, Qwen3 Coder'],
    [Harness.codex, 'gpt-6.1-sol', 'agent-mark-openai', 'Codex'],
    [Harness.antigravity, 'claude-sonnet-5-5', 'agent-mark-claude', 'Antigravity, Sonnet 5.5'],
    [Harness.antigravity, 'gemini-4-neon', 'agent-mark-antigravity-color', 'Antigravity'],
  ])('gives a %s session on %s the %s mark, named "%s"', (harness, model, mark, name) => {
    const markup = renderToStaticMarkup(createElement(HarnessMark, { harness, model, title: true }))
    expect(markup).toContain(mark)
    expect(markup).toContain(`aria-label="${name}"`)
    expect(markup).toContain(`title="${name}"`)
  })

  it('hides a vendor mark with no name from assistive technology', () => {
    const markup = renderToStaticMarkup(
      createElement(HarnessMark, { harness: Harness.claude_code, model: 'x-ai/grok-4' }),
    )
    expect(markup).toContain('agent-mark-vendor')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).not.toContain('aria-label')
  })
})

describe('ModelMark', () => {
  it.each([
    [Harness.antigravity, 'gemini-4-neon', 'agent-mark-vendor'],
    [Harness.claude_code, 'claude-opus-5-5', 'agent-mark-claude'],
    [Harness.claude_code, '<synthetic>', 'agent-mark-claude'],
    [Harness.pi, 'stealth/tinsel-alpha', 'agent-mark-pi'],
  ])('gives a %s row on %s the %s mark', (harness, model, mark) => {
    const markup = renderToStaticMarkup(createElement(ModelMark, { harness, model }))
    expect(markup).toContain(mark)
    expect(markup).toContain('aria-hidden="true"')
  })
})
