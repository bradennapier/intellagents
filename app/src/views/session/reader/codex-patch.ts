/** @packageDocumentation Render recorded Codex patch syntax without opening files or applying changes. */
import { DiffKind, type DiffRow } from './diff'
import { parseObject } from './transcript-model'

const PatchAction = {
  Add: 'Add',
  Delete: 'Delete',
  Update: 'Update',
} as const
type PatchAction = (typeof PatchAction)[keyof typeof PatchAction]

const BEGIN = '*** Begin Patch'
const END = '*** End Patch'
const END_OF_FILE = '*** End of File'
const MOVE_TO = '*** Move to: '
const ENVIRONMENT = '*** Environment ID:'
const MAX_INPUT_LENGTH = 40_000 // 20,000 Unicode code points as UTF-16 units.
const MAX_STRUCTURED_LINES = 1_500
const MAX_STRUCTURED_FILES = 64

export interface PatchFile {
  action: PatchAction
  path: string
  destination?: string
  rows: readonly DiffRow[]
}

interface RecordedPatch {
  environment: string
  files: readonly PatchFile[]
}

function fileHeader(line: string): Pick<PatchFile, 'action' | 'path'> | null {
  for (const action of Object.values(PatchAction)) {
    const prefix = `*** ${action} File: `
    if (line.startsWith(prefix) && line.length > prefix.length) return { action, path: line.slice(prefix.length) }
  }
  return null
}

function fileChanges(action: PatchAction, lines: readonly string[]): Pick<PatchFile, 'destination' | 'rows'> | null {
  if (action === PatchAction.Delete) return lines.length === 0 ? { rows: [] } : null
  if (action === PatchAction.Add) {
    const rows: DiffRow[] = []
    for (const line of lines) {
      if (!line.startsWith('+')) return null
      rows.push([DiffKind.Added, line.slice(1)])
    }
    return { rows }
  }

  let destination: string | undefined
  const rows: DiffRow[] = []
  let expectsHunkContent = false
  let afterEndOfFile = false

  for (const [index, line] of lines.entries()) {
    const marker = line.trimEnd()
    if (index === 0 && marker.startsWith(MOVE_TO) && marker.length > MOVE_TO.length) {
      destination = marker.slice(MOVE_TO.length)
    } else if (marker === '@@' || marker.startsWith('@@ ')) {
      if (expectsHunkContent) return null
      rows.push([DiffKind.Skipped, marker])
      expectsHunkContent = true
      afterEndOfFile = false
    } else if (marker === END_OF_FILE) {
      if (expectsHunkContent || afterEndOfFile || rows.length === 0) return null
      rows.push([DiffKind.Skipped, marker])
      afterEndOfFile = true
    } else if (afterEndOfFile && line === '') {
      continue
    } else {
      const kind = line === '' ? DiffKind.Same : line[0]
      if (afterEndOfFile || (kind !== DiffKind.Same && kind !== DiffKind.Added && kind !== DiffKind.Removed))
        return null
      rows.push([kind, line.slice(1)])
      expectsHunkContent = false
    }
  }

  return expectsHunkContent || rows.length === 0 ? null : { rows, ...(destination ? { destination } : {}) }
}

/**
 * Treat the stored input as display data. An unsupported or incomplete structure
 * stays raw so the viewer never shows partial additions and removals as a complete change.
 */
export function parseCodexPatch(input: string): RecordedPatch | null {
  if (input.length > MAX_INPUT_LENGTH || !input.trimStart().startsWith(BEGIN)) return null
  const lines = input.trim().split(/\r?\n/)
  if (lines.length > MAX_STRUCTURED_LINES || lines[0]?.trim() !== BEGIN || lines.at(-1)?.trimEnd() !== END) return null

  const files: PatchFile[] = []
  const environmentLine = lines[1]?.trim() ?? ''
  const environment = environmentLine.startsWith(ENVIRONMENT) ? environmentLine.slice(ENVIRONMENT.length).trim() : ''
  let index = environment ? 2 : 1
  const end = lines.length - 1
  while (index < end) {
    const header = fileHeader(lines[index]?.trimEnd() ?? '')
    if (!header || files.length >= MAX_STRUCTURED_FILES) return null
    const start = ++index
    while (index < end && !fileHeader(lines[index]?.trimEnd() ?? '')) index += 1
    const changes = fileChanges(header.action, lines.slice(start, index))
    if (!changes) return null
    files.push({ ...header, ...changes })
  }

  return files.length > 0 ? { environment, files } : null
}

/** Function-call wrappers store the patch under input or patch. Keep unsupported wrappers raw. */
export function recordedPatchText(input: string): string {
  if (!input.trimStart().startsWith('{')) return input
  const record = parseObject(input)
  if (typeof record?.patch === 'string') return record.patch
  if (typeof record?.input === 'string') return record.input
  return input
}
