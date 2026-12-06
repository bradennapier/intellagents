import '../../shell/table/table.css'
import '../../shell/results/results.css'
import './sessions.css'
import { getRouteApi, Link } from '@tanstack/react-router'
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, SearchIcon } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { type QueryResult, useGlobalFilters, useSavedQuery } from '../../data/client'
import {
  formatAgo,
  formatCompact,
  formatNumber,
  formatRate,
  formatSeconds,
  formatTime,
  toNumber,
} from '../../data/format'
import { type ProjectLinkSettings, useProjectSettings } from '../../data/project-links'
import { type SessionCard, useSessionCardGroups, useSessionCards } from '../../data/session-cards'
import { AgentCardHost } from '../../shell/agents/AgentLine'
import { announce } from '../../shell/announce'
import { FilterOrigin } from '../../shell/filters'
import { scopedTransition, SharedElement, useSharedElement } from '../../shell/motion'
import { ariaSort, SortHeader } from '../../shell/table/ResultTable'
import { SortSheet } from '../../shell/table/SortSheet'
import { SortDirection } from '../../shell/table/table-model'
import { IgnoresNote, ViewHeader } from '../../shell/View'
import { SessionGrouping } from './search'
import {
  CardState,
  descriptionText,
  plainClick,
  SessionDescription,
  SessionFooter,
  SessionResult,
  type SessionRow,
  sessionTitle,
} from './SessionResult'
import {
  autoOpenIds,
  childNest,
  DEFAULT_SORT,
  type GroupNest,
  type GroupNode,
  groupMembers,
  groupOpenPatch,
  groupTree,
  isGroupResult,
  isSessionSort,
  listFitCss,
  listFitSteps,
  matchNote,
  openGroups,
  railLayers,
  rangeNote,
  rangeParams,
  sessionGrouping,
  SessionSort,
  SessionsQuery,
  SORT_TEXT,
  sortAnnouncement,
  sortOrderText,
  cachedShare,
  type StatColumn,
  statColumns,
  StatFormat,
} from './sessions-model'

const sessionsRoute = getRouteApi('/sessions')

/** Rows animate on a sort only up to this count (modern-web-guidance "dynamic-sort": skip it for large lists). The page holds 100. */
const ANIMATED_ROWS_MAX = 120

/** The rows whose description renders its Markdown at once: more than a 1440 px window shows. The others wait until they come near the screen. */
const EAGER_ROWS = 12

/** Rows of plain blocks while the first page loads: the height of a loaded row, so nothing moves when the rows arrive. */
const LOADING_ROWS = 8

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number => toNumber(value) ?? 0

/** The dash of a value that does not exist (a cached share with no input). */
const NO_VALUE = '—'

/** The value of a stat column in a row. Cached % comes from the three input-side token counts ({@link cachedShare}). */
const statValue = (column: StatColumn, row: SessionRow): unknown =>
  column.format === StatFormat.Rate
    ? cachedShare(num(row.input_tokens), num(row.cache_read_tokens), num(row.cache_write_tokens))
    : row[column.key]

/** A stat value as the column shows it. */
function statText(column: StatColumn, value: unknown): string {
  if (column.format === StatFormat.Rate) return typeof value === 'number' ? formatRate(value) : NO_VALUE
  if (column.format === StatFormat.Ago) return formatAgo(text(value))
  if (column.format === StatFormat.Seconds) return formatSeconds(num(value))
  if (column.format === StatFormat.Tokens) return formatCompact(num(value))
  return formatNumber(num(value))
}

/** The attributes of a stat cell: `data-stat` (the column key), `data-label` (the phone label), `data-drop` (the step at which a narrow list drops it), the width, and `data-active` (the sort column never drops). */
const statAttrs = (column: StatColumn, sort: SessionSort) => ({
  'data-stat': column.key,
  'data-label': column.short,
  'data-drop': String(column.drop),
  style: { '--results-stat-w': column.width } as CSSProperties,
  ...(column.key === sort ? { 'data-active': '' } : {}),
})

interface RowProps {
  row: SessionRow
  columns: readonly StatColumn[]
  sort: SessionSort
  card: SessionCard | undefined
  cardState: CardState
  settings: ProjectLinkSettings
  showOrigin: boolean
  showFlags: boolean
  /** Render the description's Markdown at once: the first rows of a page ({@link EAGER_ROWS}). */
  eager: boolean
  /** The place of a child session in its group. Absent for a list row. */
  nest?: GroupNest
  /** The id of the `<tbody>`, for the `aria-controls` of the parent's {@link GroupToggle}. */
  id?: string
  /** Items at the start of the tag line ({@link SessionResult} `lead`). */
  lead?: ReactNode
  /** The ids of the elements that the row header's name adds after the title: the totals note and the match mark of a grouped row. Space-joined. */
  labelIds?: string
}

