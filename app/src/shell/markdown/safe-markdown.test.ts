import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Streamdown } from 'streamdown'
import { beforeAll, describe, expect, it } from 'vitest'
import type { MarkdownHtml } from './safe-markdown'

/** `harden` needs an origin, which `safe-markdown.ts` reads from `window` when the module loads. */
let render: (text: string, html: MarkdownHtml) => string
let Html: typeof MarkdownHtml
beforeAll(async () => {
  ;(globalThis as { window?: unknown }).window ??= { location: { origin: 'http://localhost' } }
  const markdown = await import('./safe-markdown')
  Html = markdown.MarkdownHtml
  const lists = {
    [Html.Text]: [markdown.READER_REMARK_PLUGINS, markdown.READER_REHYPE_PLUGINS],
    [Html.Disclosure]: [markdown.SUMMARY_REMARK_PLUGINS, markdown.SUMMARY_REHYPE_PLUGINS],
  } as const
  render = (text, html) => {
    const [remarkPlugins, rehypePlugins] = lists[html]
    return renderToStaticMarkup(
      createElement(Streamdown, { mode: 'static', remarkPlugins, rehypePlugins, controls: false }, text),
    )
  }
})

const SUMMARY =
  'The agent fixed the form.\n\n- The tests pass.\n\n<details>\n<summary>🔍 More detail</summary>\n\n- A **detail**.\n\n</details>'

describe('the HTML of an AI summary', () => {
  it('summary keeps details, transcript does not', () => {
    const summary = render(SUMMARY, Html.Disclosure)
    expect(summary).toMatch(/<details[^>]*>\s*<summary[^>]*>🔍 More detail<\/summary>/)
    expect(summary).toMatch(/<\/details>/)
    expect(summary).toContain('data-streamdown="strong">detail<')
    const transcript = render(SUMMARY, Html.Text)
    expect(transcript).not.toContain('<details')
    expect(transcript).toContain('&lt;details&gt;')
  })

  it('keeps the open attribute, and shows each other tag or attribute as text', () => {
    expect(render('<details open>\n<summary>Tests</summary>\n\n- One.\n\n</details>', Html.Disclosure)).toMatch(
      /<details open/,
    )
    const other = render(
      '<details onclick="alert(1)"><summary>x</summary></details>\n\n<script>alert(1)</script>\n\nSome <b>bold</b> <!-- a note -->',
      Html.Disclosure,
    )
    expect(other).not.toContain('onclick="')
    expect(other).not.toContain('<script')
    expect(other).not.toContain('<b>')
    expect(other).toContain('&lt;script&gt;')
    expect(other).not.toContain('a note')
  })
})
