/** @packageDocumentation Show SQL sent by the agent and the result returned by the database. */
import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { CheckIcon, ChevronDownIcon, CopyIcon, DatabaseIcon } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { type ChartSpec, runQueryOutputSchema, type RunQueryOutput } from '../../../shared/contract'
import { isSessionColumn, TableSessionLink } from '../../data/session-links'
import { Segmented } from '../../gallery/components/Segmented'
import { useElementWidth } from '../../gallery/components/useElementWidth'
import { formatCount } from '../../gallery/format'
import { scopedTransition } from '../../shell/motion'
import { ResultChart } from './ResultChart'
import { CardTone, formatElapsed, SqlWithCopy, toneOf, ToolCard } from './ToolCard'
import { toolErrorMessage } from './tool-error'
import { formatCell, isNumericType } from './values'

interface RunQueryArgs {
  sql?: string
  title?: string
  chart?: ChartSpec
}

const QueryView = { Chart: 'chart', Rows: 'rows', Sql: 'sql' } as const
type QueryView = (typeof QueryView)[keyof typeof QueryView]
const CHART_VIEW = { value: QueryView.Chart, label: 'Chart' }
const ROWS_VIEW = { value: QueryView.Rows, label: 'Table' }
const SQL_VIEW = { value: QueryView.Sql, label: 'SQL' }
const PREVIEW_ROWS = 6
const rowLabel = (rows: number) => `${formatCount(rows)} ${rows === 1 ? 'row' : 'rows'}`

function CopyRows({ rows }: Pick<RunQueryOutput, 'rows'>) {
  const [status, setStatus] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(rows, null, 2))
      setStatus('Copied')
    } catch {
      setStatus('Copy failed')
    }
  }
  return (
    <button className="query-action" type="button" onClick={() => void copy()} title="Copy the returned rows as JSON">
      {status === 'Copied' ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{status || 'Copy rows'}</span>
    </button>
  )
}

