import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Harness } from '../../gallery/format'
import { AntigravityMark, HarnessMark } from './AgentMarks'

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
})
