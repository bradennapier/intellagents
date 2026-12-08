import './search.css'
import { getRouteApi, Link } from '@tanstack/react-router'
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  PlugIcon,
  SearchIcon,
} from 'lucide-react'
import {
  type CSSProperties,
  type MouseEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  type SubmitEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useEffectiveFilters, useGlobalFilters, useSavedQuery } from '../../data/client'
import { GlossaryTerm } from '../../data/glossary'
import { type SessionLabel, labelIds, labelsById, SESSION_LABELS_QUERY } from '../../data/session-label'
import { formatAgo, formatNumber, formatTime, oneLine, shortId, toNumber } from '../../data/format'
import { AgentFocusKind } from '../../shell/agent-context'
import { SessionPreview, type SessionPreviewFacts } from '../../shell/hovercard/SessionPreview'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { announce } from '../../shell/announce'
import { RETURN_FOCUS_ATTR, returnFocusProps } from '../../shell/focus'
import { armSharedElement, SharedElement, useSharedElement } from '../../shell/motion'
import { Tip } from '../../shell/tip/Tip'
import { IgnoresNote, Spinner, ViewHeader } from '../../shell/View'
import { Segmented } from '../../gallery/components/Segmented'
import { AskAboutButton } from '../home/AskAboutButton'
import { EventLook, toolLookOf } from '../session/reader/event-look'
import { toolIdentity } from '../session/reader/event-text'
import { MarkedText, ResultFacts } from './result-parts'
import { isSearchReturn, rememberSearchReturn, takeScrollRestore, useSearchReturn } from './return-link'
import { SearchGrouping, type SearchSearch } from './search'
import { useProjectSettings } from '../../data/project-links'
import {
  createLoadGate,
  groupBySession,
  KIND_OPTIONS,
  type KindCount,
  MatchKind,
  openIds,
  pageInfo,
  parseSessionHit,
  PartRole,
  PartType,
  partKindText,
  type SessionGroup,
  type SessionHit,
  setOpen,
  unescapeSnippet,
} from './search-model'

const searchRoute = getRouteApi('/search')

/** The saved queries behind Search (`queries/*.sql`). */
const SearchQuery = {
  /** Every match, or the matches of one session with `session` (`@paged 50`). */
  Search: 'search',
  /** One row per session with its counts and its 2 newest matches (`@paged 25`). */
  Sessions: 'search_sessions',
  Labels: SESSION_LABELS_QUERY,
} as const

/** `search.sql` pages (`@paged 50`). The server's `pageSize` wins when it sends one. */
const PAGE_SIZE = 50
/** `search_sessions.sql` pages (`@paged 25`). */
const SESSION_PAGE_SIZE = 25

type Row = Readonly<Record<string, unknown>>
const text = (row: Row, key: string) => (typeof row[key] === 'string' ? (row[key] as string) : '')

const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** The placeholder rows while a search runs: about one screen, at the height of a result. */
const SKELETON_ROWS = 5

/**
 * The query cache options of a search. A search takes 2 to 13 s, so Back from a result must find its rows in the cache.
 * <agent>The time window of a search is frozen per search ({@link searchWindow}), so the key does not change each minute and Back hits the cache.</agent>
 */
const SEARCH_CACHE = { staleTime: 10 * 60_000, gcTime: 10 * 60_000 } as const

/** The `from` and `to` of each search by {@link windowKey}, with the time (`Date.now()`) of its first run. */
const searchWindows = new Map<string, { from: string; to: string; at: number }>()

/**
 * The time window of one search: the effective `from` and `to` when the page first ran it. Every page of the search and every Back use the same values.
 * - A relative range ("Last 30 days") moves each minute in {@link useEffectiveFilters}. Without this, the query key changed and Back ran the search again.
 * - A submit of the form starts a new window ({@link windowKey} entry removed), so a repeated search includes the newest parts. Back and paging keep the window.
 * - A window lasts as long as its cached result ({@link SEARCH_CACHE}). After that, the next render starts a new one, so a refetch never sends an old end time.
 */
function searchWindow(key: string, from: string, to: string): { from: string; to: string } {
  const known = searchWindows.get(key)
  if (known && Date.now() - known.at < SEARCH_CACHE.staleTime) return known
  const fresh = { from, to, at: Date.now() }
  searchWindows.set(key, fresh)
  return fresh
}

/** The key of one search in {@link searchWindows}: its text, its part type and the URL filters. */
const windowKey = (q: string, kind: string, urlFilters: unknown): string =>
  `${q}\u0000${kind}\u0000${JSON.stringify(urlFilters)}`

/** The part kinds whose text is prose: their snippets use the reading font. Tool input and output stay monospace. */
const PROSE_KINDS: ReadonlySet<unknown> = new Set([PartType.Text, PartType.Thinking])

