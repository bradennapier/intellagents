import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Streamdown } from 'streamdown'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { projectKeys } from '../../../data/project-links'
import {
  READER_COMPONENTS,
  READER_REHYPE_PLUGINS,
  READER_REMARK_PLUGINS,
  STREAMDOWN_PLUGINS,
} from '../../../shell/markdown/streamdown-setup'
import { Markdown } from './widgets'

// Node has no window.location, which supplies the origin in the browser.
const hardenOptions = (READER_REHYPE_PLUGINS[1] as [unknown, { defaultOrigin: string }])[1]
const originalOrigin = hardenOptions.defaultOrigin
beforeAll(() => {
  hardenOptions.defaultOrigin = 'https://example.test'
})
afterAll(() => {
  hardenOptions.defaultOrigin = originalOrigin
})

const render = (text: string, breaks = false) => renderToStaticMarkup(createElement(Markdown, { text, breaks }))

function streamdownBody(text: string): string {
  const html = renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode: 'static',
        plugins: STREAMDOWN_PLUGINS,
        remarkPlugins: READER_REMARK_PLUGINS,
        rehypePlugins: READER_REHYPE_PLUGINS,
        components: READER_COMPONENTS,
      },
      text,
    ),
  )
  return html.slice(html.indexOf('>') + 1, -6)
}

it('gives plain lines the same paragraphs as Streamdown', () => {
  const text = '\nFirst line.\nSecond line.\n\n\nA paragraph after a gap.\n'
  expect(render(text)).toBe(`<div class="t-markdown">${streamdownBody(text)}</div>`)
  expect(render(text, true)).toBe(
    '<div class="t-markdown"><p>First line.<br/>\nSecond line.</p>\n<p>A paragraph after a gap.</p></div>',
  )
})

it.each([
  'Read www.example.test or email help@example.test.',
  'Read [the guide](https://example.test) and `some code`.',
  'Heading underline\n---',
  'A line with an intentional break.  \nThe next line.',
  'A paragraph.\r\n\r\nA second paragraph.',
  '日本語とEnglish を一緒に記録する。',
  'مرحبا بالعالم، هذه فقرة باللغة العربية.',
])('keeps Streamdown markup when the text contains syntax or ambiguous line breaks (%j)', (text) => {
  const html = render(text)
  expect(html.slice(html.indexOf('>') + 1, -6)).toBe(streamdownBody(text))
})

it('keeps copy controls on an indented code block', () => {
  const html = render('A paragraph.\n\n    An indented block.')
  expect(html).toContain('data-streamdown="code-block"')
  expect(html).toContain('aria-label="Copy Code"')
  expect(html).toContain('An indented block.')
})

it('keeps the link for a configured ticket mentioned in prose', () => {
  const client = new QueryClient()
  client.setQueryData(projectKeys.all, {
    defaults: { ticket_prefixes: ['SHOP'], ticket_url: 'https://linear.app/acme/issue/{id}' },
    projects: [],
  })
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(Markdown, { text: 'Check SHOP-123 for the original report.' }),
    ),
  )
  expect(html).toContain('href="https://linear.app/acme/issue/SHOP-123"')
})
