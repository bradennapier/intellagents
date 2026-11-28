/** The kind of one diff row. */
export const DiffKind = {
  Same: ' ',
  Removed: '-',
  Added: '+',
  /** A run of unchanged lines that the diff folds into one row. Its text says how many. */
  Skipped: '…',
} as const
export type DiffKind = (typeof DiffKind)[keyof typeof DiffKind]

export type DiffRow = readonly [kind: DiffKind, text: string]

/** Unchanged lines kept on each side of a change. */
const CONTEXT_LINES = 3
/** Above this many line pairs the diff shows all old lines, then all new lines (no LCS table). */
const LCS_MAX_PAIRS = 250_000

const skippedRow = (count: number): DiffRow => [
  DiffKind.Skipped,
  `${count} unchanged ${count === 1 ? 'line' : 'lines'}`,
]

/**
 * Line diff of two texts (the old `lineDiff`, `explorer/public/reader.js:618`).
 * - Common head and tail lines are trimmed first; the middle uses an LCS table up to {@link LCS_MAX_PAIRS} line pairs.
 * - Unchanged lines more than {@link CONTEXT_LINES} lines from a change fold into one {@link DiffKind.Skipped} row.
 */
export function lineDiff(before: string, after: string): DiffRow[] {
  // Keep the line terminator for comparison, so joining or splitting the final
  // line remains a change without counting a phantom blank line at end of file.
  const a = before.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const b = after.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const oldMid = a.slice(start, a.length - end)
  const newMid = b.slice(start, b.length - end)
  const middle: DiffRow[] = []
  if (oldMid.length * newMid.length <= LCS_MAX_PAIRS) {
    const n = oldMid.length
    const m = newMid.length
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i -= 1) {
      const row = table[i]!
      const below = table[i + 1]!
      for (let j = m - 1; j >= 0; j -= 1)
        row[j] = oldMid[i] === newMid[j] ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!)
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (oldMid[i] === newMid[j]) {
        middle.push([DiffKind.Same, oldMid[i]!])
        i += 1
        j += 1
      } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
        middle.push([DiffKind.Removed, oldMid[i]!])
        i += 1
      } else {
        middle.push([DiffKind.Added, newMid[j]!])
        j += 1
      }
    }
    for (; i < n; i += 1) middle.push([DiffKind.Removed, oldMid[i]!])
    for (; j < m; j += 1) middle.push([DiffKind.Added, newMid[j]!])
  } else {
    for (const line of oldMid) middle.push([DiffKind.Removed, line])
    for (const line of newMid) middle.push([DiffKind.Added, line])
  }
  const all: DiffRow[] = [
    ...a.slice(0, start).map((line): DiffRow => [DiffKind.Same, line]),
    ...middle,
    ...a.slice(a.length - end).map((line): DiffRow => [DiffKind.Same, line]),
  ]
  const changed = all.map((row) => row[0] !== DiffKind.Same)
  const nearChange = (index: number) =>
    changed.slice(Math.max(0, index - CONTEXT_LINES), index + CONTEXT_LINES + 1).some(Boolean)
  const out: DiffRow[] = []
  let skipped = 0
  all.forEach((row, index) => {
    if (row[0] === DiffKind.Same && !nearChange(index)) {
      skipped += 1
      return
    }
    if (skipped) out.push(skippedRow(skipped))
    skipped = 0
    out.push([row[0], row[1].replace(/\n$/, '')])
  })
  if (skipped) out.push(skippedRow(skipped))
  return out
}

/** Added and removed line counts of a diff. */
export function diffStats(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const [kind] of rows) {
    if (kind === DiffKind.Added) added += 1
    else if (kind === DiffKind.Removed) removed += 1
  }
  return { added, removed }
}