/** How a match shows: the label and the server of its head, and the icon and the tint of its event type. */
interface MatchLook {
  /** "Use tool:" for a tool input, as the reader's head of a tool call. Else `''`. */
  verb: string
  label: string
  /** The MCP server of a tool input (`chrome-devtools`), else `''`. */
  source: string
  icon: EventLook['icon']
  /** `data-kind` of `shell/events/events.css`. A tool match has none: its tint is {@link MatchLook.tint}. */
  kind: string | undefined
  /** The color token of the tool family (`--tool-shell`), for a tool match. */
  tint: string | undefined
}

/**
 * The look of a match: the look and the words of the event that it opens in the reader (`event-look.ts`, `parts.tsx` `UseTool`), so a reader knows the type before the click.
 * - A tool input reads "Use tool: new_page" with its MCP server as a chip (`chrome-devtools`), from {@link toolIdentity}.
 * - A tool output reads "Tool output": `tool_result` rows carry no tool name.
 * - A tool input and a tool output take the icon and the color of their tool family. Text takes the look of its role.
 */
function matchLook(row: Row): MatchLook {
  const tool = text(row, 'tool_name')
  if (row.part_type === PartType.ToolCall || row.part_type === PartType.ToolResult) {
    const look = toolLookOf(tool)
    const identity = toolIdentity(tool)
    return row.part_type === PartType.ToolCall
      ? {
          verb: 'Use tool:',
          label: identity.name || 'Tool call',
          source: identity.source,
          icon: look.icon,
          kind: undefined,
          tint: look.color,
        }
      : { verb: '', label: 'Tool output', source: '', icon: look.icon, kind: undefined, tint: look.color }
  }
  const look =
    row.part_type === PartType.Thinking
      ? EventLook.Thinking
      : row.role === PartRole.User
        ? EventLook.Prompt
        : row.role === PartRole.Assistant
          ? EventLook.Reply
          : row.role === PartRole.Developer
            ? EventLook.Developer
            : EventLook.Other
  return { verb: '', label: partKindText(row), source: '', icon: look.icon, kind: look.kind, tint: undefined }
}

interface MatchProps {
  title: string
  facts: SessionPreviewFacts
  row: Row
  needle: string
  /** False in a session row: its head already has the session preview. */
  preview?: boolean
  /** True for the match the user opened before: its link takes the focus back. */
  returning: boolean
  onOpen: (row: Row, link: HTMLAnchorElement) => void
}

/**
 * One match: an event card with the icon and the color of its type, the time, and a 2-line snippet.
 * - The whole card is the link to the part, with the search text for the reader's marks.
 * - The snippet of a tool input or a tool output stands in a well in the code font. Prose (a prompt, a reply, thinking) stands in the reading font.
 */
function SearchMatch({ title, facts, row, needle, preview = true, returning, onOpen }: MatchProps) {
  const sessionId = text(row, 'session_id')
  const ts = text(row, 'ts')
  const look = matchLook(row)
  const card = (
    <Link
      className="search-match event"
      data-kind={look.kind}
      style={look.tint ? ({ '--tint': `var(${look.tint})` } as CSSProperties) : undefined}
      to="/session/$id"
      params={{ id: sessionId }}
      search={{ part: text(row, 'part_uid'), q: needle || undefined }}
      {...(returning ? returnFocusProps(sessionId) : {})}
      onClick={(event) => {
        if (plainClick(event)) onOpen(row, event.currentTarget)
      }}
    >
      <span className="event-head search-match-head">
        <look.icon aria-hidden className="event-icon" />
        <span className="event-label">
          {look.verb ? <span className="tcard-verb">{look.verb}</span> : null}
          {look.verb ? ' ' : null}
          {look.label}
        </span>
        {look.source ? (
          <span className="badge mono tool-source" title={`The MCP server ${look.source} provides this tool`}>
            <PlugIcon aria-hidden />
            {look.source}
          </span>
        ) : null}
        {ts ? (
          <time className="event-time" dateTime={ts}>
            {formatTime(ts)}
          </time>
        ) : null}
      </span>
      <span className="search-match-text" data-prose={PROSE_KINDS.has(row.part_type) || undefined}>
        <span className="result-snippet" data-prose={PROSE_KINDS.has(row.part_type) || undefined}>
          <MarkedText value={unescapeSnippet(text(row, 'snippet'))} needle={needle} />
        </span>
      </span>
    </Link>
  )
  return (
    <li>
      {preview ? (
        <SessionPreview title={title} facts={facts}>
          {card}
        </SessionPreview>
      ) : (
        card
      )}
    </li>
  )
}

interface GroupProps {
  group: SessionGroup<Row>
  needle: string
  label: SessionLabel | undefined
  rootLabel: SessionLabel | undefined
  /** The part uid of the match the user opened before, if it is on this page. */
  returningPart: string | undefined
  onOpen: (row: Row, link: HTMLAnchorElement) => void
}

