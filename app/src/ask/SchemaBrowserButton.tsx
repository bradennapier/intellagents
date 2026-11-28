import { AskRoute } from './api'
import { useQuery } from '@tanstack/react-query'
import { DatabaseIcon, RefreshCwIcon, XIcon } from 'lucide-react'
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { describeDataOutputSchema, type DescribeDataOutput } from '../../shared/code-mode-trace'
import { fetchJson } from '../data/client'
import './schemaDialog.css'

const SchemaBrowser = lazy(() => import('./tools/SchemaBrowser').then((module) => ({ default: module.SchemaBrowser })))
const sample: DescribeDataOutput = {
  columns: [
    { database: 'idb', table: 'sessions', name: 'session_id', type: 'String' },
    { database: 'idb', table: 'sessions', name: 'project', type: 'String' },
    { database: 'idb', table: 'sessions', name: 'first_ts', type: "DateTime64(3, 'UTC')" },
    { database: 'idb', table: 'sessions', name: 'last_ts', type: "DateTime64(3, 'UTC')" },
    { database: 'idb', table: 'parts', name: 'part_uid', type: 'String' },
    { database: 'idb', table: 'parts', name: 'part_type', type: 'String' },
  ],
}

function SchemaDialog({ demo, onClose }: { demo: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const query = useQuery({
    queryKey: ['ask-schema', demo],
    queryFn: ({ signal }) =>
      demo ? Promise.resolve(sample) : fetchJson(AskRoute.Schema, describeDataOutputSchema, { signal }),
    refetchOnMount: 'always',
    retry: false,
  })
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  const columns = query.data?.columns
  const count = columns && new Set(columns.map((row) => JSON.stringify([row.database, row.table]))).size

  return (
    <dialog
      ref={dialog}
      className="schema-dialog"
      aria-labelledby={titleId}
      onClose={(event) => {
        event.stopPropagation()
        onClose()
      }}
      onCancel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
      }}
    >
      <header className="schema-dialog-head">
        <span className="schema-dialog-icon">
          <DatabaseIcon aria-hidden />
        </span>
        <div className="schema-dialog-title">
          <h2 id={titleId}>Database schema</h2>
          <p>
            {demo ? 'Demo data' : 'ClickHouse'}
            {columns && (
              <>
                {' '}
                · {count} {count === 1 ? 'table' : 'tables'} · {columns.length} columns
              </>
            )}
          </p>
        </div>
        {!demo && (
          <button
            className="icon-button"
            type="button"
            aria-label="Refresh schema"
            title="Refresh schema"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCwIcon aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label="Close database schema"
          title="Close database schema"
          onClick={() => dialog.current?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      <div className="schema-dialog-body" aria-busy={query.isFetching}>
        {query.isError && (
          <p role="alert" className="schema-dialog-message">
            The database schema could not load. Use Refresh schema to try again.
          </p>
        )}
        {query.isPending && (
          <p role="status" className="schema-dialog-message">
            Reading the database schema…
          </p>
        )}
        {query.data && (
          <Suspense fallback={<p role="status">Opening the schema…</p>}>
            <SchemaBrowser output={query.data} />
          </Suspense>
        )}
      </div>
    </dialog>
  )
}

/** Browse the columns available to Ask and the SQL editor. Fetch the schema when the reader opens the dialog. */
export function SchemaBrowserButton({ demo = false, showLabel = false }: { demo?: boolean; showLabel?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={showLabel ? 'text-button' : 'icon-button'}
        aria-label="Browse database schema"
        title="Browse database schema"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <DatabaseIcon aria-hidden />
        {showLabel && 'Browse schema'}
      </button>
      {open && createPortal(<SchemaDialog demo={demo} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}
