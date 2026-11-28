/** @packageDocumentation Collect the SQL recorded in the active branch of an Ask thread. */
import type { ThreadMessage } from '@assistant-ui/react'
import { z } from 'zod'
import { codeModeTraceSchema } from '../../shared/code-mode-trace'
import { executeSqlOutputSchema, runQueryOutputSchema, ToolName } from '../../shared/contract'
import { toolErrorMessage } from './tools/tool-error'

export interface QueryRecord {
  id: string
  sql: string
  status: 'Completed' | 'Failed' | 'Running' | 'Awaiting approval' | 'Declined' | 'Cancelled' | 'No result'
  source: 'Query' | 'SQL statement' | 'Code Mode' | 'Code Mode result'
  title?: string | undefined
  recordedAt?: string | undefined
  elapsedMs?: number | undefined
  rowCount?: number | undefined
  detail?: string | undefined
}

const legacyResult = z.object({ success: z.literal(true), result: runQueryOutputSchema })
const resultTime = z.object({ resultRecordedAt: z.iso.datetime() })
const tracedResult = z.object({ trace: codeModeTraceSchema })

export function threadQueries(messages: readonly ThreadMessage[]): QueryRecord[] {
  const entries: QueryRecord[] = []
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.content) {
      if (part.type !== 'tool-call') continue
      const recordedAt = resultTime.safeParse(part.artifact).data?.resultRecordedAt
      const id = JSON.stringify([message.id, part.toolCallId])
      if (part.toolName === 'execute_typescript') {
        const trace = tracedResult.safeParse(part.result).data?.trace
        if (trace) {
          trace.forEach((entry, index) => {
            if (entry.name !== 'run_query') return
            const sql = entry.output?.sql ?? entry.input.sql
            if (!sql) return
            entries.push({
              id: JSON.stringify([message.id, part.toolCallId, index]),
              sql,
              title: entry.input.title,
              recordedAt,
              source: 'Code Mode',
              status: entry.status === 'error' ? 'Failed' : 'Completed',
              elapsedMs: entry.output?.elapsedMs ?? entry.elapsedMs,
              rowCount: entry.output?.rowCount,
              detail: entry.error,
            })
          })
        } else {
          // Older scripts can return a full query object. Script text alone cannot establish which calls ran.
          const query = legacyResult.safeParse(part.result).data?.result
          if (query)
            entries.push({
              id,
              recordedAt,
              source: 'Code Mode result',
              status: 'Completed',
              sql: query.sql,
              title: query.title,
              rowCount: query.rowCount,
              elapsedMs: query.elapsedMs,
            })
        }
        continue
      }
      const isRead = part.toolName === ToolName.RunQuery
      if (!isRead && part.toolName !== ToolName.ExecuteSql) continue
      const query = isRead ? runQueryOutputSchema.safeParse(part.result).data : undefined
      const statement = isRead ? undefined : executeSqlOutputSchema.safeParse(part.result).data
      const sql = query?.sql ?? statement?.sql ?? part.args.sql
      if (typeof sql !== 'string' || !sql.trim()) continue
      const label = query?.title ?? part.args.title ?? part.args.purpose
      let status: QueryRecord['status'] = 'No result'
      if (part.approval?.approved === false) status = 'Declined'
      else if (part.approval?.resolution) status = 'Cancelled'
      else if (part.isError || statement?.ok === false) status = 'Failed'
      else if (query || statement?.ok) status = 'Completed'
      else if (part.approval && part.approval.approved === undefined) status = 'Awaiting approval'
      else if (message.status.type === 'running' && part.result === undefined) status = 'Running'
      entries.push({
        id,
        sql,
        recordedAt,
        source: isRead ? 'Query' : 'SQL statement',
        status,
        title: typeof label === 'string' ? label : undefined,
        elapsedMs: query?.elapsedMs,
        rowCount: query?.rowCount,
        detail: statement?.message ?? (part.isError ? toolErrorMessage(part.result) : undefined),
      })
    }
  }
  return entries.reverse()
}