function ResultGrid({ output }: { output: RunQueryOutput }) {
  const [expanded, setExpanded] = useState(false)
  const gridId = useId()
  const { columns, rows, rowCount } = output
  const visible = expanded ? rows : rows.slice(0, PREVIEW_ROWS)
  return (
    <>
      <div id={gridId} className="query-grid" tabIndex={0} role="region" aria-label="Query result rows">
        <table>
          <caption className="sr-only">
            {rowLabel(visible.length)} of {rowLabel(rowCount)}
          </caption>
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th scope="col" key={index} className={isNumericType(column.type) ? 'num' : undefined}>
                  {column.name}
                  <small>{column.type}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => (
              <tr key={i}>
                {columns.map((column, j) => {
                  const value = row[column.name]
                  return (
                    <td key={j} className={isNumericType(column.type) ? 'num' : undefined}>
                      {isSessionColumn(column.name) && typeof value === 'string' && value ? (
                        <TableSessionLink id={value} row={row} />
                      ) : value === null || value === undefined ? (
                        <span className="query-null">null</span>
                      ) : typeof value === 'number' ? (
                        String(value)
                      ) : (
                        formatCell(value)
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > PREVIEW_ROWS && (
        <button
          type="button"
          className="query-action query-expand"
          aria-expanded={expanded}
          aria-controls={gridId}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDownIcon aria-hidden />
          {expanded ? `Show first ${PREVIEW_ROWS} rows` : `Show all ${rowLabel(rows.length)}`}
        </button>
      )}
    </>
  )
}

interface QueryRunnerProps {
  sql: string
  tone: CardTone
  output?: RunQueryOutput | undefined
  elapsedMs?: number | undefined
  error?: string | undefined
}

/** This view never executes SQL. Timings come from the server and refer to this query only. */
export function QueryRunner({ sql, tone, output, elapsedMs = output?.elapsedMs, error }: QueryRunnerProps) {
  const [frameRef, width] = useElementWidth<HTMLDivElement>()
  const [picked, setPicked] = useState<QueryView>()
  const viewChange = useRef(0)
  const chart = output?.chart
  const views = [chart ? CHART_VIEW : undefined, ROWS_VIEW, sql ? SQL_VIEW : undefined].filter(
    (view) => view !== undefined,
  )
  const active = views.find((view) => view.value === picked)?.value ?? views[0]?.value ?? QueryView.Rows

  function showView(view: QueryView) {
    const change = ++viewChange.current
    const result = frameRef.current
    const frame = result?.parentElement
    scopedTransition(result, () => {
      if (viewChange.current !== change) return
      if (!result || !frame || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setPicked(view)
        return
      }

      // Measure once on a view change. A numeric height transition also works in browsers without interpolate-size.
      const height = frame.getBoundingClientRect().height
      frame.dataset.measuring = ''
      frame.style.blockSize = `${height}px`
      flushSync(() => setPicked(view))
      const nextHeight = result.getBoundingClientRect().height
      delete frame.dataset.measuring
      frame.style.blockSize = `${nextHeight}px`

      const release = () => {
        if (viewChange.current === change) frame.style.removeProperty('block-size')
      }
      const resize = frame.getAnimations().find((animation) => 'transitionProperty' in animation)
      if (resize) void resize.finished.then(release, release)
      else release()
    })
  }

  return (
    <div className="query-output" data-tone={tone}>
      <div className="query-output-head">
        {views.length > 1 ? (
          <Segmented legend="Query view" value={active} options={views} onChange={showView} />
        ) : (
          <span className="query-heading">Results</span>
        )}
        {output && (
          <span>
            {output.rows.length < output.rowCount
              ? `${rowLabel(output.rows.length)} of ${formatCount(output.rowCount)}`
              : rowLabel(output.rowCount)}
          </span>
        )}
        {elapsedMs !== undefined && <span>{formatElapsed(elapsedMs)}</span>}
        {active !== QueryView.Sql && output && output.rows.length > 0 && <CopyRows rows={output.rows} />}
      </div>
      <div className="query-result-frame">
        <div ref={frameRef} className="query-result">
          {sql && (
            <div hidden={active !== QueryView.Sql}>
              <SqlWithCopy sql={sql} highlight={active === QueryView.Sql} />
            </div>
          )}
          {active !== QueryView.Sql &&
            (output ? (
              <QueryResult output={output} view={active} width={width} />
            ) : (
              <p role="status" className={tone === CardTone.Failed ? 'query-error' : 'query-waiting'}>
                {error ??
                  (tone === CardTone.Preparing
                    ? 'Preparing the SQL.'
                    : tone === CardTone.Done
                      ? 'No result rows were saved.'
                      : 'Waiting for the database.')}
              </p>
            ))}
        </div>
      </div>
    </div>
  )
}

function QueryResult({ output, view, width }: { output: RunQueryOutput; view: QueryView; width: number }) {
  if (view === QueryView.Chart && output.chart) {
    return (
      <ResultChart
        spec={output.chart}
        columns={output.columns}
        rows={output.rows}
        width={width}
        context={output.title}
      />
    )
  }
  if (output.rows.length === 0) return <p className="query-waiting">The query returned no rows.</p>
  return <ResultGrid output={output} />
}

export const RunQueryCard: ToolCallMessagePartComponent<RunQueryArgs, unknown> = (part) => {
  const parsed = useMemo(
    () => (part.result === undefined ? null : runQueryOutputSchema.safeParse(part.result)),
    [part.result],
  )
  const status = toneOf(part)
  const tone = parsed?.success === false ? CardTone.Failed : status
  const output = parsed?.success && tone !== CardTone.Failed ? parsed.data : undefined
  const error =
    tone === CardTone.Failed
      ? (toolErrorMessage(part.result) ??
        toolErrorMessage('error' in part.status ? part.status.error : undefined) ??
        (status === CardTone.Failed ? 'The query failed.' : 'Ask could not read the query result.'))
      : undefined
  return (
    <ToolCard
      kind="Query"
      title={output?.title ?? part.args.title ?? 'SQL query'}
      tone={tone}
      icon={DatabaseIcon}
      meta={output && rowLabel(output.rowCount)}
      time={output && formatElapsed(output.elapsedMs)}
    >
      <QueryRunner sql={output?.sql ?? part.args.sql ?? ''} output={output} tone={tone} error={error} />
    </ToolCard>
  )
}
