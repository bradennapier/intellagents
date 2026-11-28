/** @packageDocumentation Show the script, the database calls it made, and its return value. */
import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { FileCode2Icon } from 'lucide-react'
import { useMemo } from 'react'
import { z } from 'zod'
import { codeModeTraceSchema, type CodeModeTraceEntry, describeDataOutputSchema } from '../../../shared/code-mode-trace'
import { runQueryOutputSchema, ToolName } from '../../../shared/contract'
import { QueryRunner } from './RunQueryCard'
import { SchemaBrowser } from './SchemaBrowser'
import { CardTone, errorText, formatElapsed, toneOf, ToolCard, ToolCode, ToolValue } from './ToolCard'

const outputSchema = z.object({
  success: z.boolean(),
  result: z.unknown().optional(),
  logs: z.array(z.string()).optional(),
  error: z.object({ message: z.string() }).optional(),
  trace: codeModeTraceSchema.optional(),
})

function TraceResult({ call }: { call: CodeModeTraceEntry }) {
  const tone = call.status === 'error' ? CardTone.Failed : CardTone.Done
  if (call.name === ToolName.RunQuery) {
    return (
      <div className="tool-card-section">
        <span className="tool-card-label">{call.input.title}</span>
        <QueryRunner
          sql={call.output?.sql ?? call.input.sql}
          output={call.output}
          elapsedMs={call.elapsedMs}
          tone={tone}
          error={call.error}
        />
        {call.truncated && <p className="text-xs text-muted-foreground">Ask saved a preview of this query result.</p>}
      </div>
    )
  }
  return (
    <div className="tool-card-section">
      <span className="tool-card-label">
        {[call.input.database, call.input.table].filter(Boolean).join('.') || 'Data catalog'} ·{' '}
        {formatElapsed(call.elapsedMs)}
      </span>
      {call.output ? (
        <SchemaBrowser output={call.output} />
      ) : (
        <p className={call.error ? 'query-error' : undefined}>{call.error ?? 'The catalog result was not saved.'}</p>
      )}
      {call.truncated && <p className="text-xs text-muted-foreground">Ask saved a preview of the catalog.</p>}
    </div>
  )
}

export const CodeModeCard: ToolCallMessagePartComponent<{ typescriptCode?: string }, unknown> = (part) => {
  const output = useMemo(() => outputSchema.safeParse(part.result).data, [part.result])
  const query = useMemo(
    () => (output?.success ? runQueryOutputSchema.safeParse(output.result).data : undefined),
    [output],
  )
  const catalog = useMemo(
    () => (output?.success ? describeDataOutputSchema.safeParse(output.result).data : undefined),
    [output],
  )
  const tone = output?.success === false ? CardTone.Failed : toneOf(part)
  // A program often returns the last tool response as-is. Display that response once.
  const returnedFromTrace = useMemo(() => {
    const returned = query ?? catalog
    return (
      returned !== undefined &&
      !!output?.trace?.some((call) => JSON.stringify(call.output) === JSON.stringify(returned))
    )
  }, [query, catalog, output])
  return (
    <ToolCard kind="Code Mode" title={query?.title ?? 'Analyze data with TypeScript'} icon={FileCode2Icon} tone={tone}>
      {output?.trace?.map((call, index) => (
        <TraceResult key={index} call={call} />
      ))}
      {tone === CardTone.Failed && (
        <p className="query-error">{output?.error?.message ?? errorText(part.result) ?? 'The script failed.'}</p>
      )}
      {output?.success &&
        !returnedFromTrace &&
        (query ? (
          <QueryRunner sql={query.sql} output={query} tone={CardTone.Done} />
        ) : catalog ? (
          <SchemaBrowser output={catalog} />
        ) : (
          <div className="tool-card-section">
            <span className="tool-card-label">Result</span>
            <ToolValue value={output.result === undefined ? 'The script returned no value.' : output.result} />
          </div>
        ))}
      {part.args.typescriptCode && (
        <div className="tool-card-section">
          <span className="tool-card-label">Script</span>
          <ToolCode language="typescript" text={part.args.typescriptCode} />
        </div>
      )}
      {!!output?.logs?.length && (
        <div className="tool-card-section">
          <span className="tool-card-label">Log</span>
          <ToolCode language="text" text={output.logs.join('\n')} />
        </div>
      )}
    </ToolCard>
  )
}
