import katex from 'katex'
import mermaid from 'mermaid'
import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { defaultRehypePlugins, Streamdown } from 'streamdown'
import { describe, expect, it } from 'vitest'
import { KATEX_OPTIONS, MERMAID_CONFIG, MERMAID_SECURE, SANITIZE_PLUGIN } from './streamdown-setup'

/**
 * The KaTeX markup without its `<annotation>`.
 * - The annotation keeps the TeX source as text (`\rule{500em}{500em}`), so it holds the input sizes and URLs even when KaTeX draws nothing from them.
 */
const drawn = (tex: string): string =>
  katex.renderToString(tex, KATEX_OPTIONS).replace(/<annotation\b[^>]*>[^<]*<\/annotation>/g, '')

describe('KATEX_OPTIONS', () => {
  it('caps a size from the text at maxSize', () => {
    const html = drawn('\\rule{500em}{500em}')
    expect(html).not.toContain('500em')
    expect(html).toContain(`border-top-width:${KATEX_OPTIONS.maxSize}em`)
  })

  it('renders no link for \\href', () => {
    const html = katex.renderToString('\\href{javascript:alert(1)}{x}', KATEX_OPTIONS)
    expect(html).not.toMatch(/\shref=/)
    expect(drawn('\\href{javascript:alert(1)}{x}')).not.toContain('javascript:')
  })
})

describe('MERMAID_SECURE', () => {
  it('keeps every key of the Mermaid default list', () => {
    expect(MERMAID_SECURE).toEqual(expect.arrayContaining(mermaid.mermaidAPI.defaultConfig.secure ?? []))
  })

  it('stops a diagram directive from changing htmlLabels, themeCSS or flowchart', async () => {
    mermaid.initialize({ ...MERMAID_CONFIG, startOnLoad: false })
    const init = {
      htmlLabels: true,
      themeCSS: '.node { position: fixed }',
      flowchart: { htmlLabels: true, padding: 400 },
    }
    await mermaid.parse(`%%{init: ${JSON.stringify(init)}}%%\nflowchart LR\nA-->B\n`)
    const config = mermaid.mermaidAPI.getConfig()
    expect(config.htmlLabels).toBe(false)
    expect(config.themeCSS).toBeUndefined()
    expect(config.flowchart?.htmlLabels).toBe(false)
    expect(config.flowchart?.padding).toBe(MERMAID_CONFIG.flowchart.padding)
  })
})

describe('SANITIZE_PLUGIN', () => {
  /** The `href` of each link, with a plain `<a>` in place of Streamdown's link component, as both renderers do. */
  const links = (markdown: string): string[] => {
    const a = ({ node: _node, ...props }: ComponentProps<'a'> & { node?: unknown }) => createElement('a', props)
    const html = renderToStaticMarkup(
      createElement(Streamdown, { mode: 'static', rehypePlugins: [SANITIZE_PLUGIN], components: { a } }, markdown),
    )
    return [...html.matchAll(/<a\b[^>]*>/g)].map((match) => /\shref="([^"]*)"/.exec(match[0])?.[1] ?? '(no href)')
  }

  it('drops xmpp, irc, ircs and tel hrefs', () => {
    expect(links('[a](xmpp:me@example.com) [b](irc:example.com) [c](ircs:example.com) [d](tel:123)')).toEqual([
      '(no href)',
      '(no href)',
      '(no href)',
      '(no href)',
    ])
  })

  it('keeps http, https, mailto and relative hrefs', () => {
    expect(
      links(
        '[a](https://example.com/x) [b](http://example.com) [c](mailto:me@example.com) [d](/session/abc?part=1) [e](#top)',
      ),
    ).toEqual(['https://example.com/x', 'http://example.com', 'mailto:me@example.com', '/session/abc?part=1', '#top'])
  })

  it('keeps the footnote ids, and drops an id or name from raw HTML', () => {
    const markdown = 'Text with a note[^1].\n\n<a id="location" name="cookie">raw</a>\n\n[^1]: The note.'
    const plugins = [defaultRehypePlugins.raw, SANITIZE_PLUGIN] as NonNullable<
      Parameters<typeof Streamdown>[0]['rehypePlugins']
    >
    const html = renderToStaticMarkup(createElement(Streamdown, { mode: 'static', rehypePlugins: plugins }, markdown))
    expect(html).not.toMatch(/id="location"|name="cookie"/)
    expect(html).toContain('id="user-content-fn-1"')
    expect(html).toContain('id="footnote-label"')
  })
})
