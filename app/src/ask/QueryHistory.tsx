/** @packageDocumentation Inspect queries from this thread and bookmark them in the current browser. */
import { useAuiState } from '@assistant-ui/react'
import {
  AlertTriangleIcon,
  BookmarkIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDashedIcon,
  HistoryIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CopyButton } from '../views/session/reader/widgets'
import { formatElapsed } from './tools/ToolCard'
import { threadQueries, type QueryRecord } from './queryHistory'
import './queryHistory.css'

const filters = ['All', 'Saved', 'Failed'] as const
type Filter = (typeof filters)[number]

function loadSaved(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(value)) return new Set(value.filter((id): id is string => typeof id === 'string'))
  } catch {
    /* Browsers can disable storage. History remains available. */
  }
  return new Set()
}

function QueryRow({ query, saved, toggle }: { query: QueryRecord; saved: boolean; toggle: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const details = useId()
  const verb = /^\s*(select|with|explain|show|describe|create|alter|drop|truncate|insert|delete|update|rename)\b/i
    .exec(query.sql)?.[1]
    ?.toUpperCase()
  const recordedTime = query.recordedAt
    ? new Date(query.recordedAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : undefined
  const Icon =
    query.status === 'Completed' ? CheckCircle2Icon : query.status === 'Failed' ? AlertTriangleIcon : CircleDashedIcon
  return (
    <li className="ask-history-row" data-status={query.status}>
      <div className="ask-history-line">
        <button
          type="button"
          className="ask-history-summary"
          aria-expanded={expanded}
          aria-controls={details}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon className="ask-history-status" aria-hidden />
          <span className="ask-history-sql" title={query.sql}>
            {query.sql}
          </span>
          <ChevronDownIcon className="ask-history-chevron" aria-hidden />
          <span className="ask-history-meta">
            <span className="sr-only">{query.status}</span>
            {verb && <b>{verb}</b>}
            {query.status !== 'Completed' && <span className="ask-history-state">{query.status}</span>}
            {query.rowCount !== undefined && (
              <span>
                {query.rowCount.toLocaleString()} {query.rowCount === 1 ? 'row' : 'rows'}
              </span>
            )}
            {query.elapsedMs !== undefined && <span>{formatElapsed(query.elapsedMs)}</span>}
            <span className="ask-history-source">{query.source}</span>
            {recordedTime && (
              <time dateTime={query.recordedAt} title={recordedTime}>
                {recordedTime}
              </time>
            )}
          </span>
        </button>
        <span className="ask-history-actions">
          <button
            type="button"
            className="icon-button"
            title={saved ? 'Remove bookmark' : 'Save query'}
            aria-label="Save query"
            aria-pressed={saved}
            onClick={toggle}
          >
            <BookmarkIcon aria-hidden />
          </button>
          <CopyButton text={query.sql} label="Copy SQL" />
        </span>
      </div>
      <div id={details} className="ask-history-detail" hidden={!expanded}>
        {query.title && <p>{query.title}</p>}
        <pre>
          <code>{query.sql}</code>
        </pre>
        {query.detail && <p>{query.detail}</p>}
      </div>
    </li>
  )
}

function HistoryDialog({ storageKey, close }: { storageKey: string; close: () => void }) {
  const messages = useAuiState((s) => s.thread.messages)
  const loading = useAuiState((s) => s.thread.isLoading)
  const records = useMemo(() => threadQueries(messages), [messages])
  const [filter, setFilter] = useState<Filter>('All')
  const [search, setSearch] = useState('')
  const [saved, setSaved] = useState(() => loadSaved(storageKey))
  const [storageError, setStorageError] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
    searchBox.current?.focus()
  }, [])
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setSaved(loadSaved(storageKey))
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storageKey])
  function toggleBookmark(id: string) {
    const next = storageError ? new Set(saved) : loadSaved(storageKey)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSaved(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }
  const term = search.trim().toLowerCase()
  const visible = records.filter(
    (query) =>
      (filter !== 'Saved' || saved.has(query.id)) &&
      (filter !== 'Failed' || query.status === 'Failed') &&
      (!term || query.sql.toLowerCase().includes(term) || query.title?.toLowerCase().includes(term)),
  )
  return (
    <dialog
      ref={dialog}
      className="ask-query-history"
      aria-labelledby={id}
      onClose={(event) => {
        event.stopPropagation()
        close()
      }}
      onCancel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
      }}
    >
      <header className="ask-history-head">
        <div>
          <h2 id={id}>Query history</h2>
          <p>
            {records.length} {records.length === 1 ? 'query' : 'queries'} in this thread
          </p>
        </div>
        <div className="ask-history-filters" role="group" aria-label="Filter query history">
          {filters.map((value) => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {value}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close query history"
          onClick={() => dialog.current?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      <div className="ask-history-search">
        <label>
          <SearchIcon aria-hidden />
          <input
            type="search"
            ref={searchBox}
            aria-label="Search SQL or title"
            placeholder="Search SQL or title"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>
      {storageError && (
        <p role="status" className="ask-history-empty">
          Your browser could not save these bookmarks.
        </p>
      )}
      <div className="ask-history-scroll">
        {visible.length ? (
          <ul>
            {visible.map((query) => (
              <QueryRow
                key={query.id}
                query={query}
                saved={saved.has(query.id)}
                toggle={() => toggleBookmark(query.id)}
              />
            ))}
          </ul>
        ) : (
          <p className="ask-history-empty">
            {loading
              ? 'Loading thread…'
              : !records.length
                ? 'This thread has no recorded queries.'
                : term
                  ? 'No queries match your search.'
                  : filter === 'Saved'
                    ? 'No saved queries in this thread.'
                    : 'No failed queries in this thread.'}
          </p>
        )}
      </div>
    </dialog>
  )
}

export function QueryHistoryButton({ threadId, demo }: { threadId: string | undefined; demo: boolean }) {
  const [open, setOpen] = useState(false)
  const storageKey = JSON.stringify(['ask-query-bookmarks-v1', demo ? 'demo' : 'live', threadId ?? 'draft'])
  return (
    <>
      <button
        type="button"
        className="icon-button ask-history-trigger"
        title="Query history"
        aria-label="Query history"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <HistoryIcon aria-hidden />
        <span>Query history</span>
      </button>
      {open &&
        createPortal(
          <HistoryDialog key={storageKey} storageKey={storageKey} close={() => setOpen(false)} />,
          document.body,
        )}
    </>
  )
}
