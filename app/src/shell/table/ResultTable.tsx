import './table.css'
import { ArrowDownIcon, ArrowDownUpIcon, ArrowUpIcon, DownloadIcon } from 'lucide-react'
import { type CSSProperties, type MouseEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { downloadCsv } from '../../data/csv'
import {
  ColumnKind,
  columnKind,
  formatNumber,
  formatTime,
  formatValue,
  isNumericKind,
  projectName,
  prUrl,
} from '../../data/format'
import { isSessionColumn, TableSessionLink } from '../../data/session-links'
import { Dimension } from '../../data/metrics'
import { glossaryEntry, glossaryKey } from '../../data/glossary'
import { label } from '../../data/labels'
import { announce } from '../announce'
import { scopedTransition } from '../motion'
import { TermName } from '../tip/Tip'
import { AriaSort, nextDirection, SortDirection, sortRows } from './table-model'

export interface ResultColumn {
  name: string
  type: string
}

/** What a table needs from a query result. A derived result (movers, a pivot) can build one. */
export interface TableResult {
  columns: readonly ResultColumn[]
  rows: readonly Readonly<Record<string, unknown>>[]
}

type Row = Readonly<Record<string, unknown>>

/**
 * The list form of a table on a phone (viewport under 720 px): one block per row, for a table whose row opens something.
 * - Line 1: the first column, at most 2 lines. Line 2: the {@link TableListForm.keys} values, each after its short label.
 * - The other columns do not show on a phone. The row target (`onRow`, or a link in the first column) opens their detail.
 * - From 720 px the table is the same as without this prop.
 * @see {@link listCellProps} for a page that draws its own `<table>` on the `.result-table` look.
 */
export interface TableListForm {
  /** Up to 4 column names for line 2, in order. A name that is not a shown column is skipped. */
  keys: readonly string[]
  /** A short label for each key, by column name: "Tools" for `tool_calls`. Default: the column header text. An empty string shows no label. */
  labels?: Readonly<Record<string, string>>
}

/** The most values that line 2 of the list form shows (mobile/MOBILE.md, "Tables" item 1). */
export const LIST_KEYS_MAX = 4

/** A key cell of the list form: its place on line 2 and its label. CSS reads `--list-order` only in the list form, so the desktop table does not change. */
type ListCellProps = { 'data-list-key': ''; 'data-list-label'?: string; style: CSSProperties }

/**
 * The attributes that put a cell on line 2 of the list form (table.css, `.result-table[data-list]`).
 * - `order` is the place on line 2, from 1. `label` is the short label before the value. Omit it for a value that needs no label.
 * - A page with its own `<table>` puts `data-list` on its `.result-table` element and spreads these on its cells. A cell without them does not show in the list form, except the first cell of a row.
 */
export function listCellProps(order: number, label?: string): ListCellProps {
  return {
    'data-list-key': '',
    ...(label ? { 'data-list-label': label } : {}),
    style: { '--list-order': order } as CSSProperties,
  }
}

export interface ResultTableProps {
  result: TableResult
  /** The accessible name of the table and its scroll region. */
  caption: string
  /** The `group` the query ran with: names the `key` column ("Project"). */
  group?: string | null
  /** The `split` the query ran with: names the `key2` column. */
  split?: string | null
  /** Columns to show, in order. Default: all. */
  columns?: readonly string[]
  /** Called on a row click. A link or button in the row still works on its own. */
  onRow?: (row: Row) => void
  /** Rows drawn at first. A "Show all" button draws the rest. */
  limit?: number
  /**
   * Shows the result as the query returned it, for ad-hoc SQL.
   * - Headers are the column names. Values are the returned text: no number, time or ID formats, no chips.
   * - Times stay in the zone of the query (UTC), so the page must say so.
   */
  raw?: boolean
  /**
   * Selects the list form on a phone ({@link TableListForm}). Without it, a phone shows the scroll form: the real table in its own sideways scroll, with 28 px rows.
   * - Use it for a table whose row opens something, with `onRow`.
   */
  list?: TableListForm
}

/** Rows above this count sort without animation: every named row is captured as an image (modern-web-guidance "dynamic-sort", large lists). */
const ANIMATED_ROWS_MAX = 120

const columnLabel = (name: string, group?: string | null, split?: string | null) =>
  name === 'key2' && split ? label('key', split) : label(name, group)
const columnTip = (name: string, group?: string | null, split?: string | null) =>
  glossaryKey(name === 'key' ? group : name === 'key2' ? split : name)

const isEmptyValue = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)

