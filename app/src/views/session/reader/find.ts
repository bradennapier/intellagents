/** Names in `CSS.highlights`. `session.css` styles them with `::highlight()`. */
export const FindHighlight = {
  All: 'reader-find',
  Current: 'reader-find-current',
} as const
type FindHighlight = (typeof FindHighlight)[keyof typeof FindHighlight]

/** True where the CSS Custom Highlight API exists (modern-web-guidance "highlight-text-ranges"). */
export const nativeHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'

/**
 * Text under these elements is not searched: hint popovers, buttons, copy bubbles, hidden labels and the preview line of injected text.
 * - The subagent index points to other transcripts.
 * - `.injected-preview` repeats the start of the body, and it is hidden while the body is open. The body always holds the text, so no match is lost (review M3).
 * - `.agent-reply` is the clipped reply excerpt of a subagent card; the subagent's transcript holds the full reply.
 * - `.trace-axis` is the time scale of a workflow run card. Its name and middle ticks hide in a narrow card.
 * - `.nested[hidden]` is a closed inline subagent panel: hidden text that no fold can open.
 */
const SKIP =
  '[popover], button, .visually-hidden, .copy-tip, .turn-head, .turn-agents, .injected-preview, .agent-reply, .trace-axis, .nested[hidden]'

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Every case-insensitive match of `needle` in the text nodes under `root`, as ranges on text nodes (a TreeWalker, never `innerHTML`).
 * A match must sit inside one text node.
 */
export function findRanges(root: Element, needle: string): Range[] {
  if (!needle) return []
  const pattern = new RegExp(escapeRegExp(needle), 'giu')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const ranges: Range[] = []
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(node.data); match; match = pattern.exec(node.data)) {
      if (!match[0].length) {
        pattern.lastIndex += 1
        continue
      }
      const range = new Range()
      range.setStart(node, match.index)
      range.setEnd(node, match.index + match[0].length)
      ranges.push(range)
    }
  }
  return ranges
}

/** Paint order of the find highlights. Code colors (`code-paint.ts`) keep priority 0, so a match paints over them. */
const FIND_PRIORITY = {
  [FindHighlight.All]: 1,
  [FindHighlight.Current]: 2,
} as const

const findHighlight = (name: FindHighlight, ranges: readonly Range[]): Highlight => {
  const highlight = new Highlight(...ranges)
  highlight.priority = FIND_PRIORITY[name]
  return highlight
}

/** Paints all matches and the current one. Without the API it paints nothing; the reader marks the current part instead. */
export function paintHighlights(ranges: readonly Range[], current: Range | null): void {
  if (!nativeHighlights) return
  if (ranges.length) CSS.highlights.set(FindHighlight.All, findHighlight(FindHighlight.All, ranges))
  else CSS.highlights.delete(FindHighlight.All)
  if (current) CSS.highlights.set(FindHighlight.Current, findHighlight(FindHighlight.Current, [current]))
  else CSS.highlights.delete(FindHighlight.Current)
}

export function clearHighlights(): void {
  if (!nativeHighlights) return
  CSS.highlights.delete(FindHighlight.All)
  CSS.highlights.delete(FindHighlight.Current)
}
