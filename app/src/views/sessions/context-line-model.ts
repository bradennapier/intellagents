/** The layout of one list value (or a line of items), in CSS pixels, for {@link fitCount}. */
export interface LineBox {
  /** The inner width of the line. */
  width: number
  /** The width that the start of line 1 already takes. 0 for a list value of the properties list. */
  used: number
  /** The column gap between two items. */
  gap: number
  /** The most lines. A list value of the properties list has 1. */
  lines: number
  /** The width of the "+N" control. */
  more: number
  /** True when "+N" shows even if every item fits (pull requests beyond the 3 chips). */
  moreAlways: boolean
}

/**
 * How many items of a context line show, in order, so that the items and the "+N" control fit in `box.lines` lines.
 * - The items wrap as flex items do: an item that does not fit at the end of a line starts the next line.
 * - When an item stays hidden (or `moreAlways`), "+N" must fit after the last shown item, so items drop from the end until it does.
 */
export function fitCount(widths: readonly number[], box: LineBox): number {
  /** The end x of each placed item, and the line it is on (0-based). */
  const ends: { line: number; end: number }[] = []
  let line = 0
  let x = Math.min(box.used, box.width)
  for (const width of widths) {
    const start = x > 0 ? x + box.gap : 0
    if (start + width <= box.width) {
      x = start + width
    } else if (line + 1 < box.lines && width <= box.width) {
      line += 1
      x = width
    } else break
    ends.push({ line, end: x })
  }
  if (ends.length === widths.length && !box.moreAlways) return ends.length
  const moreFits = (count: number): boolean => {
    const last = count > 0 ? ends[count - 1] : { line: 0, end: Math.min(box.used, box.width) }
    if (!last) return false
    const start = last.end > 0 ? last.end + box.gap : 0
    return start + box.more <= box.width || last.line + 1 < box.lines
  }
  let count = ends.length
  while (count > 0 && !moreFits(count)) count -= 1
  return count
}

/**
 * The Pull requests value of a row: chips for the own repository, and "+N" for the older own ones and every link to another repository.
 * - With no own pull request but links to other repositories, the value is one text control ("3 links to other repositories") with no "+N".
 * @param shown - own refs that the card holds (5 at most); `count` - all own pull requests; `others` - all links to other repositories.
 */
export function pullRequestValue(shown: number, count: number, others: number): { othersOnly: boolean; extra: number } {
  if (shown === 0 && count === 0 && others > 0) return { othersOnly: true, extra: 0 }
  return { othersOnly: false, extra: Math.max(0, count - shown) + others }
}
