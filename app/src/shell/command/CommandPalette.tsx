import './palette.css'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowRightIcon,
  BookmarkIcon,
  CornerDownLeftIcon,
  HashIcon,
  HistoryIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  SearchIcon,
  StickyNoteIcon,
  TextSearchIcon,
  XIcon,
} from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useGlobalFilters } from '../../data/client'
import { formatNumber } from '../../data/format'
import { SessionPreview } from '../hovercard/SessionPreview'
import { HarnessMark } from '../agents/AgentMarks'
import { labelIds, type SessionLabel } from '../../data/session-label'
import { cleanTitle } from '../../gallery/format'
import { MarkedText, ResultFacts } from '../../views/search/result-parts'
import { AgentFocusKind, type AgentFocus, setDockOpen, useAskAbout } from '../agent-context'
import { describeFilters } from '../filters'
import { CLASSIC_HREF, NAV_ITEMS } from '../nav'
import { useLightDismiss } from '../phone'
import { withAsk } from '../root-search'
import { Spinner } from '../View'
import {
  cutAroundMatch,
  factsLine,
  groupBySession,
  MATCH_SESSION_LIMIT,
  matchKind,
  moreText,
  SNIPPETS_PER_SESSION,
  wordStartPieces,
} from './palette-model'
import {
  formatWhen,
  GROUP_LIMIT,
  matches,
  TRANSCRIPT_MIN_CHARS,
  useDebounced,
  usePaletteLabels,
  usePaletteMatches,
  usePaletteSessions,
  useSavedItems,
} from './sources'

/* ---------- Open state: a tiny store, so the top bar button and the ⌘K shortcut can open the palette. ---------- */

let paletteOpen = false
const listeners = new Set<() => void>()
const setPaletteOpen = (open: boolean) => {
  paletteOpen = open
  for (const listener of listeners) listener()
}

/** Opens the command palette. */
export const openPalette = () => setPaletteOpen(true)

const usePaletteOpen = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => paletteOpen,
    () => false,
  )

/* ---------- Items ---------- */

/** How a palette option draws. */
const ItemLook = {
  /** An icon, a title and a detail line: pages, the search action, tags, notes and threads. */
  Row: 'row',
  /** A search result in the compact Search-page form: the session title, the facts line and, for transcript matches, up to 2 snippets. One keyboard stop. */
  Result: 'result',
} as const
type ItemLook = (typeof ItemLook)[keyof typeof ItemLook]

interface Snippet {
  /** The part kind, with the tool name and the subagent: "Tool input: Bash". */
  kind: string
  text: string
}

interface PaletteItem {
  id: string
  look: ItemLook
  title: string
  harness?: string
  /** The main model of a session item, for the mark of a Pi session (`HarnessMark`). */
  model?: string
  icon?: LucideIcon
  detail?: string
  meta?: string
  facts?: string[]
  time?: { value: string; text: string }
  /** The first match of a transcript result. Enter opens it at its part. */
  snippet?: Snippet
  /** The second match of the same session: a mouse link inside the option, not a keyboard stop. */
  extra?: Snippet & { sessionId: string; partUid: string; label: SessionLabel | undefined }
  /** "N more matches in this session": a mouse link that opens the session with the reader's find set to the text. */
  /** `nodeId`: the session node of the first snippet. The count covers the whole tree, and the reader's find searches one node, so the link opens the node that has matches. */
  more?: { text: string; rootId: string; nodeId: string; label: SessionLabel | undefined }
  /** Runs when the user picks the item. The palette closes first. */
  run: () => void
  /** Present when "Ask" (Shift+Enter) makes sense for the item. */
  ask?: AgentFocus
}

interface PaletteGroup {
  id: string
  label: string
  items: PaletteItem[]
}

function SnippetLine({ snippet, needle }: { snippet: Snippet; needle: string }) {
  return (
    <>
      {/* The kind sits on its own line: inside the 2-line clamp, a long subagent name could push the match onto a hidden third line (U10 review). */}
      <span className="result-kind result-kind-line">{snippet.kind}</span>
      <p className="result-snippet">
        <MarkedText value={snippet.text} needle={needle} split={wordStartPieces} />
      </p>
    </>
  )
}

