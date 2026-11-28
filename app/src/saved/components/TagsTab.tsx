import { Link } from '@tanstack/react-router'
import { ArrowDownIcon, ArrowUpIcon, ListIcon, SearchIcon, XIcon } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import type { TagCount } from '../../../shared/contract'
import { parseTemporal } from '../../ask/tools/values'
import { formatCount } from '../../gallery/format'
import { SessionLink } from '../../data/session-links'
import { armSharedElement, SharedElement } from '../../shell/motion'
import { usePhone } from '../../shell/phone'
import { SortSheet } from '../../shell/table/SortSheet'
import type { TagSession } from '../api'
import { type Loaded, LoadStatus } from '../useLoad'
import { EmptyState, FailedState, LoadingRows, SavedTime } from './States'

const plural = (count: number, one: string, many: string) => `${formatCount(count)} ${count === 1 ? one : many}`

/** Sortable columns of the tag table. */
const TagColumn = {
  Tag: 'tag',
  /** By {@link tagWeight}: sessions, or parts for a tag that marks no session. */
  Sessions: 'sessions',
  Parts: 'parts',
  LastUse: 'last-use',
} as const
type TagColumn = (typeof TagColumn)[keyof typeof TagColumn]

const Direction = {
  Ascending: 'ascending',
  Descending: 'descending',
} as const
type Direction = (typeof Direction)[keyof typeof Direction]

interface TagSort {
  column: TagColumn
  direction: Direction
}

/** Most used first. */
const DEFAULT_SORT: TagSort = { column: TagColumn.Sessions, direction: Direction.Descending }

/** A first click on a text column sorts A to Z; on a number or time column, largest or newest first. */
const FIRST_DIRECTION: Record<TagColumn, Direction> = {
  [TagColumn.Tag]: Direction.Ascending,
  [TagColumn.Sessions]: Direction.Descending,
  [TagColumn.Parts]: Direction.Descending,
  [TagColumn.LastUse]: Direction.Descending,
}

/** Use count of a tag: its sessions, or its parts when it marks no session. */
const tagWeight = (tag: TagCount) => (tag.sessions > 0 ? tag.sessions : tag.parts)

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

interface TagRow extends TagCount {
  /** Newest `taggedAt` of the tag, in epoch ms. `null` while the tag sessions load, or when none has a time. */
  lastUse: number | null
  lastUseText: string | null
}

const SORT_VALUE: Record<Exclude<TagColumn, typeof TagColumn.Tag>, (row: TagRow) => number> = {
  [TagColumn.Sessions]: tagWeight,
  [TagColumn.Parts]: (row) => row.parts,
  [TagColumn.LastUse]: (row) => row.lastUse ?? Number.NEGATIVE_INFINITY,
}

function sortTags(rows: TagRow[], sort: TagSort): TagRow[] {
  const factor = sort.direction === Direction.Ascending ? 1 : -1
  const byName = (a: TagRow, b: TagRow) => collator.compare(a.tag, b.tag)
  if (sort.column === TagColumn.Tag) return [...rows].sort((a, b) => factor * byName(a, b))
  const value = SORT_VALUE[sort.column]
  return [...rows].sort((a, b) => factor * (value(a) - value(b)) || byName(a, b))
}

/** Newest tag time per tag, from the tag sessions. */
function lastUses(sessions: Loaded<TagSession[]>): Map<string, { ms: number; text: string }> {
  const result = new Map<string, { ms: number; text: string }>()
  if (sessions.status !== LoadStatus.Ready) return result
  for (const session of sessions.data) {
    const ms = parseTemporal(session.taggedAt)?.getTime()
    if (ms === undefined) continue
    const current = result.get(session.tag)
    if (!current || ms > current.ms) result.set(session.tag, { ms, text: session.taggedAt })
  }
  return result
}