/**
 * The attributes of the `<tbody>` of a child session: its depth for the indent, `data-last`, and the custom properties of its tree guide (sessions.css `tbody.sl-member`).
 * - `--sl-levels` is the same on every row of a group, so the group has one indent step.
 */
const nestAttrs = (nest: GroupNest | undefined) =>
  nest
    ? {
        'data-depth': String(nest.depth),
        ...(nest.last ? { 'data-last': '' } : {}),
        style: {
          '--sl-depth': nest.depth,
          '--sl-levels': Math.max(1, nest.levels),
          '--sl-rails': railLayers(nest),
        } as CSSProperties,
      }
    : {}

/**
 * One session as its own `<tbody>` with up to 3 zones (spec v04): the header row (the result cell as the row header, then the stat cells), the description row when the session has a snippet, and the footer row ({@link SessionFooter}). Both last rows are one cell across every column.
 * - A mouse click on the description zone clicks the title link, so it opens the session as the header does; the title stays the only link for the keyboard.
 * - On a phone the stat cells hide and `.results-phone-stats`, a second `<dl>` in the row header, shows the same values with labels (spec v01 section 4).
 * - The row header takes its name from the title link alone (`aria-labelledby`), so a screen reader says the title, not the whole cell, before each stat.
 */
function SessionListRow({
  row,
  columns,
  sort,
  card,
  cardState,
  settings,
  showOrigin,
  showFlags,
  eager,
  nest,
  id,
  lead,
  labelIds,
}: RowProps) {
  const titleId = useId()
  const hasDescription = descriptionText(row, card) !== ''
  return (
    <tbody id={id} className={nest ? 'results-item sl-member' : 'results-item'} {...nestAttrs(nest)}>
      <tr className="results-body">
        <th scope="row" className="results-main" aria-labelledby={labelIds ? `${titleId} ${labelIds}` : titleId}>
          <SessionResult
            row={row}
            card={card}
            cardState={cardState}
            settings={settings}
            showOrigin={showOrigin}
            showFlags={showFlags}
            titleId={titleId}
            lead={lead}
          />
          <dl className="results-phone-stats">
            {columns.map((column) => (
              <div key={column.key} {...statAttrs(column, sort)}>
                <dt>{column.text}</dt>
                <dd
                  {...(column.key === SessionSort.ToolErrors && num(row[column.key]) > 0 ? { 'data-error': '' } : {})}
                >
                  {statText(column, statValue(column, row))}
                </dd>
              </div>
            ))}
          </dl>
        </th>
        {columns.map((column) => {
          const value = statValue(column, row)
          const error = column.key === SessionSort.ToolErrors && num(value) > 0
          const zero = column.format !== StatFormat.Ago && (value === null || num(value) === 0)
          return (
            <td
              key={column.key}
              className="results-stat"
              {...statAttrs(column, sort)}
              {...(error ? { 'data-error': '' } : {})}
              {...(zero ? { 'data-zero': '' } : {})}
            >
              <span className="session-metric-label" aria-hidden="true">
                {column.text}
              </span>
              {column.format === StatFormat.Ago ? (
                <time dateTime={text(value)} title={formatTime(text(value))}>
                  {statText(column, value)}
                </time>
              ) : (
                statText(column, value)
              )}
            </td>
          )
        })}
      </tr>
      {hasDescription ? (
        <tr
          className="sl-desc"
          onClick={(event) => {
            if (!plainClick(event) || (event.target instanceof Element && event.target.closest('a, button'))) return
            if (window.getSelection()?.toString()) return
            document.getElementById(titleId)?.click()
          }}
        >
          <td colSpan={columns.length + 1}>
            <SessionDescription row={row} card={card} eager={eager} />
          </td>
        </tr>
      ) : null}
      <tr className="results-foot">
        <td colSpan={columns.length + 1}>
          <SessionFooter row={row} card={card} cardState={cardState} settings={settings} />
        </td>
      </tr>
    </tbody>
  )
}

/** The `id` of the `<tbody>` of a child session in a group. */
const memberRowId = (sessionId: string) => `sl-member-${sessionId}`

/** "2 child sessions". */
const childText = (count: number) => `${formatNumber(count)} ${count === 1 ? 'child session' : 'child sessions'}`