/**
 * The inside of one option.
 * - `onLeave` closes the palette before an inner link navigates.
 * - Inner links have `tabIndex={-1}`: the input keeps the keyboard, and each result stays one stop (the user's steering).
 */
function OptionBody({ item, needle, onLeave }: { item: PaletteItem; needle: string; onLeave: () => void }) {
  if (item.look === ItemLook.Row)
    return (
      <>
        {item.icon ? <item.icon aria-hidden /> : null}
        <span className="palette-option-title">
          <MarkedText value={item.title} needle={needle} />
        </span>
        {item.meta ? <span className="palette-option-meta">{item.meta}</span> : null}
        {item.detail ? <span className="palette-option-detail">{item.detail}</span> : null}
      </>
    )
  return (
    <div className="result-compact">
      <span className="result-title">
        <HarnessMark harness={item.harness ?? ''} model={item.model ?? ''} title />{' '}
        <MarkedText value={item.title} needle={needle} />
      </span>
      <ResultFacts
        facts={item.facts ?? []}
        needle={needle}
        onTicketPick={onLeave}
        {...(item.time ? { time: item.time } : {})}
      />
      {item.snippet ? <SnippetLine snippet={item.snippet} needle={needle} /> : null}
      {item.extra ? (
        <SessionPreview title={item.extra.label?.title || item.title} facts={item.extra.label} tabIndex={-1}>
          <Link
            className="palette-sub"
            tabIndex={-1}
            to="/session/$id"
            params={{ id: item.extra.sessionId }}
            search={{ part: item.extra.partUid, q: needle }}
            onClick={(event) => {
              event.stopPropagation()
              onLeave()
            }}
          >
            <SnippetLine snippet={item.extra} needle={needle} />
          </Link>
        </SessionPreview>
      ) : null}
      {item.more ? (
        <SessionPreview title={item.more.label?.title || item.title} facts={item.more.label} tabIndex={-1}>
          <Link
            className="palette-more"
            tabIndex={-1}
            to="/session/$id"
            params={{ id: item.more.rootId }}
            search={
              item.more.nodeId && item.more.nodeId !== item.more.rootId
                ? { q: needle, node: item.more.nodeId }
                : { q: needle }
            }
            onClick={(event) => {
              event.stopPropagation()
              onLeave()
            }}
          >
            {item.more.text}
          </Link>
        </SessionPreview>
      ) : null}
    </div>
  )
}

const OPTION_CLASS: Readonly<Record<ItemLook, string>> = {
  [ItemLook.Row]: 'palette-option',
  [ItemLook.Result]: 'palette-hit',
}

/**
 * The ⌘K command palette (spec unified-explorer U1).
 * - A modal `<dialog>` (modern-web-guidance "dialog", Rule 1) with light dismiss ({@link useLightDismiss}), Esc, and focus return to the invoker.
 * - Touch screens and phones show a close button in place of the "Esc" hint (`palette.css`).
 * - Inside: the combobox pattern. The input owns focus and points at the active option with `aria-activedescendant`; options sit in one `listbox` with labeled groups.
 * - Sources: pages; sessions (`sessions_list.sql`) and transcript text at word starts (`command_search.sql`) within the global filters; tags, notes and threads from `/api/ai/*`.
 * - Results (spec U10, with the user's later steering): a compact form of the Search page card, one keyboard stop each. A transcript result is one top-level session: the title, the facts line, up to {@link SNIPPETS_PER_SESSION} snippets cut around the match, and "N more matches in this session".
 * - Titles come from `session_labels.sql` and the shared title rule (`data/session-label.ts`), so a session with no title still says where it came from.
 * - Enter opens the active item (a match opens at its part). Shift+Enter, or the footer button, runs "Ask" with the item as focus. "Search all transcripts" is the first item when there is text.
 *
 * <agent>Size, full screen under 720 px and the result rows: `./palette.css` (it outranks the base `.palette` rules in `shell/shell.css`, which this lane does not own).</agent>
 */