function SessionRows({ sessions }: { sessions: TagSession[] }) {
  if (sessions.length === 0)
    return <p className="px-3 py-2 text-md text-muted-foreground">No session has this tag now.</p>
  return (
    <ul className="divide-y">
      {sessions.map((session) => {
        return (
          <li key={session.sessionId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
            <SessionLink
              sessionId={session.sessionId}
              title={session.title}
              className="min-w-0 flex-1 truncate text-md font-medium hover:underline hover:decoration-muted-foreground/50 hover:underline-offset-3"
            />
            <span className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
              <span className="font-mono [font-variant-ligatures:none]" title={session.sessionId}>
                {session.sessionId.slice(0, 8)}
              </span>
              <span>
                {session.parts === 0 ? 'Whole session' : plural(session.parts, 'tagged part', 'tagged parts')}
              </span>
              <SavedTime value={session.taggedAt} />
            </span>
          </li>
        )
      })}
    </ul>
  )
}

interface TagSessionsProps {
  tag: string
  count: TagCount | undefined
  sessions: Loaded<TagSession[]>
  onClose: () => void
  onRetry: () => void
}

/**
 * The sessions of the selected tag, below the table.
 * "List in Sessions" opens `/sessions?tag=`; the tag heading morphs into the header of that list (`armSharedElement`, spec "Motion rule").
 */
function TagSessions({ tag, count, sessions, onClose, onRetry }: TagSessionsProps) {
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const own = useMemo(
    () => (sessions.status === LoadStatus.Ready ? sessions.data.filter((session) => session.tag === tag) : []),
    [sessions, tag],
  )
  return (
    <section
      aria-labelledby={headingId}
      className="saved-tag-sessions overflow-hidden rounded-md border bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
        <h2
          id={headingId}
          ref={headingRef}
          className="min-w-0 truncate font-mono text-md font-semibold [font-variant-ligatures:none]"
        >
          {tag}
        </h2>
        {count ? (
          <span className="flex gap-3 text-xs text-muted-foreground tabular-nums">
            <span>{plural(count.sessions, 'session', 'sessions')}</span>
            <span>{plural(count.parts, 'part', 'parts')}</span>
          </span>
        ) : null}
        <Link
          to="/sessions"
          search={{ tag }}
          onClick={() => armSharedElement(SharedElement.Tag, tag, headingRef.current)}
          className="ms-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ListIcon aria-hidden className="size-3.5" />
          List in Sessions
        </Link>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <XIcon aria-hidden className="size-3.5" />
          Close<span className="sr-only"> the sessions of {tag}</span>
        </button>
      </div>
      {sessions.status === LoadStatus.Loading ? (
        <div className="p-3">
          <LoadingRows label="Loading the sessions." rows={2} className="h-7" />
        </div>
      ) : sessions.status === LoadStatus.Failed ? (
        <div className="p-3">
          <FailedState what="sessions" message={sessions.error} onRetry={onRetry} />
        </div>
      ) : (
        <SessionRows sessions={own} />
      )}
    </section>
  )
}

interface SortHeaderProps {
  column: TagColumn
  label: string
  sort: TagSort
  numeric?: boolean
  onSort: (column: TagColumn) => void
}

/** A sortable column header (modern-web-guidance "sortable-table"): a button in the `th`, `aria-sort` only on the sorted column. */
function SortHeader({ column, label, sort, numeric = false, onSort }: SortHeaderProps) {
  const active = sort.column === column
  const Arrow = sort.direction === Direction.Ascending ? ArrowUpIcon : ArrowDownIcon
  return (
    <th scope="col" aria-sort={active ? sort.direction : undefined} className="p-0 font-medium">
      <button
        type="button"
        onClick={() => onSort(column)}
        className={`flex h-7 w-full items-center gap-1 px-3 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${numeric ? 'justify-end' : ''}`}
      >
        {label}
        {active ? <Arrow aria-hidden className="size-3.5" /> : null}
      </button>
    </th>
  )
}

/** Column names in the phone sort sheet and on the "Sort" button. The table headers use the same words. */
const COLUMN_LABEL: Record<TagColumn, string> = {
  [TagColumn.Tag]: 'Tag',
  [TagColumn.Sessions]: 'Sessions',
  [TagColumn.Parts]: 'Parts',
  [TagColumn.LastUse]: 'Last use',
}

/** The words for each direction of a column: a text column sorts A to Z, a count by size, a time by age. */
const DIRECTION_LABEL: Record<TagColumn, Record<Direction, string>> = {
  [TagColumn.Tag]: { [Direction.Ascending]: 'A to Z', [Direction.Descending]: 'Z to A' },
  [TagColumn.Sessions]: { [Direction.Ascending]: 'Fewest first', [Direction.Descending]: 'Most first' },
  [TagColumn.Parts]: { [Direction.Ascending]: 'Fewest first', [Direction.Descending]: 'Most first' },
  [TagColumn.LastUse]: { [Direction.Ascending]: 'Oldest first', [Direction.Descending]: 'Newest first' },
}

/** The phone sort control of the tag list: the shared {@link SortSheet}. A new key starts at its first direction, as a header click does. */
function TagSortButton({ sort, onSort }: { sort: TagSort; onSort: (sort: TagSort) => void }) {
  return (
    <SortSheet
      title="Sort tags"
      summary={`Sort: ${COLUMN_LABEL[sort.column]}, ${DIRECTION_LABEL[sort.column][sort.direction].toLocaleLowerCase()}`}
      buttonClassName="saved-sort-button"
      keys={Object.values(TagColumn).map((column) => ({ value: column, label: COLUMN_LABEL[column] }))}
      activeKey={sort.column}
      directions={[Direction.Descending, Direction.Ascending].map((direction) => ({
        value: direction,
        label: DIRECTION_LABEL[sort.column][direction],
      }))}
      activeDirection={sort.direction}
      onKey={(column) => onSort(sort.column === column ? sort : { column, direction: FIRST_DIRECTION[column] })}
      onDirection={(direction) => onSort({ column: sort.column, direction })}
    />
  )
}

interface TagListProps {
  rows: TagRow[]
  sessions: Loaded<TagSession[]>
  selected: string | undefined
  labelledBy: string
  onSelect: (tag: string) => void
}

/**
 * The phone form of the tag table (mobile/MOBILE.md "List form"): line 1 is the tag, line 2 the sessions, parts and last use with short labels.
 * - The whole row is one toggle button (`aria-pressed`), as the tag cell button is on the desktop. A tap shows or hides the sessions of the tag.
 */
function TagList({ rows, sessions, selected, labelledBy, onSelect }: TagListProps) {
  return (
    <ul aria-labelledby={labelledBy} className="saved-tag-list rounded-md border bg-card">
      {rows.map((tag) => {
        const pressed = tag.tag === selected
        return (
          <li key={tag.tag}>
            <button type="button" aria-pressed={pressed} onClick={() => onSelect(tag.tag)} className="saved-tag-row">
              <span className="saved-tag-name">{tag.tag}</span>
              <span className="saved-tag-facts">
                <span>
                  <span className="saved-tag-label">Sessions</span> {formatCount(tag.sessions)}
                </span>
                <span>
                  <span className="saved-tag-label">Parts</span> {formatCount(tag.parts)}
                </span>
                <span>
                  <span className="saved-tag-label">Last use</span>{' '}
                  {tag.lastUseText ? (
                    <SavedTime value={tag.lastUseText} />
                  ) : sessions.status === LoadStatus.Failed ? (
                    'Not loaded'
                  ) : (
                    '–'
                  )}
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

interface TagTableProps {
  tags: TagCount[]
  sessions: Loaded<TagSession[]>
  selected: string | undefined
  query: string
  onSelect: (tag: string) => void
  onQueryChange: (query: string) => void
}

/**
 * The tag table with its search box: tag, sessions, parts and last use. Default order: most used first.
 * <agent>
 * - Not the shared `shell/table` ResultTable: its `onRow` is a mouse-only row click, and a tag must open its sessions from the keyboard too. The tag cell holds that button.
 * - On a phone ({@link usePhone}) it renders {@link TagList} and {@link TagSortButton} in place of the table and its sort headers. Both forms share `shown` and `sort`.
 * </agent>
 */
function TagTable({ tags, sessions, selected, query, onSelect, onQueryChange }: TagTableProps) {
  const phone = usePhone()
  const [text, setText] = useState(query)
  const [sort, setSort] = useState<TagSort>(DEFAULT_SORT)
  const searchRef = useRef<HTMLInputElement>(null)
  const uses = useMemo(() => lastUses(sessions), [sessions])
  const shown = useMemo(() => {
    const needle = text.trim().toLocaleLowerCase()
    const rows = tags
      .filter((tag) => tag.tag.toLocaleLowerCase().includes(needle))
      .map((tag): TagRow => ({
        ...tag,
        lastUse: uses.get(tag.tag)?.ms ?? null,
        lastUseText: uses.get(tag.tag)?.text ?? null,
      }))
    return sortTags(rows, sort)
  }, [tags, text, sort, uses])

  const changeQuery = (next: string) => {
    setText(next)
    onQueryChange(next)
  }
  const onSort = (column: TagColumn) =>
    setSort((current) =>
      current.column === column
        ? { column, direction: current.direction === Direction.Ascending ? Direction.Descending : Direction.Ascending }
        : { column, direction: FIRST_DIRECTION[column] },
    )
  const clear = () => {
    changeQuery('')
    searchRef.current?.focus()
  }

  const searchId = useId()
  const captionId = useId()
  const filtering = text.trim().length > 0
  const summary = filtering
    ? `${formatCount(shown.length)} of ${plural(tags.length, 'tag', 'tags')}`
    : plural(tags.length, 'tag', 'tags')

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="saved-tag-search relative w-72 max-w-full">
          <label htmlFor={searchId} className="sr-only">
            Search tags
          </label>
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            value={text}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder="Search tags"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="h-7 w-full rounded-md border bg-card ps-7 pe-2 font-mono text-md [font-variant-ligatures:none] placeholder:font-sans placeholder:text-muted-foreground"
          />
        </div>
        <p id={captionId} role="status" className="text-sm text-muted-foreground tabular-nums">
          {summary}
        </p>
        {phone ? <TagSortButton sort={sort} onSort={setSort} /> : null}
      </div>
      {shown.length === 0 ? (
        <p className="text-md text-muted-foreground">
          No tag matches{' '}
          <span className="font-mono text-foreground [font-variant-ligatures:none]">“{text.trim()}”</span>.{' '}
          <button type="button" onClick={clear} className="font-medium text-foreground underline underline-offset-3">
            Clear the search
          </button>
        </p>
      ) : phone ? (
        <TagList rows={shown} sessions={sessions} selected={selected} labelledBy={captionId} onSelect={onSelect} />
      ) : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table aria-labelledby={captionId} className="saved-tag-table w-full border-collapse text-md tabular-nums">
            <thead className="border-b bg-muted">
              <tr className="text-start">
                <SortHeader column={TagColumn.Tag} label="Tag" sort={sort} onSort={onSort} />
                <SortHeader column={TagColumn.Sessions} label="Sessions" sort={sort} numeric onSort={onSort} />
                <SortHeader column={TagColumn.Parts} label="Parts" sort={sort} numeric onSort={onSort} />
                <SortHeader column={TagColumn.LastUse} label="Last use" sort={sort} numeric onSort={onSort} />
              </tr>
            </thead>
            <tbody>
              {shown.map((tag) => {
                const pressed = tag.tag === selected
                return (
                  <tr
                    key={tag.tag}
                    className={`border-b last:border-b-0 ${pressed ? 'bg-accent-wash' : 'hover:bg-muted'}`}
                  >
                    <td className="p-0">
                      <button
                        type="button"
                        aria-pressed={pressed}
                        onClick={() => onSelect(tag.tag)}
                        title={pressed ? 'Hide the sessions' : 'Show the sessions'}
                        className="flex h-7 w-full items-center px-3 text-start font-mono [font-variant-ligatures:none] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                      >
                        <span className="truncate">{tag.tag}</span>
                      </button>
                    </td>
                    <td className="px-3 text-end">{formatCount(tag.sessions)}</td>
                    <td className="px-3 text-end">{formatCount(tag.parts)}</td>
                    <td className="px-3 text-end whitespace-nowrap text-muted-foreground">
                      {tag.lastUseText ? (
                        <SavedTime value={tag.lastUseText} />
                      ) : sessions.status === LoadStatus.Failed ? (
                        'Not loaded'
                      ) : (
                        '–'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

interface TagsTabProps {
  tags: Loaded<TagCount[]>
  /** Loads when the Tags tab opens: the last-use column and the sessions of a selected tag read it. */
  sessions: Loaded<TagSession[]>
  /** The selected tag, from `?tag=`. */
  openTag: string | undefined
  /** The tag search text, from `?tq=`. Read once at mount; the tab keeps its own state after that. */
  query: string
  demo: boolean
  onToggle: (tag: string) => void
  onQueryChange: (query: string) => void
  onRetryTags: () => void
  onRetrySessions: () => void
}

/** The Tags tab: a sortable table of every tag from `tag_items`, with a search box. The selected tag's sessions show below the table. */
export function TagsTab({
  tags,
  sessions,
  openTag,
  query,
  demo,
  onToggle,
  onQueryChange,
  onRetryTags,
  onRetrySessions,
}: TagsTabProps) {
  if (tags.status === LoadStatus.Loading) return <LoadingRows label="Loading the tags." className="h-7" />
  if (tags.status === LoadStatus.Failed) return <FailedState what="tags" message={tags.error} onRetry={onRetryTags} />
  if (tags.data.length === 0) {
    return (
      <EmptyState showDemoLink={!demo}>
        No tags. Ask adds tags with the <code>tag_items</code> tool.
      </EmptyState>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <TagTable
        tags={tags.data}
        sessions={sessions}
        selected={openTag}
        query={query}
        onSelect={onToggle}
        onQueryChange={onQueryChange}
      />
      {openTag !== undefined ? (
        <TagSessions
          key={openTag}
          tag={openTag}
          count={tags.data.find((tag) => tag.tag === openTag)}
          sessions={sessions}
          onClose={() => onToggle(openTag)}
          onRetry={onRetrySessions}
        />
      ) : null}
    </div>
  )
}