/** Text for an empty cell, by column. Most columns stay blank. An empty project reads {@link projectName} in a `project` column and in the `key` of a project group. */
function emptyCell(name: string, group?: string | null): ReactNode {
  if (name === 'title') return <span className="none">(no prompt)</span>
  if (name === Dimension.Project || (name === 'key' && group === Dimension.Project))
    return <span className="none">{projectName('')}</span>
  if (name === 'key' || name === 'key2' || name === 'agent_type' || label(name) !== name)
    return <span className="none">None</span>
  return null
}

/** The full text of a cell for its `title`: the cell itself cuts long text with an ellipsis. */
function fullText(value: unknown, kind: ColumnKind): string | undefined {
  if (isEmptyValue(value)) return undefined
  if (Array.isArray(value)) return value.map(String).join(', ')
  if (kind === ColumnKind.Time) return String(value)
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/** One cell's content (the old `cell()`, `explorer/public/table.js`). */
function CellContent({
  value,
  name,
  kind,
  group,
  row,
}: {
  value: unknown
  name: string
  kind: ColumnKind
  group?: string | null
  row: Row
}) {
  if (isEmptyValue(value)) return emptyCell(name, group)
  if (isNumericKind(kind)) return formatValue(value, kind)
  if (kind === ColumnKind.Time) return <time dateTime={String(value)}>{formatTime(String(value))}</time>
  if (kind === ColumnKind.Array && Array.isArray(value)) {
    return value.map((item, index) => {
      const text = String(item)
      const url = name === 'pr_refs' || name === 'pr' ? prUrl(text) : null
      return url ? (
        <a key={index} className="chip" href={url} target="_blank" rel="noreferrer noopener">
          {text}
        </a>
      ) : (
        <span key={index} className="chip">
          {text}
        </span>
      )
    })
  }
  const text = String(value)
  if (isSessionColumn(name)) return <TableSessionLink id={text} row={row} />
  const pr = name === 'pr' ? prUrl(text) : null
  if (pr)
    return (
      <a href={pr} target="_blank" rel="noreferrer noopener">
        {text}
      </a>
    )
  if (name === 'cwd') return text.replace(/^\/(home|Users)\/[^/]+/, '~')
  return text
}

/** A cell of a `raw` table. Session links show their titles. Downloads retain the returned ID. */
function RawCell({ value, name, row }: { value: unknown; name: string; row: Row }) {
  if (value === null || value === undefined) return <span className="none">NULL</span>
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (isSessionColumn(name) && text) return <TableSessionLink id={text} row={row} />
  return text
}

/** IDs and paths use the monospace font. */
const isMonoColumn = (name: string) =>
  name !== 'session_id' &&
  name !== 'root_session_id' &&
  (name === 'cwd' || name === 'id' || name.endsWith('_id') || name.endsWith('_uid'))

const cellClass = (name: string, kind: ColumnKind) =>
  isNumericKind(kind) ? 'num' : isMonoColumn(name) ? 'mono' : undefined

/**
 * The content of a sortable `<th>`: one button with the label and a direction icon (modern-web-guidance "sortable-table").
 * - The sort column shows an up or a down arrow. Other columns show a muted icon only on hover or focus (table.css).
 * - The caller puts `aria-sort` on the `<th>`: {@link ariaSort}.
 * - Also used by the Sessions page, which sorts on the server.
 */
export function SortButton({
  text,
  direction,
  onSort,
}: {
  text: string
  direction: SortDirection | null
  onSort: () => void
}) {
  const Icon =
    direction === SortDirection.Ascending
      ? ArrowUpIcon
      : direction === SortDirection.Descending
        ? ArrowDownIcon
        : ArrowDownUpIcon
  return (
    <button type="button" className="sort-button" onClick={onSort}>
      <span className="sort-text">
        {text}
        <Icon aria-hidden className="sort-icon" />
      </span>
    </button>
  )
}

/**
 * The content of a `<th>`: the column name, its help and its sort control.
 * - A name with a glossary entry is a {@link TermName}: hover, focus or click opens the help. A separate icon button then sorts, so both are keyboard stops.
 * - A name without help is the {@link SortButton} itself. With no `onSort`, the name is plain text.
 * - The caller puts `aria-sort` on a sortable `<th>`: {@link ariaSort}.
 */
export function SortHeader({
  text,
  term = null,
  direction = null,
  onSort,
}: {
  text: string
  term?: string | null
  direction?: SortDirection | null
  onSort?: () => void
}) {
  const help = glossaryEntry(term) ? term : null
  if (!help)
    return (
      <div className="th-sort">
        {onSort ? (
          <SortButton text={text} direction={direction} onSort={onSort} />
        ) : (
          <span className="th-text">{text}</span>
        )}
      </div>
    )
  const Icon =
    direction === SortDirection.Ascending
      ? ArrowUpIcon
      : direction === SortDirection.Descending
        ? ArrowDownIcon
        : ArrowDownUpIcon
  return (
    <div className="th-sort th-sort-split">
      <span className="th-text">
        <TermName term={help}>{text}</TermName>
      </span>
      {onSort ? (
        <button type="button" className="sort-icon-button" aria-label={`Sort by ${text}`} onClick={onSort}>
          <Icon aria-hidden className="sort-icon" />
        </button>
      ) : null}
    </div>
  )
}

/** The `aria-sort` of a sortable header: its direction when it is the sort column, else `none`. */
export const ariaSort = (direction: SortDirection | null): AriaSort => direction ?? AriaSort.None

/**
 * A sortable table of a query result (the old `dataTable`, `explorer/public/table.js`).
 * - Sorting follows the sortable-table guide: a button in each `<th scope="col">` ({@link SortHeader}), one status message per sort. Every header has `aria-sort` ({@link AriaSort}).
 * - React moves the keyed `<tr>` nodes, so the scoped transition morphs each row to its new place. Rows carry a name only while a sort runs.
 * - Layout (table.css): one 28 px line per row, text cut at 48 characters with the full text in `title`, an own scroll area with a sticky header and a sticky first column, scroll hints at the edges.
 * - On a phone (under 720 px): the scroll form by default (28 px rows, sideways scroll, the first column stays), or the list form with {@link ResultTableProps.list}.
 */
export function ResultTable({
  result,
  caption,
  group = null,
  split = null,
  columns,
  onRow,
  limit = 500,
  raw = false,
  list,
}: ResultTableProps) {
  const captionId = useId()
  const tableRef = useRef<HTMLTableElement>(null)
  const shownColumns = useMemo(
    () =>
      columns
        ? columns.flatMap((name) => result.columns.filter((column) => column.name === name))
        : [...result.columns],
    [columns, result.columns],
  )
  const kinds = useMemo(() => shownColumns.map(columnKind), [shownColumns])
  const [sort, setSort] = useState<{ column: string; direction: SortDirection } | null>(null)
  const [showAll, setShowAll] = useState(false)

  /** Each row keeps its original index as its React key, so a sort moves the existing `<tr>` nodes. */
  const ordered = useMemo(() => {
    const indexOf = new Map(result.rows.map((row, index) => [row, index]))
    const kind = sort
      ? (kinds[shownColumns.findIndex((column) => column.name === sort.column)] ?? ColumnKind.Text)
      : ColumnKind.Text
    const rows = sort ? sortRows(result.rows, sort.column, kind, sort.direction) : result.rows
    return rows.map((row) => ({ row, index: indexOf.get(row) ?? 0 }))
  }, [result.rows, sort, kinds, shownColumns])

  const visible = showAll ? ordered : ordered.slice(0, limit)
  const headerText = (name: string) => (raw ? name : columnLabel(name, group, split))
  const listKeys = useMemo(() => {
    const keys = new Map<string, ListCellProps>()
    for (const name of list?.keys ?? []) {
      if (keys.size >= LIST_KEYS_MAX) break
      if (!shownColumns.some((column, index) => index > 0 && column.name === name)) continue
      keys.set(
        name,
        listCellProps(keys.size + 1, list?.labels?.[name] ?? (raw ? name : columnLabel(name, group, split))),
      )
    }
    return keys
  }, [list, shownColumns, raw, group, split])

  const sortBy = (name: string, text: string) => {
    const direction = nextDirection(sort?.column === name ? sort.direction : null)
    const table = tableRef.current
    const apply = () => flushSync(() => setSort({ column: name, direction }))
    if (table && visible.length <= ANIMATED_ROWS_MAX) {
      table.setAttribute('data-sorting', '')
      const transition = scopedTransition(table, apply)
      if (transition) void transition.finished.finally(() => table.removeAttribute('data-sorting'))
      else table.removeAttribute('data-sorting')
    } else apply()
    announce(`Sorted by ${text}, ${direction}, ${formatNumber(result.rows.length)} rows`)
  }

  const onRowClick = (row: Row) => (event: MouseEvent<HTMLTableRowElement>) => {
    if (event.target instanceof Element && event.target.closest('a, button')) return
    onRow?.(row)
  }

  return (
    <div className="result-table" {...(list ? { 'data-list': '' } : {})}>
      <div className="result-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table ref={tableRef}>
          <caption id={captionId} className="visually-hidden">
            {caption}
          </caption>
          <thead>
            <tr>
              {shownColumns.map((column, index) => {
                const text = headerText(column.name)
                const tip = raw ? null : columnTip(column.name, group, split)
                const kind = kinds[index] ?? ColumnKind.Text
                const direction = sort?.column === column.name ? sort.direction : null
                return (
                  <th
                    key={column.name}
                    scope="col"
                    className={isNumericKind(kind) ? 'num' : undefined}
                    aria-sort={ariaSort(direction)}
                  >
                    <SortHeader text={text} term={tip} direction={direction} onSort={() => sortBy(column.name, text)} />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map(({ row, index }) => (
              <tr key={index} {...(onRow ? { className: 'click', onClick: onRowClick(row) } : {})}>
                {shownColumns.map((column, columnIndex) => {
                  const kind = kinds[columnIndex] ?? ColumnKind.Text
                  const Cell = columnIndex === 0 ? 'th' : 'td'
                  const value = row[column.name]
                  const numeric = isNumericKind(kind)
                  const content = raw ? (
                    <RawCell value={value} name={column.name} row={row} />
                  ) : (
                    <CellContent value={value} name={column.name} kind={kind} group={group} row={row} />
                  )
                  return (
                    <Cell
                      key={column.name}
                      {...(columnIndex === 0 ? { scope: 'row' } : listKeys.get(column.name))}
                      className={cellClass(column.name, kind)}
                    >
                      {numeric ? (
                        content
                      ) : (
                        <span
                          className="cell-clip"
                          title={isSessionColumn(column.name) ? undefined : fullText(value, kind)}
                        >
                          {content}
                        </span>
                      )}
                    </Cell>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ordered.length > visible.length ? (
        <button type="button" className="text-button" onClick={() => setShowAll(true)}>
          Show all {formatNumber(ordered.length)} rows
        </button>
      ) : null}
    </div>
  )
}

/** "Download CSV" for a result (the old `csvButton`). The file holds every row and column, not only the shown ones. */
export function CsvButton({ result, filename }: { result: TableResult; filename: string }) {
  return (
    <button
      type="button"
      className="text-button csv-button"
      onClick={() => downloadCsv(result.columns, result.rows, filename)}
    >
      <DownloadIcon aria-hidden />
      Download CSV
    </button>
  )
}

export interface ResultStats {
  rows: readonly unknown[]
  truncated?: boolean | undefined
  rowCap?: number | undefined
  elapsedMs?: number | undefined
  rowsRead?: number | null | undefined
}

/** Row count, the cut warning, the run time and the rows read, as items of a flex row (the old `resultMeta`). */
export function ResultMeta({ result, children }: { result: ResultStats; children?: ReactNode }) {
  return (
    <p className="result-meta">
      <span>{formatNumber(result.rows.length)} rows</span>
      {result.truncated && result.rowCap ? <strong>cut at {formatNumber(result.rowCap)} rows</strong> : null}
      {result.elapsedMs !== undefined ? <span>Query time {(result.elapsedMs / 1000).toFixed(2)} s</span> : null}
      {result.rowsRead !== undefined && result.rowsRead !== null ? (
        <span>{formatNumber(result.rowsRead)} rows read</span>
      ) : null}
      {children}
    </p>
  )
}
