import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'

/** `harden` needs an origin, which `safe-markdown.ts` reads from `window` when the module loads. */
let render: (text: string) => string
beforeAll(async () => {
  ;(globalThis as { window?: unknown }).window ??= { location: { origin: 'http://localhost' } }
  const { MarkdownSnippet } = await import('./MarkdownSnippet')
  render = (text) => renderToStaticMarkup(createElement(MarkdownSnippet, { text }))
})

describe('MarkdownSnippet', () => {
  it('shows raw HTML as text and keeps links in a new tab', () => {
    const html = render('Some <b>raw</b> and [a link](https://example.com)')
    expect(html).toContain('&lt;b&gt;raw&lt;/b&gt;')
    expect(html).toContain('target="_blank" rel="noreferrer noopener"')
  })

  it('blocks a javascript: link and a remote image', () => {
    const html = render('[bad](javascript:alert(1)) ![alt text](https://x.example/i.png)')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<img')
  })

  it('repairs a bold mark and a code fence that a cut left open', () => {
    expect(render('Some **bold text cut')).not.toContain('**')
    const code = render('Text\n\n```ts\nconst a = 1\nconst b')
    expect(code).toContain('<pre class="md-snippet-pre"><code>const a = 1')
    expect(code).not.toContain('```')
  })

  it('shows no table', () => {
    expect(render('| a | b |\n|---|---|\n| 1 | 2 |')).not.toContain('<table')
  })
})