/**
 * The control of a session with child sessions in the grouped list (owner, REQUEST.md follow-ups 14 and 17), at the start of its tag line: a disclosure button and the note that the row shows totals.
 * - The button names the count of child sessions under this session, all levels. `aria-controls` names the rows of the direct child sessions while they show (modern-web-guidance "accordion").
 * - The row's stat cells hold the totals of this session and its child sessions ({@link groupTotals}), so the note says that they include the child sessions. The row header names the note too (`noteId`), so a screen reader hears it before the stats.
 * - The note is plain words, with no symbol: the owner did not know the Σ (sum) icon of the earlier "Totals of N sessions" note.
 */
function GroupToggle({
  node,
  open,
  title,
  noteId,
  onToggle,
}: {
  node: GroupNode
  open: boolean
  title: string
  noteId: string
  onToggle: () => void
}) {
  const below = node.size - 1
  return (
    <>
      <button
        type="button"
        className="sr-group-toggle"
        aria-expanded={open}
        {...(open
          ? { 'aria-controls': node.children.map((child) => memberRowId(text(child.row.session_id))).join(' ') }
          : {})}
        aria-label={`${open ? 'Hide' : 'Show'} the ${childText(below)} of ${title}`}
        onClick={onToggle}
      >
        <ChevronRightIcon aria-hidden />
        {childText(below)}
      </button>
      <span id={noteId} className="sr-group-note">
        The numbers in this row include {below === 1 ? 'the child session' : `all ${childText(below)}`}
      </span>
    </>
  )
}

interface GroupRowsProps extends Omit<
  RowProps,
  'row' | 'card' | 'cardState' | 'settings' | 'nest' | 'id' | 'lead' | 'labelIds'
> {
  node: GroupNode
  /** The place of this session in its group. Absent for the head. */
  nest?: GroupNest
  /** The head of the group: its size and its levels. */
  head: GroupNode
  /** The cards of the page: the list rows and their child sessions. */
  cards: ReadonlyMap<string, SessionCard> | undefined
  /** True while the cards of the child sessions load. */
  membersPending: boolean
  settingsFor: (project: string) => ProjectLinkSettings
  /** The sessions that show their child sessions ({@link openGroups}). */
  opened: ReadonlySet<string>
  onToggle: (sessionId: string, open: boolean) => void
  /** The mark of a session that passes the search or the ranges itself ({@link matchNote}). Absent when neither narrows the list. */
  match?: string
}

/**
 * One session of the grouped list and, while it is open, its child sessions under it, each one level deeper, as their own `<tbody>` (a table cannot nest row groups).
 * - A child session with child sessions of its own has its own {@link GroupToggle}.
 * - While a search or a range narrows the list, each session of a group of 2 or more that matches itself gets the match mark, so the reader sees why the group is in the list.
 * - Each child session carries its {@link GroupNest}: sessions.css indents it and draws the tree guide from its parent.
 */
function GroupRows({
  node,
  nest,
  head,
  cards,
  membersPending,
  settingsFor,
  opened,
  onToggle,
  match,
  ...rest
}: GroupRowsProps) {
  const id = text(node.row.session_id)
  const open = opened.has(id)
  const card = cards?.get(id)
  const noteId = useId()
  const markId = useId()
  const parent = node.children.length > 0
  const marked = match !== undefined && head.size > 1 && node.matched
  const labelIds = [parent ? noteId : '', marked ? markId : ''].filter(Boolean).join(' ')
  return (
    <>
      <SessionListRow
        {...rest}
        row={node.row}
        card={card}
        cardState={!card && nest && membersPending ? CardState.Pending : CardState.Ready}
        settings={settingsFor(text(node.row.project))}
        {...(nest ? { nest, id: memberRowId(id) } : {})}
        {...(labelIds ? { labelIds } : {})}
        lead={
          parent || marked ? (
            <>
              {parent ? (
                <GroupToggle
                  node={node}
                  open={open}
                  title={sessionTitle(node.row)}
                  noteId={noteId}
                  onToggle={() => onToggle(id, !open)}
                />
              ) : null}
              {marked ? (
                <span id={markId} className="sr-group-match">
                  <SearchIcon aria-hidden />
                  {match}
                </span>
              ) : null}
            </>
          ) : undefined
        }
      />
      {open
        ? node.children.map((child, index) => (
            <GroupRows
              key={text(child.row.session_id)}
              {...rest}
              node={child}
              nest={childNest(nest, head.levels, index, node.children.length)}
              head={head}
              cards={cards}
              membersPending={membersPending}
              settingsFor={settingsFor}
              opened={opened}
              onToggle={onToggle}
              {...(match !== undefined ? { match } : {})}
              eager={false}
            />
          ))
        : null}
    </>
  )
}

/** The choices of the grouping select. */
const GROUPING_OPTIONS: readonly { value: SessionGrouping; label: string }[] = [
  { value: SessionGrouping.Flat, label: 'None' },
  { value: SessionGrouping.Parent, label: 'Parent session' },
]

