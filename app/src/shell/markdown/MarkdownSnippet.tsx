import './markdown-snippet.css'
import { type ComponentProps, memo } from 'react'
import { Streamdown, type StreamdownProps } from 'streamdown'
import { MarkdownLink, READER_REHYPE_PLUGINS, READER_REMARK_PLUGINS } from './safe-markdown'

type Props<Tag extends keyof React.JSX.IntrinsicElements> = ComponentProps<Tag> & { node?: unknown }

/**
 * The compact components: no code highlighting, no image, no table.
 * - A code block is plain mono text in one box, with no header bar and no controls.
 * - An image shows its alt text, never the image.
 * - A table does not show: its cells joined as text read as noise in 3 lines.
 */
const SNIPPET_COMPONENTS: NonNullable<StreamdownProps['components']> = {
  a: MarkdownLink,
  pre: ({ node: _node, children }: Props<'pre'>) => <pre className="md-snippet-pre">{children}</pre>,
  code: ({ node: _node, className: _className, children }: Props<'code'>) => <code>{children}</code>,
  img: ({ alt }: Props<'img'>) => (alt ? <span className="md-snippet-alt">{alt}</span> : null),
  table: () => null,
}

/**
 * A compact Markdown text from a transcript, for a few lines in a list (the Sessions description).
 * - The same safe settings as the reader (`shell/markdown/safe-markdown.ts`): raw HTML shows as text, `sanitize`, `harden` with only `http`, `https` and `mailto` links and no remote image, links in a new tab.
 * - No plugin (no highlighting, Mermaid or math) and no controls, so it costs little for 100 rows.
 * - Streaming mode with no animation, because only that mode repairs Markdown that a cut broke (an open code fence or bold mark).
 * <agent>The look (one text size, no block spacing, 3 lines) is in `markdown-snippet.css`; the clamp is the caller's (`.sr-desc` in `views/sessions/session-result.css`).</agent>
 */
export const MarkdownSnippet = memo(function MarkdownSnippet({
  text,
  className,
}: {
  text: string
  className?: string
}) {
  return (
    <Streamdown
      mode="streaming"
      isAnimating={false}
      parseIncompleteMarkdown
      className={className ? `md-snippet ${className}` : 'md-snippet'}
      remarkPlugins={READER_REMARK_PLUGINS}
      rehypePlugins={READER_REHYPE_PLUGINS}
      components={SNIPPET_COMPONENTS}
      controls={false}
      lineNumbers={false}
      codeBlockMaxHeight="none"
      tableMaxHeight="none"
    >
      {text}
    </Streamdown>
  )
})
