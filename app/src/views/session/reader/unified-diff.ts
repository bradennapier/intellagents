import type { PatchFile } from './codex-patch'
import { DiffKind, type DiffRow } from './diff'

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/
const NO_NEWLINE = '\\ No newline at end of file'
const GIT_METADATA =
  /^(?:diff --git |index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/

/** Only complete, counted hunks produce a structured patch. Other terminal output stays raw. */
export function parseUnifiedDiff(value: string): PatchFile[] | null {
  if (value.length > 40_000 || !/^(?:diff --git |--- )/.test(value)) return null
  const lines = value.replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines.length > 1_500) return null

  const files: PatchFile[] = []
  let cursor = 0
  while (cursor < lines.length) {
    const git = lines[cursor]?.startsWith('diff --git ') ?? false
    if (git) while (GIT_METADATA.test(lines[cursor] ?? '')) cursor += 1
    const before = lines[cursor++]?.match(/^--- (.+)$/)?.[1]?.split('\t')[0]
    const after = lines[cursor++]?.match(/^\+\+\+ (.+)$/)?.[1]?.split('\t')[0]
    if (!before || !after || (before === '/dev/null' && after === '/dev/null') || files.length >= 64) return null
    const oldPath = git ? before.replace(/^a\//, '') : before
    const newPath = git ? after.replace(/^b\//, '') : after
    const action = before === '/dev/null' ? 'Add' : after === '/dev/null' ? 'Delete' : 'Update'
    const rows: DiffRow[] = []
    while (cursor < lines.length) {
      const heading = lines[cursor] ?? ''
      const hunk = HUNK.exec(heading)
      if (!hunk) break
      cursor += 1
      rows.push([DiffKind.Skipped, heading])
      let oldLines = Number(hunk[1] ?? 1)
      let newLines = Number(hunk[2] ?? 1)
      if (!oldLines && !newLines) return null
      while ((oldLines || newLines) && cursor < lines.length) {
        const line = lines[cursor++]!
        const kind = line[0]
        if (kind !== DiffKind.Same && kind !== DiffKind.Added && kind !== DiffKind.Removed) return null
        if (kind !== DiffKind.Added) oldLines -= 1
        if (kind !== DiffKind.Removed) newLines -= 1
        if (oldLines < 0 || newLines < 0) return null
        rows.push([kind, line.slice(1)])
        if (lines[cursor] === NO_NEWLINE) rows.push([DiffKind.Skipped, lines[cursor++]!])
      }
      if (oldLines || newLines) return null
    }
    if (!rows.length) return null
    const path = action === 'Add' ? newPath : oldPath
    files.push({ action, path, rows, ...(action === 'Update' && oldPath !== newPath ? { destination: newPath } : {}) })
  }
  return files.length ? files : null
}
