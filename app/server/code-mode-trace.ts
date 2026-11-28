/** @packageDocumentation Keep bounded previews of actual tool calls for the UI. */
import { queryInputSchema } from '../shared/ask-tools'
import { describeDataInputSchema, describeDataOutputSchema, type CodeModeTraceEntry } from '../shared/code-mode-trace'
import { runQueryOutputSchema, ToolName } from '../shared/contract'

const previewChars = 65_536

export function startReadTrace(call: { name: string; args: unknown }): CodeModeTraceEntry | undefined {
  const pending = { status: 'error' as const, error: 'The program ended before the call returned.', elapsedMs: 0 }
  if (call.name === ToolName.RunQuery) {
    const input = queryInputSchema.safeParse(call.args)
    if (input.success) return { ...pending, name: ToolName.RunQuery, input: input.data }
  }
  if (call.name === ToolName.DescribeData) {
    const input = describeDataInputSchema.safeParse(call.args)
    if (input.success) return { ...pending, name: ToolName.DescribeData, input: input.data }
  }
  return undefined
}

function preview<T>(items: T[], meta: object) {
  let size = JSON.stringify(meta).length + 16
  if (size > previewChars) return undefined
  const kept: T[] = []
  for (const item of items) {
    size += JSON.stringify(item).length + 1
    if (size > previewChars) break
    kept.push(item)
  }
  return kept
}

export function recordReadOutput(entry: CodeModeTraceEntry, value: unknown) {
  if (entry.name === ToolName.RunQuery) {
    const parsed = runQueryOutputSchema.safeParse(value)
    if (!parsed.success) return
    const { rows, ...meta } = parsed.data
    const kept = preview(rows, meta)
    if (kept) entry.output = { ...meta, rows: kept }
    if (kept?.length !== rows.length) entry.truncated = true
  } else {
    const parsed = describeDataOutputSchema.safeParse(value)
    if (!parsed.success) return
    const { columns, ...meta } = parsed.data
    const kept = preview(columns, meta)
    if (kept) entry.output = { ...meta, columns: kept }
    if (kept?.length !== columns.length) entry.truncated = true
  }
}
