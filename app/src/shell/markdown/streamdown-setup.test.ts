import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'
import katex from 'katex'
import mermaid from 'mermaid'
import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { defaultRehypePlugins, Streamdown } from 'streamdown'
import { describe, expect, it } from 'vitest'
import { KATEX_OPTIONS, MERMAID_CONFIG, MERMAID_SECURE, SANITIZE_PLUGIN, STREAMDOWN_PLUGINS } from './streamdown-setup'

/** The MathML elements of MathML Core, and `menclose` (KaTeX's `\boxed`). */
const MATHML_TAGS = [
  'math',
  'maction',
  'menclose',
  'merror',
  'mfrac',
  'mi',
  'mmultiscripts',
  'mn',
  'mo',
  'mover',
  'mpadded',
  'mphantom',
  'mprescripts',
  'mroot',
  'mrow',
  'ms',
  'mspace',
  'msqrt',
  'mstyle',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
]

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

describe('STREAMDOWN_PLUGINS.math', () => {
  /** The top-level `.katex` and `.katex-error` nodes of one Markdown text, rendered as the views render it and parsed again. */
  const formulas = (markdown: string): Element[] => {
    const html = renderToStaticMarkup(
      createElement(Streamdown, { mode: 'static', plugins: { math: STREAMDOWN_PLUGINS.math } }, markdown),
    )
    const found: Element[] = []
    const walk = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const classes = child.properties.className
        if (Array.isArray(classes) && (classes.includes('katex') || classes.includes('katex-error'))) found.push(child)
        else walk(child)
      }
    }
    walk(fromHtml(html, { fragment: true }))
    return found
  }
  const display = (tex: string) => formulas(`$$\n${tex}\n$$`)
  const elementsOf = (node: Element): Element[] =>
    node.children.flatMap((child) => (child.type === 'element' ? [child, ...elementsOf(child)] : []))
  const tagsOf = (nodes: readonly Element[]) =>
    new Set(nodes.flatMap((node) => [node, ...elementsOf(node)]).map((node) => node.tagName))

  it('renders MathML with no semantics and no TeX annotation', () => {
    const nodes = [
      ...display(String.raw`\gamma(T, RH) = \ln\left(\frac{RH}{100}\right) + \frac{b\,T}{c + T}`),
      ...display(String.raw`\sqrt{x^2 + y^2}`),
      ...display(String.raw`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`),
      ...formulas(String.raw`Formula: $$x \overset{?}{=} y$$ end.`),
    ]
    expect(nodes).toHaveLength(4)
    const tags = tagsOf(nodes)
    expect(tags).toContain('math')
    expect(tags).not.toContain('semantics')
    expect(tags).not.toContain('annotation')
    expect(toText(nodes[0]!)).not.toContain(String.raw`\ln`)
  })

  it('keeps the MathML that DOMPurify removed: children of mo, and linebreak on mspace', () => {
    const [overset] = formulas(String.raw`Formula: $$x \overset{?}{=} y$$ end.`)
    const mo = elementsOf(overset!).filter((node) => node.tagName === 'mo')
    expect(mo.some((node) => elementsOf(node).some((child) => child.tagName === 'mover'))).toBe(true)
    const [breakLine] = display(String.raw`a \\ b`)
    const spaces = elementsOf(breakLine!).filter((node) => node.tagName === 'mspace')
    expect(spaces.some((node) => node.properties.linebreak === 'newline')).toBe(true)
  })

  it('gives no link, image, id, data, class or style from the formula text', () => {
    const hostile = [
      String.raw`\href{javascript:alert(1)}{x}`,
      String.raw`\url{javascript:alert(1)}`,
      String.raw`\includegraphics{https://example.com/a.png}`,
      String.raw`\htmlClass{evil}{x}`,
      String.raw`\htmlId{evil}{x}`,
      String.raw`\htmlStyle{position:fixed;inset:0}{x}`,
      String.raw`\htmlData{foo=bar}{x}`,
      String.raw`\text{<script>alert(1)</script>}`,
      String.raw`\color{red;background:url(https://example.com/a.png)}{x}`,
    ]
    const allowed = new Set(['span', 'svg', 'path', 'line', ...MATHML_TAGS])
    for (const tex of hostile) {
      const nodes = display(tex)
      expect(nodes, tex).toHaveLength(1)
      const all = nodes.flatMap((node) => [node, ...elementsOf(node)])
      for (const node of all) {
        expect(allowed.has(node.tagName), `${tex}: <${node.tagName}>`).toBe(true)
        for (const key of Object.keys(node.properties))
          expect(/^on|^href$|^src$|^id$|^data[A-Z]/.test(key), `${tex}: ${key}`).toBe(false)
        const classes = node.properties.className
        expect(Array.isArray(classes) ? classes : [], tex).not.toEqual(expect.arrayContaining(['enclosing']))
        expect(Array.isArray(classes) ? classes : [], tex).not.toEqual(expect.arrayContaining(['evil']))
        expect(String(node.properties.style ?? ''), tex).not.toMatch(/position|url\(/)
      }
      const command = /^\\[a-zA-Z]+/.exec(tex)?.[0]
      if (command && command !== String.raw`\text` && command !== String.raw`\color`)
        expect(toText(nodes[0]!), tex).toContain(command)
    }
  })

  it('shows a bad formula as an error span with its message', () => {
    for (const tex of [String.raw`\frac{1}{`, String.raw`x ]> \frac{`]) {
      const [node] = display(tex)
      expect(node?.properties.className, tex).toEqual(['katex-error'])
      expect(String(node?.properties.title), tex).toMatch(/^ParseError: /)
    }
  })
})
