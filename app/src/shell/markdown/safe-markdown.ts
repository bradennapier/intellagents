import { createElement, type ComponentProps } from 'react'
import { harden } from 'rehype-harden'
import { defaultRehypePlugins, defaultRemarkPlugins, type StreamdownProps } from 'streamdown'
import { linearTicketId, linearTicketReferenceId, linearTicketReferences } from '../../data/linear'
import { LinearTicketLink, LinearTicketReference } from '../linear/LinearTicket'

type RehypePlugin = NonNullable<StreamdownProps['rehypePlugins']>[number]
interface SanitizeSchema {
  protocols?: Record<string, readonly string[] | null | undefined>
}

/** The only `href` protocols that survive `sanitize`. A link with no protocol (`/session/…`, `#part`) is relative and always stays. */
export const LINK_PROTOCOLS = ['http', 'https', 'mailto'] as const

/** The prefix that footnote ids and links already carry from the Markdown step (`mdast-util-to-hast`). */
export const SAFE_ID_PREFIX = 'user-content-'

interface HastNode {
  type: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** `footnote-label` is the GFM footnotes heading id, which the footnote references point at for their accessible label. */
const SAFE_IDS: ReadonlySet<string> = new Set(['footnote-label'])

/** Removes every `id` and `name` that does not start with {@link SAFE_ID_PREFIX} and is not in {@link SAFE_IDS}, in place. */
export function dropUnsafeIds(node: HastNode): void {
  const properties = node.properties
  if (properties) {
    for (const key of ['id', 'name']) {
      const value = properties[key]
      if (
        value !== undefined &&
        !(typeof value === 'string' && (value.startsWith(SAFE_ID_PREFIX) || SAFE_IDS.has(value)))
      )
        delete properties[key]
    }
  }
  for (const child of node.children ?? []) dropUnsafeIds(child)
}

/**
 * Streamdown's `sanitize` step and schema, with `href` limited to {@link LINK_PROTOCOLS}, then {@link dropUnsafeIds}.
 * - Streamdown's schema also allows `irc`, `ircs`, `xmpp`, `tel` and `streamdown` hrefs. The `harden` step's `allowedProtocols` adds to that list and cannot remove from it.
 * - The schema sets `clobberPrefix: ''`, so an `id` or `name` from raw HTML keeps its value, and {@link dropUnsafeIds} then removes it. That stops DOM clobbering (an id that shadows a browser global). A non-empty prefix is no fix: `hast-util-sanitize` adds it to every id, also to footnote ids that already have it, which breaks footnote links.
 * - Streamdown 2.7 set `clobberPrefix: ''` in its own schema. Streamdown 2.8 leaves it out, so the `hast-util-sanitize` default `user-content-` applies unless this schema sets it.
 * <agent>The reader (`views/session/reader/widgets.tsx`) and the Ask chat (`ask/components/MarkdownText.tsx`) both use this in place of `defaultRehypePlugins.sanitize`.</agent>
 */
export const SANITIZE_PLUGIN: RehypePlugin = (() => {
  const [sanitize, schema] = defaultRehypePlugins.sanitize as unknown as readonly [
    (this: unknown, options: unknown) => (tree: HastNode) => HastNode | undefined,
    SanitizeSchema,
  ]
  const restricted = { ...schema, clobberPrefix: '', protocols: { ...schema.protocols, href: [...LINK_PROTOCOLS] } }
  function sanitizeAndDropIds(this: unknown) {
    const transform = sanitize.call(this, restricted)
    return (tree: HastNode) => {
      const result = transform(tree) ?? tree
      dropUnsafeIds(result)
      return result
    }
  }
  return [sanitizeAndDropIds] as unknown as RehypePlugin
})()

interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
}

/** An `html` node that holds only HTML comments, such as `<!-- routing-table -->`. */
const HTML_COMMENT = /^\s*(?:<!--[\s\S]*?-->\s*)+$/

/**
 * A remark step that turns `html` nodes into `text`: tags in a prompt or reply, such as `<system-reminder>`, show as text.
 * - It removes nodes that hold only HTML comments: a browser never shows them, so the reader does not either (reader audit R9).
 */
function htmlAsText() {
  const walk = (node: MdNode) => {
    if (node.children)
      node.children = node.children.filter((child) => !(child.type === 'html' && HTML_COMMENT.test(child.value ?? '')))
    if (node.type === 'html') node.type = 'text'
    node.children?.forEach(walk)
  }
  return (tree: MdNode) => walk(tree)
}

/** The remark list for text of transcripts: Streamdown's defaults, then {@link htmlAsText}. The reader and the Sessions description use it. */
export const READER_REMARK_PLUGINS: NonNullable<StreamdownProps['remarkPlugins']> = [
  ...Object.values(defaultRemarkPlugins),
  htmlAsText,
  linearTicketReferences,
]

/**
 * Streamdown's rehype list without `raw`, with {@link SANITIZE_PLUGIN} and the Ask page's stricter `harden`: only `http`, `https` and `mailto` links, no remote image, no data image.
 * <agent>Passing `rehypePlugins` replaces Streamdown's whole default list. Keep `sanitize`. `raw` stays out: with {@link htmlAsText} no `html` node is left for it.</agent>
 */
export const READER_REHYPE_PLUGINS: NonNullable<StreamdownProps['rehypePlugins']> = [
  SANITIZE_PLUGIN,
  [
    harden,
    {
      allowedImagePrefixes: ['/'],
      allowedLinkPrefixes: ['*'],
      allowedProtocols: ['https', 'http', 'mailto'],
      allowDataImages: false,
      defaultOrigin: typeof window === 'undefined' ? '' : window.location.origin,
    },
  ],
]

/** A Markdown link: always a new tab, with no referrer and no opener. */
export function MarkdownLink({ node: _node, ...props }: ComponentProps<'a'> & { node?: unknown }) {
  const reference = linearTicketReferenceId(props.href)
  if (reference) return createElement(LinearTicketReference, { identifier: reference }, props.children)
  const identifier = linearTicketId(props.href)
  if (identifier)
    return createElement(LinearTicketLink, { ...props, identifier, target: '_blank', rel: 'noreferrer noopener' })
  return createElement('a', { ...props, target: '_blank', rel: 'noreferrer noopener' })
}

/** The components of {@link READER_REMARK_PLUGINS} text: links through {@link MarkdownLink}. */
export const READER_COMPONENTS: NonNullable<StreamdownProps['components']> = { a: MarkdownLink }