export function CommandPalette() {
  const open = usePaletteOpen()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const optionPrefix = useId()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const debounced = useDebounced(query.trim())
  const navigate = useNavigate()
  const askAbout = useAskAbout()
  const filters = useGlobalFilters()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      setQuery('')
      setActiveIndex(0)
      dialog.showModal()
    } else if (!open && dialog.open) dialog.close()
  }, [open])

  const sessions = usePaletteSessions(debounced, open)
  const transcript = usePaletteMatches(debounced, open)
  const saved = useSavedItems(open)

  const matchSessions = useMemo(
    () => groupBySession(transcript.data?.rows ?? []).slice(0, MATCH_SESSION_LIMIT),
    [transcript.data],
  )
  const matchLabelIds = useMemo(
    () =>
      labelIds(
        matchSessions.flatMap((group) => [
          group.rootId,
          ...group.matches.slice(0, SNIPPETS_PER_SESSION).map((row) => row.session_id),
        ]),
      ),
    [matchSessions],
  )
  const sessionLabelIds = useMemo(() => labelIds((sessions.data ?? []).map((row) => row.session_id)), [sessions.data])
  const matchLabels = usePaletteLabels(matchLabelIds, open)
  const sessionLabels = usePaletteLabels(sessionLabelIds, open)

  const close = () => setPaletteOpen(false)
  const dismiss = useLightDismiss()
  /** Sets `?ask=` on the CURRENT route: the path, the filters and the view's keys stay (spec U1b, Router). */
  const openAsk = (thread: string) => {
    setDockOpen(true)
    void navigate({ to: '.', search: (previous) => withAsk(previous, thread) as never, resetScroll: false })
  }

  const groups = useMemo<PaletteGroup[]>(() => {
    const needle = debounced
    const list: PaletteGroup[] = []
    const labelOf = (id: string): SessionLabel | undefined => matchLabels.data?.get(id) ?? sessionLabels.data?.get(id)

    if (needle) {
      list.push({
        id: 'actions',
        label: 'Search',
        items: [
          {
            id: 'action:search',
            look: ItemLook.Row,
            icon: TextSearchIcon,
            title: `Search all transcripts for “${needle}”`,
            detail: 'Opens the Search page',
            run: () => void navigate({ to: '/search', search: { q: needle } }),
          },
        ],
      })
    }

    const pages: PaletteItem[] = [
      ...NAV_ITEMS.map((item) => ({
        id: `page:${item.to}`,
        look: ItemLook.Row,
        icon: item.icon,
        title: item.label,
        run: () => void navigate({ to: item.to }),
      })),
      {
        id: 'page:/ask',
        look: ItemLook.Row,
        icon: MessageSquareTextIcon,
        title: 'Ask',
        detail: 'Opens the chat panel next to this page',
        run: () => setDockOpen(true),
      },
      {
        id: 'page:classic',
        look: ItemLook.Row,
        icon: HistoryIcon,
        title: 'Classic app',
        detail: 'The old version of this app',
        run: () => window.location.assign(CLASSIC_HREF),
      },
    ].filter((item) => !needle || matches(item.title, needle))
    if (pages.length) list.push({ id: 'pages', label: 'Pages', items: pages })

    const sessionItems = (sessions.data ?? []).map<PaletteItem>((row) => {
      const label = labelOf(row.session_id)
      const title = label?.title ?? cleanTitle(row.title || 'Untitled session', 160)
      return {
        id: `session:${row.session_id}`,
        look: ItemLook.Result,
        title,
        harness: label?.harness ?? '',
        model: label?.model ?? '',
        facts: factsLine({
          tickets: label?.tickets ?? [],
          project: label?.project ?? row.project,
          place: label?.place ?? row.git_branch,
        }),
        time: { value: row.last_ts, text: formatWhen(row.last_ts) },
        run: () => void navigate({ to: '/session/$id', params: { id: row.session_id } }),
        ask: {
          kind: AgentFocusKind.Session,
          title,
          queryName: 'sessions_list',
          params: { session_id: row.session_id },
        },
      }
    })
    if (sessionItems.length) list.push({ id: 'sessions', label: 'Sessions', items: sessionItems })

    /** Transcript results wait for their titles, so a row never shows "Session <id>" and then changes. A failed labels call shows the fallback. */
    const titlesReady =
      matchLabelIds === '' || matchLabels.isError || (matchLabels.data !== undefined && !matchLabels.isPlaceholderData)
    const matchItems = (titlesReady ? matchSessions : []).flatMap(({ rootId, matches: rows }) => {
      const [first, second] = rows
      if (!first) return []
      const root = labelOf(rootId)
      const title = root?.title ?? 'Untitled session'
      const snippetOf = (row: typeof first): Snippet => ({
        kind: matchKind(row, labelOf(row.session_id)),
        text: cutAroundMatch(row.snippet, needle),
      })
      const hidden = first.session_matches
        ? first.session_matches - rows.slice(0, SNIPPETS_PER_SESSION).length
        : undefined
      return [
        {
          id: `match:${rootId}`,
          look: ItemLook.Result,
          title,
          harness: root?.harness ?? '',
          facts: factsLine({
            tickets: root?.tickets ?? [],
            project: root?.project || first.project,
            place: root?.place ?? '',
          }),
          time: { value: first.ts, text: formatWhen(first.ts) },
          snippet: snippetOf(first),
          ...(second
            ? {
                extra: {
                  ...snippetOf(second),
                  sessionId: second.session_id,
                  partUid: second.part_uid,
                  label: labelOf(second.session_id),
                },
              }
            : {}),
          ...(hidden === undefined || hidden > 0
            ? { more: { text: moreText(hidden), rootId, nodeId: first.session_id, label: labelOf(first.session_id) } }
            : {}),
          run: () =>
            void navigate({
              to: '/session/$id',
              params: { id: first.session_id },
              search: { part: first.part_uid, q: needle },
            }),
          ask: {
            kind: AgentFocusKind.Search,
            title: `Match for “${needle}” in ${title}`,
            queryName: 'command_search',
            params: { q: needle, session_id: first.session_id, part_uid: first.part_uid },
            summary: first.snippet.slice(0, 300),
          },
        } satisfies PaletteItem,
      ]
    })
    if (matchItems.length) {
      const total = transcript.data?.total ?? 0
      list.push({
        id: 'matches',
        label: total ? `Transcript text (${formatNumber(total)} matching parts)` : 'Transcript text',
        items: matchItems,
      })
    }

    if (needle) {
      const tags = (saved.tags.data ?? []).filter((tag) => matches(tag.tag, needle)).slice(0, GROUP_LIMIT)
      if (tags.length)
        list.push({
          id: 'tags',
          label: 'Tags',
          items: tags.map((tag) => ({
            id: `tag:${tag.tag}`,
            look: ItemLook.Row,
            icon: HashIcon,
            title: tag.tag,
            detail: `${formatNumber(tag.sessions)} ${tag.sessions === 1 ? 'session' : 'sessions'}`,
            run: () => void navigate({ to: '/sessions', search: { tag: tag.tag } }),
            ask: {
              kind: AgentFocusKind.Card,
              title: `Tag ${tag.tag}`,
              summary: `${tag.sessions} sessions, ${tag.parts} parts carry this tag.`,
            },
          })),
        })
      const notes = (saved.notes.data ?? [])
        .filter((note) => matches(`${note.title} ${note.body}`, needle))
        .slice(0, GROUP_LIMIT)
      if (notes.length)
        list.push({
          id: 'notes',
          label: 'Notes',
          items: notes.map((note) => ({
            id: `note:${note.noteId}`,
            look: ItemLook.Row,
            icon: StickyNoteIcon,
            title: note.title || cleanTitle(note.body, 100),
            detail: `${note.kind} note`,
            meta: formatWhen(note.createdAt),
            run: () =>
              void (note.sessionId
                ? navigate({
                    to: '/session/$id',
                    params: { id: note.sessionId },
                    search: note.partUid ? { part: note.partUid } : {},
                  })
                : navigate({ to: '/saved' })),
            ask: { kind: AgentFocusKind.Card, title: note.title || 'Saved note', summary: note.body.slice(0, 400) },
          })),
        })
      const threads = (saved.threads.data ?? []).filter((thread) => matches(thread.title, needle)).slice(0, GROUP_LIMIT)
      if (threads.length)
        list.push({
          id: 'threads',
          label: 'Ask threads',
          items: threads.map((thread) => ({
            id: `thread:${thread.threadId}`,
            look: ItemLook.Row,
            icon: BookmarkIcon,
            title: thread.title || 'Untitled thread',
            detail: thread.archived ? 'Archived thread' : 'Thread',
            meta: formatWhen(thread.updatedAt),
            run: () => openAsk(thread.threadId),
          })),
        })
    }
    return list
  }, [
    debounced,
    sessions.data,
    transcript.data,
    matchSessions,
    matchLabelIds,
    matchLabels.data,
    matchLabels.isPlaceholderData,
    matchLabels.isError,
    sessionLabels.data,
    saved.tags.data,
    saved.notes.data,
    saved.threads.data,
    navigate,
  ])

  const items = useMemo(() => groups.flatMap((group) => group.items), [groups])
  const active = items[Math.min(activeIndex, items.length - 1)]
  const optionId = (item: PaletteItem) => `${optionPrefix}${item.id.replace(/[^\w-]/g, '_')}`

  const activeId = active ? optionId(active) : undefined

  useEffect(() => setActiveIndex(0), [debounced])
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return
    close()
    item.run()
  }
  const askItem = (item: PaletteItem | undefined) => {
    if (!item?.ask) return
    close()
    askAbout(item.ask)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (items.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((index) => (Math.min(index, items.length - 1) + step + items.length) % items.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) askItem(active)
      else runItem(active)
    }
  }

  const loading = sessions.isFetching || transcript.isFetching || matchLabels.isFetching || sessionLabels.isFetching
  const typing = query.trim() !== debounced
  const resultCount = items.length
  const statusText = useDebounced(debounced ? `${resultCount} ${resultCount === 1 ? 'result' : 'results'}` : '', 600)

  return (
    <dialog ref={dialogRef} className="palette" aria-label="Go to" {...dismiss} onClose={() => setPaletteOpen(false)}>
      <div className="palette-head">
        <SearchIcon aria-hidden />
        <input
          ref={inputRef}
          className="palette-input"
          type="text"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          aria-describedby={`${listId}-scope`}
          placeholder="Find a page, session, transcript text, tag, note or thread"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {loading || typing ? <Spinner label="Searching" className="palette-spinner" /> : null}
        <kbd className="key">Esc</kbd>
        <button type="button" className="icon-button palette-close" aria-label="Close Go to" onClick={close}>
          <XIcon aria-hidden />
        </button>
      </div>
      <p id={`${listId}-scope`} className="palette-scope">
        Within the filters: {describeFilters(filters)}.
        {debounced && debounced.length < TRANSCRIPT_MIN_CHARS
          ? ` Type ${TRANSCRIPT_MIN_CHARS} characters to search transcript text.`
          : ''}
      </p>
      <div id={listId} role="listbox" aria-label="Results" className="palette-list">
        {groups.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`${listId}-${group.id}`} className="palette-group">
            <div id={`${listId}-${group.id}`} role="presentation" className="palette-group-label">
              {group.label}
            </div>
            {group.items.map((item) => {
              const selected = item === active
              return (
                <div
                  key={item.id}
                  id={optionId(item)}
                  role="option"
                  aria-selected={selected}
                  className={OPTION_CLASS[item.look]}
                  onPointerMove={() => {
                    if (!selected) setActiveIndex(items.indexOf(item))
                  }}
                  onClick={() => runItem(item)}
                >
                  <OptionBody item={item} needle={debounced} onLeave={close} />
                </div>
              )
            })}
          </div>
        ))}
        {debounced && !loading && !typing && items.length === 0 ? (
          <p className="palette-empty">Nothing matches “{debounced}” within the filters.</p>
        ) : null}
      </div>
      <div className="palette-foot">
        <span className="palette-keys inline-flex items-center gap-1">
          <kbd className="key">↑</kbd>
          <kbd className="key">↓</kbd> to move
        </span>
        <span className="palette-keys inline-flex items-center gap-1">
          <kbd className="key">
            <CornerDownLeftIcon aria-hidden className="size-3" />
          </kbd>{' '}
          to open
        </span>
        <button
          type="button"
          className="text-button inline-flex items-center gap-1"
          disabled={!active?.ask}
          onClick={() => askItem(active)}
        >
          Ask
          <kbd className="key">⇧</kbd>
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      <p role="status" className="visually-hidden">
        {statusText}
      </p>
    </dialog>
  )
}
