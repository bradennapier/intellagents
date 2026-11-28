import '../trends/fields.css'
import './sql.css'
import { useMutation } from '@tanstack/react-query'
import { PlayIcon } from 'lucide-react'
import { type KeyboardEvent, type SubmitEvent, useId, useMemo, useState } from 'react'
import { SchemaBrowserButton } from '../../ask/SchemaBrowserButton'
import { fetchJson, type QueryResult, queryResultSchema } from '../../data/client'
import { formatNumber } from '../../data/format'
import { announce } from '../../shell/announce'
import { Card } from '../../shell/Card'
import { QueryChart } from '../../shell/chart/QueryChart'
import { CsvButton, ResultMeta, ResultTable } from '../../shell/table/ResultTable'
import { Spinner, ViewHeader } from '../../shell/View'
import { autoChartHint } from './auto-chart'
import { splitSqlError } from './sql-error'

/**
 * Ad-hoc read-only SQL. The server runs it as the ClickHouse user `reader` and cuts the rows at 10,000 (`explorer/lib/app.mjs` `runAdHoc`).
 * The shared `DataRoute` lists only the saved-query routes, so this page keeps its own.
 */
export const SQL_ROUTE = '/api/sql'

/** The server's row cap, shown before the first run. A result carries its own `rowCap`. */
const ROW_CAP = 10_000

/** The old page's key, so the text saved in the classic explorer opens here too (same origin after U5). */
const SQL_KEY = 'idb-explorer-sql'

/** The tables that the `reader` user can read, with the hint that each needs. The page shows them under the editor, so they stay when the user types. */
const SQL_TABLES = [
  'idb.parts (use FINAL, count uniqExact(part_uid))',
  'idb.usage_unique',
  'idb.sessions',
  'idb.shell_commands',
  'otel.otel_logs',
] as const

const SQL_EXAMPLE = `-- Read-only. Times in SQL are UTC. At most 10,000 rows come back.
-- Tables: idb.parts (use FINAL, count uniqExact(part_uid)), idb.usage_unique, idb.sessions, idb.shell_commands, otel.otel_logs
SELECT project, uniqExact(part_uid) AS tool_calls
FROM idb.parts FINAL
WHERE part_type = 'tool_call' AND ts >= now() - INTERVAL 7 DAY
GROUP BY project
ORDER BY tool_calls DESC`

/** Storage can throw (blocked site data, private windows): the page then works without the saved text. */
function readSaved(): string | null {
  try {
    return localStorage.getItem(SQL_KEY)
  } catch {
    return null
  }
}

function save(text: string): void {
  try {
    localStorage.setItem(SQL_KEY, text)
  } catch {
    /* Storage is blocked: the text is not kept. */
  }
}

export const runSql = (sql: string): Promise<QueryResult> =>
  fetchJson(SQL_ROUTE, queryResultSchema, { method: 'POST', body: JSON.stringify({ sql }) })

/** A query error: the first sentence and the position in one monospace line, the rest of the message in a closed disclosure. */
function SqlError({ message }: { message: string }) {
  const { head, rest } = splitSqlError(message)
  return (
    <div role="alert" className="view-alert sql-error">
      <p>The query did not run.</p>
      <p className="sql-error-head">{head}</p>
      {rest ? (
        <details className="disclose sql-error-more">
          <summary>Full message</summary>
          <pre>{rest}</pre>
        </details>
      ) : null}
    </div>
  )
}

/**
 * The SQL page (P9, the old `pageSql`, `explorer/public/pages.js:741-762`).
 * - "Run query" or Ctrl+Enter (⌘+Enter) submits the form. Ctrl+Enter needs no IME check (modern-web-guidance "ime-safe-enter-submit").
 * - Each run saves the text, as the old page did. The last result stays on screen while the next one runs.
 */
export function SqlPage() {
  const [initial] = useState(() => readSaved() || SQL_EXAMPLE)
  const [result, setResult] = useState<{ id: number; data: QueryResult } | null>(null)
  const run = useMutation({
    mutationFn: runSql,
    onSuccess: (data) => {
      setResult((previous) => ({ id: (previous?.id ?? 0) + 1, data }))
      announce(
        `The query returned ${formatNumber(data.rows.length)} rows${data.truncated ? `, cut at ${formatNumber(data.rowCap)}` : ''}.`,
      )
    },
  })
  const textId = useId()
  const hintId = useId()
  const hint = useMemo(() => (result ? autoChartHint(result.data) : null), [result])

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (run.isPending) return
    const sql = String(new FormData(event.currentTarget).get('sql') ?? '')
    save(sql)
    run.mutate(sql)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }

  return (
    <div className="view sql">
      <ViewHeader
        title="SQL"
        filters={false}
        intro="Run read-only SQL on the session database. The filters do not apply to this page."
      />

      <Card>
        <form className="sql-form" aria-label="SQL query" onSubmit={submit}>
          <div className="view-field">
            <label htmlFor={textId}>SQL query</label>
            <textarea
              id={textId}
              name="sql"
              className="sql-text"
              defaultValue={initial}
              rows={10}
              required
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              aria-describedby={hintId}
              onKeyDown={onKeyDown}
            />
            <span id={hintId} className="view-field-hint">
              Ctrl+Enter (⌘+Enter on a Mac) runs the query. At most {formatNumber(ROW_CAP)} rows come back. Times in SQL
              are UTC.
            </span>
            <p className="view-field-hint sql-tables">
              Tables:{' '}
              {SQL_TABLES.map((table, index) => (
                <span key={table}>
                  {index ? ', ' : null}
                  <code>{table}</code>
                </span>
              ))}
            </p>
          </div>
          <div className="view-controls">
            <button type="submit" className="view-button" aria-disabled={run.isPending}>
              <PlayIcon aria-hidden />
              Run query
            </button>
            <SchemaBrowserButton showLabel />
            {run.isPending ? (
              <span className="view-loading">
                <Spinner label="Running the query" />
                Running the query.
              </span>
            ) : null}
          </div>
        </form>
      </Card>

      <Card>
        {run.error ? <SqlError message={run.error.message} /> : null}
        {result ? (
          <div key={result.id} className="sql-result" {...(run.isPending ? { 'data-refetching': '' } : {})}>
            {hint ? <QueryChart result={result.data} hint={hint} /> : null}
            <ResultMeta result={result.data}>
              <span>Values as returned. Times are UTC.</span>
              <CsvButton result={result.data} filename="query" />
            </ResultMeta>
            {result.data.rows.length ? (
              <ResultTable result={result.data} caption="SQL result" raw />
            ) : (
              <p className="panel-note">The query returned no rows.</p>
            )}
          </div>
        ) : run.error ? null : (
          <p className="panel-note">Run a query to see its rows here.</p>
        )}
      </Card>
    </div>
  )
}
