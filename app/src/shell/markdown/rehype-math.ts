import type { Element, ElementContent, Root, RootContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'
import katex, { type KatexOptions } from 'katex'

/**
 * The classes that mark math in hast.
 */
const MathClass = {
  /** `remark-math` output and a ```` ```math ```` block: on a `code`, in a `pre` for a block. */
  Language: 'language-math',
  /** `remark-math` block math (`$$` lines). */
  Display: 'math-display',
  /** `remark-math` inline math (`$$…$$` in a paragraph). */
  Inline: 'math-inline',
} as const

const MATH_CLASSES: ReadonlySet<unknown> = new Set(Object.values(MathClass))

const classesOf = (node: Element): readonly unknown[] =>
  Array.isArray(node.properties.className) ? node.properties.className : []

/**
 * KaTeX's hast without the TeX source.
 * - `annotation` holds the TeX source: it goes with its text, so a screen reader cannot read the raw TeX after the formula.
 * - `semantics` gives way to its other children, as the Trusted Types policy left it when it parsed this markup.
 * - `position` goes: it points into the KaTeX string, not into the Markdown.
 * - Everything else stays as KaTeX writes it, also the parts that DOMPurify removed before: `linebreak` on `mspace`, MathML children of `mi` and `mo` (`\overset`, `\bmod`), and an error `title` that quotes `]>`.
 */
function withoutTex(nodes: readonly RootContent[]): ElementContent[] {
  return nodes.flatMap((node): ElementContent[] => {
    if (node.type === 'doctype') return []
    if (node.type !== 'element') {
      const { position: _position, ...rest } = node
      return [rest]
    }
    if (node.tagName === 'annotation') return []
    const children = withoutTex(node.children)
    if (node.tagName === 'semantics') return children
    const { position: _position, ...rest } = node
    return [{ ...rest, children }]
  })
}

/**
 * The hast of one formula.
 * - A parse error gives KaTeX's own error span (`throwOnError: false`).
 * - Another error that KaTeX throws gives the span of `rehype-katex` 7.0.1: the formula text in the error color, with the error as its `title`.
 */
function render(tex: string, displayMode: boolean, options: KatexOptions): ElementContent[] {
  try {
    const html = katex.renderToString(tex, { ...options, displayMode, throwOnError: false })
    return withoutTex(fromHtml(html, { fragment: true }).children)
  } catch (error) {
    return [
      {
        type: 'element',
        tagName: 'span',
        properties: {
          className: ['katex-error'],
          style: `color:${options.errorColor ?? '#cc0000'}`,
          title: String(error),
        },
        children: [{ type: 'text', value: tex }],
      },
    ]
  }
}

/** Replaces each math element under `parent` with its formula. It does not walk into the nodes that it inserts. */
function renderIn(parent: Root | Element, options: KatexOptions): void {
  const children = parent.children
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (child?.type !== 'element') continue
    const code =
      child.tagName === 'pre'
        ? child.children.find(
            (node): node is Element =>
              node.type === 'element' && node.tagName === 'code' && classesOf(node).includes(MathClass.Language),
          )
        : undefined
    if (code || classesOf(child).some((name) => MATH_CLASSES.has(name))) {
      const display = code !== undefined || classesOf(child).includes(MathClass.Display)
      const nodes = render(toText(child, { whitespace: 'pre' }), display, options)
      children.splice(index, 1, ...nodes)
      index += nodes.length - 1
    } else {
      renderIn(child, options)
    }
  }
}

/**
 * Renders math with KaTeX: the element rules of `rehype-katex` 7.0.1, with parse5 in place of its DOM parse.
 * - `rehype-katex` parses KaTeX's string with `template.innerHTML`. Under the production CSP that string goes through the Trusted Types `default` policy (`src/trusted-types.ts`), which removed `semantics` and `annotation` and logged a warning for each formula.
 * - Here no string reaches a DOM sink: Streamdown turns this hast into React elements.
 * - `KATEX_OPTIONS` (`streamdown-setup.ts`) sets `trust: false`, so a formula can add no link, image, class, id or style of its own.
 *
 * <agent>Keep this step free of a DOM sink. Parsing with `innerHTML` or `DOMParser` sends each formula through the default policy again. Tests: `streamdown-setup.test.ts`.</agent>
 */
export function rehypeMath(options: KatexOptions) {
  return (tree: Root): undefined => {
    renderIn(tree, options)
  }
}