/**
 * The matches of one session on this page: one tile with a header (the session title, the project and the match count), then one event card per match.
 * - A subagent match names the subagent (its label from `session_labels.sql`), and links to the top-level session too.
 * - The title takes the session-title morph back when the opened match is in this group.
 */
function SearchGroup({ group, needle, label, rootLabel, returningPart, onOpen }: GroupProps) {
  const first = group.rows[0] ?? {}
  const sessionId = group.sessionId
  const rootId = text(first, 'root_session_id') || sessionId
  const sub = sessionId !== rootId
  const title = label?.title || `${sub ? 'Subagent' : 'Session'} ${shortId(sessionId)}`
  const sessionFacts = previewFacts(label, {
    project: text(first, 'project'),
    harness: text(first, 'harness'),
    model: text(first, 'model'),
  })
  const rootTitle = rootLabel?.title || 'Open the top-level session'
  const returning = returningPart !== undefined && group.rows.some((row) => text(row, 'part_uid') === returningPart)
  const morph = useSharedElement(SharedElement.SessionTitle, returning ? sessionId : undefined)
  const matches = group.rows.length
  const facts = [sub ? 'Subagent' : '', text(first, 'project')]
  return (
    <li className="search-group">
      <header className="search-group-head">
        <h2 className="result-title">
          <SessionPreview title={title} facts={sessionFacts}>
            <Link to="/session/$id" params={{ id: sessionId }} style={morph}>
              <HarnessMark harness={text(first, 'harness')} model={text(first, 'model')} title /> {oneLine(title, 140)}
            </Link>
          </SessionPreview>
        </h2>
        <ResultFacts facts={facts} />
        <span className="search-group-count">
          {formatNumber(matches)} {matches === 1 ? 'match' : 'matches'}
        </span>
        {sub ? (
          <SessionPreview title={rootTitle} facts={rootLabel}>
            <Link className="search-group-root" to="/session/$id" params={{ id: rootId }}>
              <HarnessMark harness={rootLabel?.harness ?? ''} model={rootLabel?.model ?? ''} title />{' '}
              {oneLine(rootTitle, 140)}
            </Link>
          </SessionPreview>
        ) : null}
      </header>
      <ol className="search-matches">
        {group.rows.map((row) => {
          const partUid = text(row, 'part_uid')
          return (
            <SearchMatch
              title={title}
              facts={sessionFacts}
              key={partUid}
              row={row}
              needle={needle}
              returning={returningPart === partUid}
              onOpen={onOpen}
            />
          )
        })}
      </ol>
    </li>
  )
}

/** The icon and the tint of each part type chip of a session row: the look of the reader's event of that type. */
const KIND_LOOK: Readonly<Record<MatchKind, { icon: EventLook['icon']; kind: string }>> = {
  [MatchKind.Prompt]: EventLook.Prompt,
  [MatchKind.Reply]: EventLook.Reply,
  [MatchKind.Thinking]: EventLook.Thinking,
  [MatchKind.ToolInput]: { icon: EventLook.Tool.icon, kind: 'tool-input' },
  [MatchKind.ToolOutput]: { icon: EventLook.Tool.icon, kind: 'tool-output' },
  [MatchKind.Other]: EventLook.Other,
}

/**
 * The tool names of a session row as the reader names its tools ({@link toolIdentity}): `sql_query`, not `mcp__shop-admin__sql_query`.
 * - `names` is the short list for the chip. `full` names each MCP server too, for the text tip: "sql_query (shop-admin)".
 */
function toolNames(tools: readonly string[]): { names: string; full: string } {
  const identities = tools.map(toolIdentity)
  return {
    names: [...new Set(identities.map((identity) => identity.name))].join(', '),
    full: identities
      .map((identity) => (identity.source ? `${identity.name} (${identity.source})` : identity.name))
      .join(', '),
  }
}

/**
 * The part type chips of a session row: "2 prompts", "3 tool inputs: Bash, Read".
 * - A chip is never wider than the row. Its tool names cut with an ellipsis, and the text tip of the chip holds the full list.
 */