const isSessionGrouping = (value: unknown): value is SessionGrouping =>
  GROUPING_OPTIONS.some((option) => option.value === value)

/**
 * The grouping select. The page renders it twice, and sessions.css shows one: in the tool line from 720 px (`sl-grouping-bar`), and under the phone "Sort" button below 720 px (`sl-grouping-phone`), so the sticky tool line of a phone keeps one row.
 */
function GroupingSelect({
  value,
  onChange,
  className,
}: {
  value: SessionGrouping
  onChange: (next: SessionGrouping) => void
  className: string
}) {
  return (
    <label className={`results-sort sl-grouping ${className}`}>
      <span>Grouping</span>
      <select
        className="menu-select"
        value={value}
        onChange={(event) => (isSessionGrouping(event.target.value) ? onChange(event.target.value) : undefined)}
      >
        {GROUPING_OPTIONS.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * The phone sort control: the header row does not show on a phone, so the shared {@link SortSheet} sorts. From 720 px sessions.css hides its button.
 * - A new key starts at the largest (newest) first, as a header click does.
 */
function SessionSortSheet({
  sort,
  ascending,
  onSort,
}: {
  sort: SessionSort
  ascending: boolean
  onSort: (key: SessionSort, asc: boolean) => void
}) {
  return (
    <SortSheet
      title="Sort sessions"
      summary={`Sort: ${SORT_TEXT[sort]}, ${sortOrderText(sort, ascending)}`}
      buttonClassName="sessions-sort-button"
      keys={SORT_KEYS}
      activeKey={sort}
      directions={[false, true].map((asc) => ({
        value: asc,
        label: sortOrderText(sort, asc).replace(/^./, (first) => first.toUpperCase()),
      }))}
      activeDirection={ascending}
      onKey={(key) => onSort(key, false)}
      onDirection={(asc) => onSort(sort, asc)}
    />
  )
}

/** Every sort key of the query, in the order of the sort select and the sheet. */
const SORT_KEYS = Object.values(SessionSort).map((key) => ({ value: key, label: SORT_TEXT[key] }))

/** The labels of the footer cells, for the loading placeholders. */
const FOOT_LABELS = ['Project', 'Branch', 'Host', 'Tickets', 'Pull requests', 'Tags'] as const

/** One session of plain blocks, the height of a loaded session (body and footer). Hidden from assistive technology: the status line says that the page loads. */
function LoadingRow({ columns, sort }: { columns: readonly StatColumn[]; sort: SessionSort }) {
  return (
    <tbody className="results-item sl-loading" aria-hidden="true">
      <tr className="results-body">
        <th className="results-main">
          <div className="session-result">
            <span className="sr-title-line">
              <span className="results-block" />
            </span>
            <div className="agent-line" data-pending="" />
          </div>
        </th>
        {columns.map((column) => (
          <td key={column.key} className="results-stat" {...statAttrs(column, sort)}>
            <span className="results-block results-block-stat" />
          </td>
        ))}
      </tr>
      <tr className="results-foot">
        <td colSpan={columns.length + 1}>
          <dl className="results-props sr-props">
            {FOOT_LABELS.map((label) => (
              <div key={label} className="results-prop">
                <dt>{label}</dt>
                <dd>
                  <span className="sr-placeholder" />
                </dd>
              </div>
            ))}
          </dl>
        </td>
      </tr>
    </tbody>
  )
}

/** The `p.<param>` search of `/query/sessions_list` for the same text search and range: the full leaderboard with every column. The global filters stay in the URL. */
function tableSearch(params: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).flatMap(([key, value]) =>
      key === 'sort' || key === 'asc' || value === '' || value === undefined || value === 0
        ? []
        : [[`p.${key}`, String(value)]],
    ),
  )
}

/**
 * The Sessions list as result rows (spec U20 sessions; the old `pageSessions`, `explorer/public/pages.js:158`).
 * - Server sort and paging through `sessions_list.sql`, with `?tag=` `sessions_by_tag.sql`, or, unless `?group=flat`, `sessions_groups.sql` (`@sort`, `@paged 100`). The URL holds sort, order, page, search, `tag`, the range params, the grouping and the open groups (`open`, `closed`).
 * - Grouped (owner, REQUEST.md follow-ups 14 and 17): one row per group of sessions linked by "started by" or "continued from", with the totals of its sessions. Sort, filters, count and paging work on the groups. A match below the first session of a group opens the group by itself ({@link autoOpenIds}).
 * - A `<table>` with a rich row header ({@link SessionResult}) and stat columns, so a screen reader hears the title, then each stat with its column name (modern-web-guidance "responsive-table", "sortable-table", "card").
 * - The rows render at once from the list query. The cards (`useSessionCards`, one call per page) fill the agent line, the snippet and the chips into reserved space.
 * - New rows replace the old ones inside a view transition scoped to the table, so a sort moves rows to their places (modern-web-guidance "scoped-component-transitions").
 * - The page scrolls and the header sticks under the top bar. Back from a session: the rows come from the query cache in the first render, so the router restores the page scroll, and focus returns to the row's title.
 * - From 720 px the header holds the sort select, the direction button and the column sort buttons. On a phone the header row does not show and {@link SessionSortSheet} sorts.
 * - The pager shows only when the count is known and there is more than one page.
 */
export function SessionsPage() {
  const search = sessionsRoute.useSearch()
  const navigate = sessionsRoute.useNavigate()
  const sort = isSessionSort(search.sort) ? search.sort : DEFAULT_SORT
  const ascending = search.asc === 1
  const page = search.page ?? 0
  const tagStyle = useSharedElement(SharedElement.Tag, search.tag)
  const captionId = useId()
  const tableRef = useRef<HTMLTableElement>(null)
  const [draft, setDraft] = useState(search.search ?? '')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const tag = search.tag
  const grouping = sessionGrouping(search)
  const grouped = grouping === SessionGrouping.Parent
  const origin = useGlobalFilters().origin ?? FilterOrigin.Interactive
  /** The origin chip shows only when the list mixes origins: the "all origins" filter, or a tag (every origin). */
  const showOrigin = Boolean(tag) || origin === FilterOrigin.All
  const params = useMemo(
    () => ({ search: search.search ?? '', sort, asc: ascending ? 1 : 0, ...(tag ? { tag } : rangeParams(search)) }),
    [search, tag, sort, ascending],
  )
  /** The mark of a grouped session that matches the search or the ranges. It goes with the rows on the screen, so the old rows keep their marks while a new search loads. */
  const match = grouped ? matchNote(search) : undefined
  const result = useSavedQuery(tag ? SessionsQuery.ByTag : grouped ? SessionsQuery.Groups : SessionsQuery.List, {
    params,
    page,
  })
  /**
   * The list rows and their cards on the screen. Spec v04: a page shows its rows only when the list rows AND their cards are there, so a row never grows after it shows.
   * - Until then the placeholders stay (first load), or the old rows stay (a sort, a page change, a search).
   */
  const incoming = result.data && !result.isPlaceholderData ? result.data : undefined
  const incomingIds = useMemo(() => (incoming?.rows ?? []).map((row) => text(row.session_id)), [incoming])
  const cards = useSessionCards(incomingIds)
  const cardsReady = incomingIds.length === 0 || cards.isError || (cards.data !== undefined && !cards.isPlaceholderData)
  /** Back from a session: the rows and the cards come from the query cache in the first render, so the router can restore the scroll. */
  const [shown, setShown] = useState<
    { result: QueryResult; cards: ReadonlyMap<string, SessionCard> | undefined; match: string | undefined } | undefined
  >(() => (incoming && cardsReady ? { result: incoming, cards: cards.data, match } : undefined))
  /** The result on the screen, without a render: the effect below compares the next result with it. */
  const committed = useRef(shown?.result)
  const waiting = result.isFetching || (incoming !== undefined && incoming !== shown?.result)
  /**
   * The sort that the user asked for and that is not on the screen yet.
   * - Only a sort moves the rows in a view transition and announces the new order. A page change or a search replaces the rows at once.
   * - A newer result cancels a running transition (`skipTransition`), so a fast second sort never shows the rows of the first.
   */
  const pendingSort = useRef<{ sort: SessionSort; ascending: boolean } | null>(null)

  useEffect(() => {
    if (!incoming || !cardsReady) return
    const intent = pendingSort.current
    const sorted = intent?.sort === sort && intent.ascending === ascending
    if (incoming === committed.current) {
      if (sorted) pendingSort.current = null
      return
    }
    const next = { result: incoming, cards: cards.data, match }
    const table = tableRef.current
    const show = () => {
      committed.current = incoming
      setShown(next)
      if (sorted && pendingSort.current === intent) {
        announce(
          `${sortAnnouncement(sort, ascending)}, ${formatNumber(num(incoming.rows[0]?.total_rows))} ${isGroupResult(incoming) ? 'groups' : 'sessions'}`,
        )
        pendingSort.current = null
      }
    }
    if (
      !sorted ||
      !committed.current ||
      !table?.startViewTransition ||
      Math.max(committed.current.rows.length, incoming.rows.length) > ANIMATED_ROWS_MAX ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      show()
      return
    }
    let superseded = false
    table.setAttribute('data-sorting', '')
    const transition = scopedTransition(table, () => {
      if (!superseded) flushSync(show)
    })
    void transition?.finished.then(() => {
      if (!superseded) table.removeAttribute('data-sorting')
    })
    return () => {
      superseded = true
      transition?.skipTransition()
      table.removeAttribute('data-sorting')
    }
  }, [incoming, cardsReady, cards.data, sort, ascending, match])

  useEffect(() => () => clearTimeout(timer.current), [])

  /** The list element: a page change scrolls its top under the sticky tool line. */
  const listRef = useRef<HTMLDivElement>(null)
  /** True from a pager click until the new page shows. Back and a sort never scroll: the router restores the scroll, and a sort keeps the place. */
  const pageScroll = useRef(false)
  /** The newest page scroll. An older scroll that a newer page change stops moves no focus (modern-web-guidance "scroll-completion-effects"). */
  const scrollRun = useRef(0)
  useLayoutEffect(() => {
    if (!pageScroll.current || !shown) return
    pageScroll.current = false
    const list = listRef.current
    const table = tableRef.current
    if (!list || !table) return
    const run = ++scrollRun.current
    void (async () => {
      /**
       * An instant jump: every row of the page is new, and a smooth scroll over 100 rows that change height while they render stopped short (measured: 3,500 px above the list).
       * - Chrome returns a promise that settles when the scroll ends.
       */
      const scrolled: unknown = list.scrollIntoView({ block: 'start', behavior: 'instant' })
      await scrolled
      if (run === scrollRun.current) table.focus({ preventScroll: true })
    })()
  }, [shown])

  const setSearch = (patch: Partial<typeof search>, replace = true) =>
    navigate({ search: (previous) => ({ ...previous, ...patch }), replace, resetScroll: false, viewTransition: false })

  /** A new grouping starts at the first page with every group closed. */
  const groupTo = (next: SessionGrouping) => {
    pendingSort.current = null
    void setSearch({
      group: next === SessionGrouping.Parent ? undefined : next,
      open: undefined,
      closed: undefined,
      page: undefined,
    })
  }

  const sortTo = (key: SessionSort, asc: boolean) => {
    pendingSort.current = { sort: key, ascending: asc }
    void setSearch({ sort: key === DEFAULT_SORT ? undefined : key, asc: asc ? 1 : undefined, page: undefined })
  }
  /** A pager click: the new page shows, then its top scrolls into view under the tool line and the table takes the focus. */
  const goToPage = (next: number) => {
    pageScroll.current = true
    void setSearch({ page: next > 0 ? next : undefined }, false)
  }
  const applySearch = (value: string) => {
    clearTimeout(timer.current)
    pendingSort.current = null
    void setSearch({ search: value.trim() || undefined, closed: undefined, page: undefined })
  }

  const rows = shown?.result.rows ?? []
  const shownCards = shown?.cards
  /** The groups on the screen: each list row with its child sessions (`sessions_groups.sql` `members`). Empty for a flat list. */
  const shownGrouped = shown ? isGroupResult(shown.result) : false
  const trees = useMemo(
    () => (shownGrouped ? rows.map((row) => groupTree(row, groupMembers(row))) : []),
    [shownGrouped, rows],
  )
  const shownMatch = shown?.match
  /** The sessions that a match opens by itself ({@link autoOpenIds}): the search or the ranges of the rows on the screen. */
  const autoOpen = useMemo(
    () => new Set(trees.flatMap((tree) => autoOpenIds(tree, shownMatch !== undefined))),
    [trees, shownMatch],
  )
  const opened = useMemo(
    () => openGroups({ open: search.open, closed: search.closed }, autoOpen),
    [search.open, search.closed, autoOpen],
  )
  /** Shows or hides the child sessions of one session. The URL keeps the open sessions (`open`, `closed`), so a link or Back shows the same rows open. */
  const toggleGroup = (sessionId: string, isOpen: boolean) =>
    void navigate({
      search: (previous) => ({ ...previous, ...groupOpenPatch(previous, sessionId, isOpen, autoOpen.has(sessionId)) }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  /**
   * The sessions directly under each open session, which load their cards when the session opens ({@link useSessionCardGroups}). The page does not wait for them.
   * - A session under a closed session does not show, so it loads no card.
   */
  const memberIdGroups = useMemo(() => {
    const groups: string[][] = []
    const add = (node: GroupNode) => {
      if (!node.children.length || !opened.has(text(node.row.session_id))) return
      groups.push(node.children.map((child) => text(child.row.session_id)))
      node.children.forEach(add)
    }
    trees.forEach(add)
    return groups
  }, [trees, opened])
  const memberCards = useSessionCardGroups(memberIdGroups)
  const allCards = useMemo(
    () => (memberCards.data?.size ? new Map([...(shownCards ?? []), ...memberCards.data]) : shownCards),
    [shownCards, memberCards.data],
  )
  const { settingsFor } = useProjectSettings()
  const columns = statColumns(sort)
  /** The container queries that set `--sl-fit` for this sort's columns (sessions.css reads it). */
  const fitCss = useMemo(() => listFitCss(listFitSteps(statColumns(sort), sort)), [sort])
  const total = num(rows[0]?.total_rows)
  /** The sessions in the groups of all pages (`sessions_groups.sql` `total_sessions`). */
  const groupedSessions = num(rows[0]?.total_sessions)
  const size = shown?.result.pageSize ?? 100
  const pages = Math.max(1, Math.ceil(total / size))
  const from = page * size + 1
  const p95 = rows[0] && 'p95_requests' in rows[0] ? rows[0] : undefined
  const note = tag ? null : rangeNote(search)
  /** The count for the status line, which assistive technology reads. The tool line shows the same count, hidden from it. */
  const countText = !rows.length
    ? ''
    : shownGrouped
      ? `Groups ${formatNumber(from)} to ${formatNumber(from + rows.length - 1)} of ${formatNumber(total)}, with ${formatNumber(groupedSessions)} sessions`
      : `Sessions ${formatNumber(from)} to ${formatNumber(from + rows.length - 1)} of ${formatNumber(total)}`
  const direction = ascending ? SortDirection.Ascending : SortDirection.Descending
  const DirectionIcon = ascending ? ArrowUpIcon : ArrowDownIcon
  const orderText = sortOrderText(sort, ascending).replace(/^./, (first) => first.toUpperCase())

  return (
    <div className="view sessions-view">
      <ViewHeader
        title="Sessions"
        intro="Totals include subagents. Flags mark session trees above the 95th percentile of the time range."
      >
        {tag ? (
          <p className="range-note">
            <span>
              Sessions with the tag <strong style={tagStyle}>{tag}</strong>, for all time and every origin.
            </span>
            <button
              type="button"
              className="text-button"
              onClick={() => void setSearch({ tag: undefined, page: undefined }, false)}
            >
              Show all sessions
            </button>
          </p>
        ) : null}
      </ViewHeader>
      <search className="sessions-controls">
        <form
          className="sessions-form"
          onSubmit={(event) => {
            event.preventDefault()
            applySearch(draft)
          }}
        >
          <label className="field">
            <span>Search sessions</span>
            <input
              type="search"
              name="search"
              autoComplete="off"
              enterKeyHint="search"
              placeholder="Title, folder, branch, ticket, PR or ID"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                clearTimeout(timer.current)
                const value = event.target.value
                timer.current = setTimeout(() => applySearch(value), 400)
              }}
            />
          </label>
          <button type="submit" className="text-button">
            Search
          </button>
        </form>
        <SessionSortSheet sort={sort} ascending={ascending} onSort={sortTo} />
        {tag ? null : <GroupingSelect value={grouping} onChange={groupTo} className="sl-grouping-phone" />}
      </search>
      {note ? (
        <p className="range-note">
          {note}{' '}
          <button
            type="button"
            className="text-button"
            onClick={() =>
              void setSearch({
                page: undefined,
                closed: undefined,
                min_fresh_tokens: undefined,
                max_fresh_tokens: undefined,
                min_cache_read_tokens: undefined,
                max_cache_read_tokens: undefined,
                min_subagents: undefined,
                max_subagents: undefined,
                min_tool_calls: undefined,
                max_tool_calls: undefined,
                min_duration_s: undefined,
                max_duration_s: undefined,
              })
            }
          >
            Show all sessions
          </button>
        </p>
      ) : null}
      <IgnoresNote filters={result.ignored} />
      <div className="sl-tools-bar">
        <div className="results-tools">
          <span className="results-count" aria-hidden="true">
            {rows.length ? (
              shownGrouped ? (
                <>
                  <strong>
                    {formatNumber(total)} {total === 1 ? 'group' : 'groups'}
                  </strong>{' '}
                  of {formatNumber(groupedSessions)} sessions, {formatNumber(from)} to{' '}
                  {formatNumber(from + rows.length - 1)}
                </>
              ) : (
                <>
                  <strong>
                    {formatNumber(total)} {total === 1 ? 'session' : 'sessions'}
                  </strong>
                  , {formatNumber(from)} to {formatNumber(from + rows.length - 1)}
                </>
              )
            ) : null}
          </span>
          <div className="sl-tool-controls">
            {tag ? null : <GroupingSelect value={grouping} onChange={groupTo} className="sl-grouping-bar" />}
            <label className="results-sort">
              <span>Sort by</span>
              <select
                className="menu-select"
                value={sort}
                onChange={(event) =>
                  isSessionSort(event.target.value) ? sortTo(event.target.value, false) : undefined
                }
              >
                {SORT_KEYS.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="sl-direction"
              aria-label={`${orderText}. Change the order`}
              onClick={() => sortTo(sort, !ascending)}
            >
              <DirectionIcon aria-hidden />
              {orderText}
            </button>
            {tag ? null : (
              <Link
                className="sl-table-link"
                to="/query/$name"
                params={{ name: SessionsQuery.List }}
                search={tableSearch(params) as never}
              >
                Open as a table
              </Link>
            )}
          </div>
        </div>
      </div>
      <p className="result-meta" role="status" {...(tag ? {} : { 'data-reserve': '' })}>
        {result.error ? (
          <strong>{result.error.message}</strong>
        ) : !shown ? (
          <span className="visually-hidden">Loading the sessions.</span>
        ) : rows.length ? (
          <>
            <span className="sl-count-status">{countText}.</span>{' '}
            {p95 ? (
              <span>
                95th percentile: context {formatCompact(num(p95.p95_avg_context))} avg,{' '}
                {formatNumber(num(p95.p95_requests))} requests, {formatCompact(num(p95.p95_cache_reads))} cache reads,{' '}
                {formatNumber(num(p95.p95_tool_errors))} tool errors.
              </span>
            ) : null}
          </>
        ) : (
          'No sessions match.'
        )}
      </p>
      <AgentCardHost cards={allCards}>
        <style>{fitCss}</style>
        <div
          ref={listRef}
          className="results-list sessions-list"
          hidden={Boolean(shown) && rows.length === 0}
          {...(waiting && shown ? { 'data-refetching': '' } : {})}
        >
          <table ref={tableRef} tabIndex={-1} aria-busy={waiting} aria-labelledby={captionId}>
            <caption id={captionId} className="visually-hidden">
              {countText || 'Sessions'}
            </caption>
            <thead>
              <tr>
                <th scope="col" className="results-main">
                  Session
                </th>
                {columns.map((column) => {
                  const active = column.key === sort
                  return (
                    <th
                      key={column.key}
                      scope="col"
                      className="num results-stat"
                      aria-sort={ariaSort(active ? direction : null)}
                      {...statAttrs(column, sort)}
                    >
                      <SortHeader
                        text={column.text}
                        term={column.term ?? null}
                        direction={active ? direction : null}
                        onSort={() => sortTo(column.key, active ? !ascending : false)}
                      />
                    </th>
                  )
                })}
              </tr>
            </thead>
            {shown && shownGrouped
              ? trees.map((node, index) => (
                  <GroupRows
                    key={text(node.row.session_id)}
                    node={node}
                    head={node}
                    columns={columns}
                    sort={sort}
                    cards={allCards}
                    membersPending={memberCards.isFetching}
                    settingsFor={settingsFor}
                    showOrigin={showOrigin}
                    showFlags
                    eager={index < EAGER_ROWS}
                    opened={opened}
                    onToggle={toggleGroup}
                    {...(shownMatch !== undefined ? { match: shownMatch } : {})}
                  />
                ))
              : shown
                ? rows.map((row, index) => {
                    const id = text(row.session_id)
                    const card = shownCards?.get(id)
                    return (
                      <SessionListRow
                        key={id}
                        row={row}
                        columns={columns}
                        sort={sort}
                        card={card}
                        cardState={CardState.Ready}
                        settings={settingsFor(text(row.project))}
                        showOrigin={showOrigin}
                        showFlags={!tag}
                        eager={index < EAGER_ROWS}
                      />
                    )
                  })
                : Array.from({ length: LOADING_ROWS }, (_, index) => (
                    <LoadingRow key={index} columns={columns} sort={sort} />
                  ))}
          </table>
        </div>
      </AgentCardHost>
      {shown && pages > 1 ? (
        <nav className="t-pager" aria-label="Session pages">
          <button type="button" className="text-button" disabled={page <= 0} onClick={() => goToPage(page - 1)}>
            Previous
          </button>
          <span>
            Page {formatNumber(page + 1)} of {formatNumber(pages)}
          </span>
          <button type="button" className="text-button" disabled={page >= pages - 1} onClick={() => goToPage(page + 1)}>
            Next
          </button>
        </nav>
      ) : null}
    </div>
  )
}