function KindChips({ kinds, tools }: { kinds: readonly KindCount[]; tools: readonly string[] }) {
  const named = toolNames(tools)
  return (
    <ul className="search-session-kinds" aria-label="Matches by part type">
      {kinds.map((count) => {
        const look = KIND_LOOK[count.kind]
        const withTools = count.kind === MatchKind.ToolInput && named.names !== ''
        return (
          <li
            key={count.kind}
            className="search-kind-chip"
            data-kind={look.kind}
            {...(withTools ? { title: `${count.text}: ${named.full}` } : {})}
          >
            <look.icon aria-hidden />
            <span className="search-kind-text">
              <span className="search-kind-count">
                {count.text}
                {withTools ? ':' : null}
              </span>
              {withTools ? <span className="search-kind-tools">{named.names}</span> : null}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The facts of a session preview on Search: the label from `session_labels.sql` (with the description and the model), else the facts of the row while the labels load.
 * - The row's own model fills in when the label has none (owner, REQUEST.md follow-ups 13 and 15: every session link shows the description and the model).
 */
function previewFacts(
  label: SessionLabel | undefined,
  row: { project: string; harness: string; model: string },
): SessionPreviewFacts {
  if (!label) return row.model ? row : { project: row.project, harness: row.harness }
  return label.model || !row.model ? label : { ...label, model: row.model }
}

/** At most this many open session rows load their matches at once. "Open all" opens up to 25 rows, and each runs `search.sql` with `session`. */
const MATCH_LOADS_MAX = 4

/** The one gate of the open rows of the page ({@link createLoadGate}). Rows that wait show their placeholder rows. */
const matchLoads = createLoadGate(MATCH_LOADS_MAX)

interface SessionMatchesProps {
  sessionId: string
  /** The search params of the page: the text, the part type and the frozen time window. */
  params: Readonly<Record<string, string>>
  needle: string
  title: string
  facts: SessionPreviewFacts
  matches: number
  returningPart: string | undefined
  onOpen: (row: Row, link: HTMLAnchorElement) => void
}

/**
 * The matches of one open session row: `search.sql` with `session`, 50 per page, newest first, as match cards.
 * - The query runs only while the row is open. Back from a match finds the rows in the cache ({@link SEARCH_CACHE}).
 * - A session with more than 50 matches gets its own pager. Its page stays in the component: the URL keeps which rows are open, not their page.
 */
function SessionMatches({
  sessionId,
  params,
  needle,
  title,
  facts,
  matches,
  returningPart,
  onOpen,
}: SessionMatchesProps) {
  const [page, setPage] = useState(0)
  const sessionParams = useMemo(() => ({ ...params, session: sessionId }), [params, sessionId])
  const gateKey = useMemo(() => JSON.stringify([sessionParams, page]), [sessionParams, page])
  const allowed = useSyncExternalStore(matchLoads.subscribe, () => matchLoads.allows(gateKey))
  const result = useSavedQuery(SearchQuery.Search, { params: sessionParams, page, enabled: allowed, ...SEARCH_CACHE })
  const settled = result.data !== undefined && !result.isPlaceholderData
  const error = result.error ?? result.catalogError
  /** The rows are on the screen, or the load failed: this row needs no place in the gate. A cached result (Back) never waits. */
  const done = (settled && !result.isFetching) || error !== null
  useEffect(() => {
    if (done) return
    matchLoads.request(gateKey)
    return () => matchLoads.release(gateKey)
  }, [done, gateKey])
  const rows = settled && result.data ? result.data.rows : []
  const pages = Math.max(1, Math.ceil(matches / (result.data?.pageSize ?? PAGE_SIZE)))
  if (error && !result.isFetching) {
    return (
      <p className="search-session-error" role="alert">
        <span>The matches did not load. {error.message}</span>
        <button type="button" className="text-button" onClick={() => void result.refetch()}>
          Try again
        </button>
      </p>
    )
  }
  return (
    <div className="search-session-matches" aria-busy={!settled}>
      {settled ? (
        <ol className="search-matches">
          {rows.map((row) => {
            const partUid = text(row, 'part_uid')
            return (
              <SearchMatch
                key={partUid}
                title={title}
                facts={facts}
                row={row}
                needle={needle}
                preview={false}
                returning={returningPart === partUid}
                onOpen={onOpen}
              />
            )
          })}
        </ol>
      ) : (
        <ol className="search-matches search-matches-loading" aria-hidden="true">
          {Array.from({ length: Math.min(matches, 3) }, (_, index) => (
            <li key={index} className="search-skeleton-row">
              <span />
              <span />
            </li>
          ))}
        </ol>
      )}
      {pages > 1 ? (
        <nav className="search-session-pager" aria-label={`Match pages of ${title}`}>
          <button
            type="button"
            className="text-button"
            aria-disabled={!settled || page <= 0}
            onClick={() => (settled && page > 0 ? setPage(page - 1) : undefined)}
          >
            <ChevronLeftIcon aria-hidden />
            Newer matches
          </button>
          <span>
            Matches {formatNumber(page * PAGE_SIZE + 1)} to {formatNumber(Math.min(matches, (page + 1) * PAGE_SIZE))} of{' '}
            {formatNumber(matches)}
          </span>
          <button
            type="button"
            className="text-button"
            aria-disabled={!settled || page >= pages - 1}
            onClick={() => (settled && page < pages - 1 ? setPage(page + 1) : undefined)}
          >
            Older matches
            <ChevronRightIcon aria-hidden />
          </button>
        </nav>
      ) : null}
    </div>
  )
}

interface SessionRowProps {
  hit: SessionHit
  needle: string
  params: Readonly<Record<string, string>>
  label: SessionLabel | undefined
  rootLabel: SessionLabel | undefined
  open: boolean
  onToggle: (sessionId: string, open: boolean) => void
  returningPart: string | undefined
  onOpen: (row: Row, link: HTMLAnchorElement) => void
}

/**
 * One session of a grouped search: a collapsible tile (modern-web-guidance "accordion", custom form: each row has its own heading).
 * - Closed: the title, the facts, the match count, the part type chips and the 2 newest matches as match cards: enough to judge the session without opening it.
 * - Open: every match of the session ({@link SessionMatches}). The head sticks under the top bar while its matches scroll.
 * - The title opens the session. The chevron and the count open or close the row. A click on the head outside a link or a button does the same.
 */
function SessionRow({ hit, needle, params, label, rootLabel, open, onToggle, returningPart, onOpen }: SessionRowProps) {
  const sessionId = hit.sessionId
  const sub = sessionId !== hit.rootId
  const title = label?.title || `${sub ? 'Subagent' : 'Session'} ${shortId(sessionId)}`
  const { labelFor } = useProjectSettings()
  const project = hit.project ? labelFor(hit.project).text : ''
  const sessionFacts = previewFacts(label, { project: hit.project, harness: hit.harness, model: hit.model })
  const rootTitle = rootLabel?.title || 'Open the top-level session'
  const returning = returningPart !== undefined && (open || hit.top.some((match) => match.part_uid === returningPart))
  const morph = useSharedElement(SharedElement.SessionTitle, returning ? sessionId : undefined)
  const matchesId = useId()
  const toggleText = `${open ? 'Hide' : 'Show'} the ${formatNumber(hit.matches)} ${hit.matches === 1 ? 'match' : 'matches'} in ${title}`
  return (
    <li className="search-session" data-open={open || undefined}>
      <div
        className="search-session-head"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a, button')) return
          if (window.getSelection()?.toString()) return
          onToggle(sessionId, !open)
        }}
      >
        <span className="search-session-band" aria-hidden="true" />
        <button
          type="button"
          className="search-session-toggle"
          aria-expanded={open}
          aria-controls={matchesId}
          aria-label={toggleText}
          onClick={() => onToggle(sessionId, !open)}
        >
          <ChevronDownIcon aria-hidden />
        </button>
        <div className="search-session-name">
          <h2 className="result-title">
            <SessionPreview title={title} facts={sessionFacts}>
              <Link to="/session/$id" params={{ id: sessionId }} style={morph}>
                <HarnessMark harness={hit.harness} model={hit.model} title /> {oneLine(title, 140)}
              </Link>
            </SessionPreview>
          </h2>
          <ResultFacts
            facts={[sub ? 'Subagent' : '', project, hit.host !== hit.project ? hit.host : '']}
            time={{ value: hit.lastTs, text: hit.lastTs ? `last match ${formatAgo(hit.lastTs)}` : '' }}
          />
          {sub ? (
            <span className="search-session-root">
              <SessionPreview title={rootTitle} facts={rootLabel}>
                <Link className="search-group-root" to="/session/$id" params={{ id: hit.rootId }}>
                  <HarnessMark harness={rootLabel?.harness ?? ''} model={rootLabel?.model ?? ''} title />{' '}
                  {oneLine(rootTitle, 140)}
                </Link>
              </SessionPreview>
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="search-group-count"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => onToggle(sessionId, !open)}
        >
          {formatNumber(hit.matches)} {hit.matches === 1 ? 'match' : 'matches'}
        </button>
      </div>
      <KindChips kinds={hit.kinds} tools={hit.tools} />
      {open ? (
        <div id={matchesId} className="search-session-body">
          <SessionMatches
            sessionId={sessionId}
            params={params}
            needle={needle}
            title={title}
            facts={sessionFacts}
            matches={hit.matches}
            returningPart={returningPart}
            onOpen={onOpen}
          />
        </div>
      ) : (
        <div id={matchesId} className="search-session-body">
          <ol
            className="search-matches search-session-top"
            aria-label={`Newest ${hit.top.length === 1 ? 'match' : 'matches'} in ${title}`}
          >
            {hit.top.map((match) => (
              <SearchMatch
                key={match.part_uid}
                title={title}
                facts={sessionFacts}
                row={match as unknown as Row}
                needle={needle}
                preview={false}
                returning={returningPart === match.part_uid}
                onOpen={onOpen}
              />
            ))}
          </ol>
          {hit.matches > hit.top.length ? (
            <button type="button" className="text-button search-session-more" onClick={() => onToggle(sessionId, true)}>
              Show all {formatNumber(hit.matches)} matches
            </button>
          ) : null}
        </div>
      )}
    </li>
  )
}

/** The choices of the result view switch. */
const GROUPING_OPTIONS: readonly { value: SearchGrouping; label: string }[] = [
  { value: SearchGrouping.Session, label: 'By session' },
  { value: SearchGrouping.Match, label: 'Every match' },
]

/** The placeholder while a search runs: plain rows at result height, so the page does not look empty and does not jump when the rows arrive. */
function SearchSkeleton() {
  return (
    <ol className="search-results search-skeleton" aria-hidden="true">
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <li key={index} className="search-skeleton-row">
          <span />
          <span />
          <span />
        </li>
      ))}
    </ol>
  )
}

/**
 * Transcript search: the old Search page (`explorer/public/pages.js:616`), parity item P7 of the unified-explorer spec.
 * - The URL holds the text, the part type and the page (`./search.ts`). Each submit and each page change replaces the history entry, as the old page did.
 * - While a search runs, the page shows "Searching." and placeholder rows, never the rows or the empty text of the search before.
 * - Each page groups its matches by session ({@link groupBySession}). A match links to its part with `q`, so the reader marks the search text.
 * - Back from a result (the browser's Back or the reader's "← Search results", {@link SearchReturnLink}): the rows come from the query cache ({@link SEARCH_CACHE}), then the page restores the remembered scroll and focuses the opened match.
 * - Titles come from `session_labels.sql` after the matches, one call per page, named by the shared title rule (`data/session-label.ts` `sessionTitle`). A subagent match takes the subagent's label.
 *
 * <agent>The old page kept the DOM of the Search view while a session was open (`content-visibility: hidden`). This app rebuilds it from the query cache instead: the router unmounts route components, and `router.tsx` belongs to U1.</agent>
 */
export function SearchPage() {
  const search = searchRoute.useSearch()
  const navigate = searchRoute.useNavigate()
  const q = search.q ?? ''
  const page = search.page ?? 0
  const kind = search.kind ?? ''
  const grouping = search.group ?? SearchGrouping.Session
  const bySession = grouping === SearchGrouping.Session
  const opened = useMemo(() => new Set(openIds(search.open)), [search.open])
  const urlFilters = useGlobalFilters()
  const filters = useEffectiveFilters()
  /** A submit of the same text changes no search param, so this count makes the page render again with the new window. */
  const [, setSubmits] = useState(0)
  const searchId = windowKey(q, kind, urlFilters) + '\u0000' + grouping
  const timeWindow = searchWindow(windowKey(q, kind, urlFilters), filters.from, filters.to)
  const params = useMemo(() => ({ q, kind, from: timeWindow.from, to: timeWindow.to }), [q, kind, timeWindow])
  const matchResult = useSavedQuery(SearchQuery.Search, {
    params,
    page,
    enabled: q !== '' && !bySession,
    ...SEARCH_CACHE,
  })
  const sessionResult = useSavedQuery(SearchQuery.Sessions, {
    params,
    page,
    enabled: q !== '' && bySession,
    ...SEARCH_CACHE,
  })
  const result = bySession ? sessionResult : matchResult
  const settledData = q !== '' && result.data !== undefined && !result.isPlaceholderData
  const loading = q !== '' && !settledData && !result.error && !result.catalogError
  const rows = useMemo(() => (settledData && result.data ? result.data.rows : []), [settledData, result.data])
  const groups = useMemo(
    () => (bySession ? [] : groupBySession(rows, (row) => text(row, 'session_id'))),
    [bySession, rows],
  )
  const hits = useMemo(() => (bySession ? rows.flatMap((row) => parseSessionHit(row) ?? []) : []), [bySession, rows])

  const remembered = useSearchReturn()

  const sessionIds = useMemo(
    () =>
      labelIds(
        bySession
          ? hits.flatMap((hit) => [hit.sessionId, hit.rootId])
          : groups.flatMap((group) => [group.sessionId, text(group.rows[0] ?? {}, 'root_session_id')]),
      ),
    [bySession, hits, groups],
  )
  const labelParams = useMemo(() => ({ ids: sessionIds }), [sessionIds])
  const labels = useSavedQuery(SearchQuery.Labels, { params: labelParams, enabled: sessionIds !== '' })
  const labelOf = useMemo(() => labelsById(labels.data?.rows ?? []), [labels.data])

  const total = toNumber(rows[0]?.total_matches) ?? 0
  const sessions = toNumber(rows[0]?.total_sessions) ?? 0
  /** The pager counts sessions in the grouped view and matches in the flat view. */
  const info = bySession
    ? pageInfo(page, rows.length, sessions, result.data?.pageSize ?? SESSION_PAGE_SIZE)
    : pageInfo(page, rows.length, total, result.data?.pageSize ?? PAGE_SIZE)
  const totalText = `${formatNumber(total)} ${total === 1 ? 'part' : 'parts'} in ${formatNumber(sessions)} ${sessions === 1 ? 'session' : 'sessions'}`

  useEffect(() => {
    if (settledData) announce(total ? totalText : 'No part matches')
  }, [settledData, total, totalText])

  /** The page count of the last settled page of this search. While the next page loads, the pager stays in place with this count, so the pressed button keeps the focus. */
  const [settledPages, setSettledPages] = useState<{ search: string; pages: number } | null>(null)
  const pagesNow = total > 0 ? info.pages : 0
  useEffect(() => {
    if (settledData) setSettledPages({ search: searchId, pages: pagesNow })
  }, [settledData, searchId, pagesNow])
  const pagerPages = settledData ? pagesNow : loading && settledPages?.search === searchId ? settledPages.pages : 0

  /** Restores once per arrival. A later refetch must not pull the page back. */
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (!settledData || restored.current) return
    restored.current = true
    const top = takeScrollRestore(search)
    if (top === null) return
    window.scrollTo({ top, behavior: 'instant' })
    const opened = remembered
      ? document.querySelector<HTMLElement>(`[${RETURN_FOCUS_ATTR}="${CSS.escape(remembered.sessionId)}"]`)
      : null
    opened?.focus({ preventScroll: true })
  }, [settledData, search, remembered])

  /** The text box follows `q` from the URL (Back, a link) but keeps its element, so focus stays in it after a search. */
  const [draft, setDraft] = useState(q)
  const [lastQ, setLastQ] = useState(q)
  if (q !== lastQ) {
    setLastQ(q)
    setDraft(q)
  }

  const queryId = useId()
  const kindId = useId()

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const nextQ = String(form.get('q') ?? '').trim()
    const nextKind = KIND_OPTIONS.find((option) => option.value === form.get('kind'))?.value
    searchWindows.delete(windowKey(nextQ, nextKind ?? '', urlFilters))
    setSubmits((count) => count + 1)
    void navigate({
      search: (previous) => ({ ...previous, q: nextQ || undefined, kind: nextKind, page: undefined, open: undefined }),
      replace: true,
      viewTransition: false,
    })
  }

  /** Opens or closes one session row. The URL keeps the open rows, so a link or Back shows the same rows open. */
  const toggleRow = (sessionId: string, isOpen: boolean) =>
    void navigate({
      search: (previous: SearchSearch) => ({ ...previous, open: setOpen(previous.open, sessionId, isOpen) }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })

  /** True when every session row of the page is open: the button then closes them all. */
  const allOpen = hits.length > 0 && hits.every((hit) => opened.has(hit.sessionId))
  const toggleAll = () =>
    void navigate({
      search: (previous: SearchSearch) => ({
        ...previous,
        open: allOpen ? undefined : hits.map((hit) => hit.sessionId).join(','),
      }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })

  const setGrouping = (next: SearchGrouping) =>
    void navigate({
      search: (previous: SearchSearch) => ({
        ...previous,
        group: next === SearchGrouping.Session ? undefined : next,
        page: undefined,
      }),
      replace: true,
      viewTransition: false,
    })

  const goTo = (next: number) =>
    void navigate({
      search: (previous) => ({ ...previous, page: next > 0 ? next : undefined }),
      replace: true,
      viewTransition: false,
    })

  const open = (row: Row, link: HTMLAnchorElement) => {
    const sessionId = text(row, 'session_id')
    rememberSearchReturn({
      sessionId,
      partUid: text(row, 'part_uid'),
      search: { q: search.q, kind: search.kind, group: search.group, page: search.page, open: search.open },
      scrollY: window.scrollY,
    })
    armSharedElement(
      SharedElement.SessionTitle,
      sessionId,
      link.closest('.search-group, .search-session')?.querySelector<HTMLElement>('.result-title a') ?? link,
    )
  }

  const kindText = KIND_OPTIONS.find((option) => option.value === search.kind)?.text ?? 'All parts'
  const summary = !rows.length
    ? undefined
    : bySession
      ? `${totalText} for "${q}" in ${kindText.toLowerCase()}, sessions page ${formatNumber(page + 1)} of ${formatNumber(info.pages)}. First sessions: ${hits
          .slice(0, 5)
          .map(
            (hit) =>
              `session ${hit.sessionId} with ${hit.kinds.map((count) => count.text).join(', ')}: ${oneLine(unescapeSnippet(hit.top[0]?.snippet ?? ''), 100)}`,
          )
          .join('; ')}`
      : `${totalText} for "${q}" in ${kindText.toLowerCase()}, page ${formatNumber(page + 1)} of ${formatNumber(info.pages)}. First results: ${rows
          .slice(0, 5)
          .map(
            (row) =>
              `${partKindText(row)} in session ${text(row, 'session_id')}: ${oneLine(unescapeSnippet(text(row, 'snippet')), 100)}`,
          )
          .join('; ')}`

  const error = result.error ?? result.catalogError

  return (
    <div className="view search-view">
      <ViewHeader
        title="Search"
        intro="Searches prompts, replies, thinking, tool input and tool output. Search ignores case."
      />

      <search>
        <form className="search-form" method="get" action="search" onSubmit={submit}>
          <div className="search-field search-field-grow">
            <label htmlFor={queryId}>Text to find</label>
            <input
              id={queryId}
              type="search"
              name="q"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              required
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              placeholder="For example: migration failed"
            />
          </div>
          <div className="search-field">
            <span>
              <label htmlFor={kindId}>Part type</label> <Tip term={GlossaryTerm.Part} />
            </span>
            <select
              className="menu-select"
              key={`kind:${search.kind ?? ''}`}
              id={kindId}
              name="kind"
              defaultValue={search.kind ?? ''}
            >
              {KIND_OPTIONS.map((option) => (
                <option key={option.text} value={option.value ?? ''}>
                  {option.text}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="search-submit">
            <SearchIcon aria-hidden />
            Search
          </button>
        </form>
      </search>

      <div className="search-meta">
        <p className="result-meta" aria-busy={result.isFetching}>
          {!q ? (
            <span>Type a word or phrase, then press Search.</span>
          ) : error ? (
            <span role="alert" className="search-error">
              The search did not run. {error.message}
            </span>
          ) : loading ? (
            <span className="search-loading">
              <Spinner label="Searching" />
              Searching.
            </span>
          ) : total ? (
            <>
              <span>
                {totalText}. {bySession ? 'Sessions' : 'Results'} {formatNumber(info.first)} to{' '}
                {formatNumber(info.last)}, newest {bySession ? 'match ' : ''}first.
              </span>
              {result.data ? (
                <span className="search-elapsed">{(result.data.elapsedMs / 1000).toFixed(2)} s</span>
              ) : null}
            </>
          ) : (
            <span>No transcript part contains this text. Try fewer words or another part type.</span>
          )}
        </p>
        <IgnoresNote filters={q ? result.ignored : []} />
        {q ? (
          <div className="search-meta-actions">
            <Segmented legend="Show the results" options={GROUPING_OPTIONS} value={grouping} onChange={setGrouping} />
            {bySession && hits.length ? (
              <button
                type="button"
                className="text-button search-toggle-all"
                aria-expanded={allOpen}
                onClick={toggleAll}
              >
                {allOpen ? <ChevronsDownUpIcon aria-hidden /> : <ChevronsUpDownIcon aria-hidden />}
                {allOpen ? 'Close all' : 'Open all'}
              </button>
            ) : null}
            {rows.length ? (
              <AskAboutButton
                kind={AgentFocusKind.Search}
                title={`Search results for "${q}"`}
                query={result.query}
                params={params}
                summary={summary}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {loading ? <SearchSkeleton /> : null}

      {hits.length ? (
        <ol
          key={JSON.stringify([searchId, page])}
          className="search-results search-sessions"
          aria-label="Sessions with matches"
        >
          {hits.map((hit) => (
            <SessionRow
              key={hit.sessionId}
              hit={hit}
              needle={q}
              params={params}
              label={labelOf.get(hit.sessionId)}
              rootLabel={labelOf.get(hit.rootId)}
              open={opened.has(hit.sessionId)}
              onToggle={toggleRow}
              returningPart={remembered && isSearchReturn(search) ? remembered.partUid : undefined}
              onOpen={open}
            />
          ))}
        </ol>
      ) : null}

      {groups.length ? (
        <ol key={JSON.stringify([searchId, page])} className="search-results">
          {groups.map((group) => (
            <SearchGroup
              key={group.sessionId}
              group={group}
              needle={q}
              label={labelOf.get(group.sessionId)}
              rootLabel={labelOf.get(text(group.rows[0] ?? {}, 'root_session_id'))}
              returningPart={remembered && isSearchReturn(search) ? remembered.partUid : undefined}
              onOpen={open}
            />
          ))}
        </ol>
      ) : null}

      {pagerPages > 0 ? (
        <nav className="search-pager" aria-label="Result pages">
          <button
            type="button"
            className="text-button"
            aria-disabled={loading || page <= 0}
            onClick={() => (loading || page <= 0 ? undefined : goTo(page - 1))}
          >
            <ChevronLeftIcon aria-hidden />
            Previous
          </button>
          <span>
            Page {formatNumber(page + 1)} of {formatNumber(pagerPages)}
          </span>
          <button
            type="button"
            className="text-button"
            aria-disabled={loading || page >= pagerPages - 1}
            onClick={() => (loading || page >= pagerPages - 1 ? undefined : goTo(page + 1))}
          >
            Next
            <ChevronRightIcon aria-hidden />
          </button>
        </nav>
      ) : null}
    </div>
  )
}
