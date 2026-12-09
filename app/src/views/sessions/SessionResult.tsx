import '../../shell/results/results.css'
import './session-result.css'
import { Link } from '@tanstack/react-router'
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { oneLine, shortId } from '../../data/format'
import { useGlobalFilters } from '../../data/client'
import { type ProjectLinkSettings, repoUrl, useProjectSettings } from '../../data/project-links'
import { type SessionCard, SnippetSource, TicketsSource, useSessionCards } from '../../data/session-cards'
import { snippetText } from '../../shell/agents/agent-line-model'
import { AgentCardHost, AgentLine } from '../../shell/agents/AgentLine'
import { GitHubMark, HarnessMark } from '../../shell/agents/AgentMarks'
import { applyFilterPatch, FilterOrigin, pickFilters } from '../../shell/filters'
import { returnFocusProps } from '../../shell/focus'
import { armSharedElement, SharedElement, useSharedElement } from '../../shell/motion'
import { OriginChip, OutlierFlag } from '../../shell/tokens/tokens'
import { MarkdownSnippet } from '../../shell/markdown/MarkdownSnippet'
import { setPendingTitle } from '../session/pending-title'
import { SessionView } from '../session/search'
import { type SessionLinks, SessionProperties } from './SessionProperties'
import { EmptyValue } from '../../shell/results/EmptyValue'

/** A row of `sessions_list.sql` or `sessions_by_tag.sql`. */
export type SessionRow = Readonly<Record<string, unknown>>

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The title that a row shows: the query title on one line (160 characters), else "Session 1a2b3c4d…". */
export const sessionTitle = (row: SessionRow): string =>
  text(row.title) ? oneLine(row.title, 160) : `Session ${shortId(text(row.session_id))}`

/** A plain left click without modifier keys: the app handles it; other clicks keep the browser's link behavior. */
export const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** The chip text of each outlier flag, and the metric that its hover text names. The value itself is in the same row, in its own column. */
const FLAG_TEXT: Readonly<Record<OutlierFlag, { short: string; metric: string }>> = {
  [OutlierFlag.AvgContext]: { short: 'Context', metric: 'Average context' },
  [OutlierFlag.Requests]: { short: 'Requests', metric: 'Requests' },
  [OutlierFlag.CacheReads]: { short: 'Cache', metric: 'Cache reads' },
  [OutlierFlag.ToolErrors]: { short: 'Errors', metric: 'Tool errors' },
}

const isOutlierFlag = (value: unknown): value is OutlierFlag =>
  typeof value === 'string' && Object.hasOwn(FLAG_TEXT, value)

/** The outlier flags of a row that the list knows. */
const outlierFlags = (row: SessionRow): OutlierFlag[] =>
  Array.isArray(row.flags) ? row.flags.filter(isOutlierFlag) : []

/** The outlier flags as short chips on the tag line. Each chip opens the session at its anatomy view, as `FlagChips` does on other pages. */
function CompactFlags({ flags, sessionId }: { flags: readonly OutlierFlag[]; sessionId: string }) {
  if (flags.length === 0) return null
  return (
    <span className="sr-flags">
      <span className="visually-hidden">Above the 95th percentile: </span>
      {flags.map((flag) => (
        <Link
          key={flag}
          className="chip flag-chip"
          to="/session/$id"
          params={{ id: sessionId }}
          search={{ view: SessionView.Anatomy }}
          title={`${FLAG_TEXT[flag].metric} above the 95th percentile`}
        >
          {FLAG_TEXT[flag].short}
        </Link>
      ))}
    </span>
  )
}

/** The load state of the cards of a page: `pending` shows placeholders in the agent line and the footer list values. */
export const CardState = {
  Pending: 'pending',
  Ready: 'ready',
} as const
export type CardState = (typeof CardState)[keyof typeof CardState]

export interface SessionResultProps {
  row: SessionRow
  /** The card of the row's session from {@link useSessionCards}. */
  card: SessionCard | undefined
  cardState: CardState
  /** `settingsFor(project)` of `useProjectSettings`. */
  settings: ProjectLinkSettings
  /** The origin chip for a list that mixes origins. */
  showOrigin: boolean
  /** False: no outlier flags (a list without 95th-percentile columns). */
  showFlags?: boolean
  /** The id of the title link. The Sessions table names its row header with it (`aria-labelledby`), so the row header is the title alone. */
  titleId?: string
  /**
   * Items at the start of the tag line, before the origin chip and the flags.
   * - The Sessions page: the group control of a grouped row (`GroupToggle`).
   * - Home "Largest sessions": the fresh-tokens chip.
   */
  lead?: ReactNode
}

/**
 * The header zone of a session (spec v05 section 1): the title line, the tag line, then the agent line. The description ({@link SessionDescription}) and the properties ({@link SessionFooter}) are the next zones, under the whole row.
 * - The title stands alone on its line, so no chip takes its width (owner, REQUEST.md follow-ups 4 and 16).
 * - The tag line holds the `lead` items, the origin chip and the outlier flags. It shows only when it has one of them, at every width and in every host.
 * - Every line keeps its height while the cards load and when a part is empty, so a row has one height before and after the cards (session-result.css).
 * - Source order and visual order are the same: title, tags, then agent line.
 * - Inner links, chips and segments stay their own targets above the stretched title link (modern-web-guidance "card", clickable cards with independent actions).
 * - Every external link comes from the helpers of `data/project-links.ts`. The snippet, the title and every name render as text, never as HTML or Markdown.
 * <agent>The Sessions list renders it in a `<th scope="row" aria-labelledby={titleId}>`; {@link SessionResultList} renders it in a list item (Home "Sessions"). The host gives it the card map through {@link AgentCardHost} (`shell/agents/AgentLine.tsx`). The Sessions list puts {@link SessionFooter} in the second row of the session's `<tbody>`.</agent>
 */
export function SessionResult({ row, card, showOrigin, showFlags = true, titleId, lead }: SessionResultProps) {
  const id = text(row.session_id)
  const title = sessionTitle(row)
  const titleStyle = useSharedElement(SharedElement.SessionTitle, id)
  const flags = showFlags ? outlierFlags(row) : []
  const origin = showOrigin && typeof row.origin === 'string' && row.origin !== ''

  return (
    <div className="session-result">
      <span className="sr-title-line">
        <Link
          id={titleId}
          to="/session/$id"
          params={{ id }}
          className="sr-link results-title"
          style={titleStyle}
          {...returnFocusProps(id)}
          onClick={(event) => {
            if (!plainClick(event)) return
            setPendingTitle(id, text(row.title) ? title : '')
            armSharedElement(SharedElement.SessionTitle, id, event.currentTarget)
          }}
        >
          <span className="sr-title-mark">
            <HarnessMark
              harness={text(row.harness) || card?.main.harness || ''}
              model={text(row.model) || card?.main.models[0]?.model || ''}
              title
            />
          </span>{' '}
          <span className="sr-title-text">{title}</span>
        </Link>
      </span>
      {lead || origin || flags.length ? (
        <span className="sr-tag-line">
          {lead}
          {origin ? <OriginChip origin={row.origin} automation={row.automation} /> : null}
          <CompactFlags flags={flags} sessionId={id} />
        </span>
      ) : null}
      <AgentLine card={card} />
    </div>
  )
}

/** The description text of a session, or `''` for none: the card's snippet after {@link snippetText}. */
export const descriptionText = (row: SessionRow, card: SessionCard | undefined): string =>
  card ? snippetText(card.snippet, card.snippet_source, text(row.title)) : ''

/** A slash command at the start of a prompt (`/fix-issue SHOP-12`): noise in a description. */
const LEADING_COMMAND = /^\/[\w:.-]+[ \t]+/

/**
 * The Markdown of a description, or `''` to show the plain text: `snippet_md` when the card has it and the plain text did not lose a repeated title (it then starts with "…").
 */
function descriptionMarkdown(card: SessionCard, plain: string): string {
  if (!card.snippet_md || plain.startsWith('…')) return ''
  return card.snippet_source === SnippetSource.Summary ? card.snippet_md : card.snippet_md.replace(LEADING_COMMAND, '')
}

/**
 * Renders its Markdown only when the zone comes within 600 px of the screen (an `IntersectionObserver`): Markdown for 100 rows cost about 290 ms more than plain text (measured, 3 runs at 1440 px).
 * - Until then the zone shows the plain text. At the switch it keeps the height that the plain text had, so nothing moves.
 * - `eager`: render the Markdown at once (the first rows of a page, and Home).
 */
function useNearScreen(eager: boolean): {
  ref: React.RefObject<HTMLDivElement | null>
  near: boolean
  lock: number | null
} {
  const ref = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ near: boolean; lock: number | null }>({ near: eager, lock: null })
  useEffect(() => {
    const element = ref.current
    if (state.near || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        setState({ near: true, lock: element.getBoundingClientRect().height })
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [state.near])
  return { ref, near: state.near, lock: state.lock }
}

/**
 * The description zone of a session (spec v04 and the owner's "use streamdown"): the snippet as compact Markdown ({@link MarkdownSnippet}), up to 3 lines, at most 110ch wide.
 * - No `title`: the browser tooltip covered the text below it (spec v05 section 4). With no `snippet_md`, or when the plain text cut a repeated title, the plain text shows.
 * - Renders nothing with no snippet: the session then has no description zone.
 * - Away from the screen it shows the plain text until it comes near ({@link useNearScreen}).
 */
export function SessionDescription({
  row,
  card,
  eager = true,
}: {
  row: SessionRow
  card: SessionCard | undefined
  eager?: boolean
}) {
  const plain = descriptionText(row, card)
  const markdown = card && plain ? descriptionMarkdown(card, plain) : ''
  const { ref, near, lock } = useNearScreen(eager || markdown === '')
  if (!plain || !card) return null
  return (
    <div
      ref={ref}
      className="sr-desc"
      {...(card.snippet_source === SnippetSource.Summary ? { 'data-summary': '' } : {})}
      {...(lock !== null ? { style: { blockSize: lock } } : {})}
    >
      {markdown && near ? <MarkdownSnippet text={markdown} /> : <p>{plain}</p>}
    </div>
  )
}

/** The links of a session from its card, or `null` while the cards load. With no card after the load, every list value shows the empty value ({@link EmptyValue}). */
function sessionLinks(
  card: SessionCard | undefined,
  cardState: CardState,
  settings: ProjectLinkSettings,
): SessionLinks | null {
  if (!card && cardState === CardState.Pending) return null
  return {
    tickets: card?.tickets ?? [],
    promptTickets: card?.tickets_source === TicketsSource.Prompt,
    prRefs: card?.pr_refs ?? [],
    prCount: card?.pr_count ?? 0,
    otherRefs: card?.other_pr_refs ?? [],
    otherCount: card?.other_pr_count ?? 0,
    tags: card?.tags ?? [],
    settings,
    projectRepo: settings.detected_repo || settings.repo_url || card?.repo || '',
  }
}

/**
 * The footer of a session (spec v02 section 3): the six properties as a band of cells, under the body and across the full width of the row.
 * - Project, Branch and Host come from the list row and show at once; Tickets, Pull requests and Tags wait for the card ({@link SessionProperties}).
 * - The footer has its own links: the stretched title link of the body does not cover it.
 */
export function SessionFooter({
  row,
  card,
  cardState,
  settings,
}: Pick<SessionResultProps, 'row' | 'card' | 'cardState' | 'settings'>) {
  const project = text(row.project)
  const repo = repoUrl(settings)
  return (
    <SessionProperties
      branch={text(row.git_branch) || text(row.worktree)}
      host={text(row.host)}
      links={sessionLinks(card, cardState, settings)}
      project={
        project ? (
          <>
            <Link
              className="sr-project sr-cut"
              to="/sessions"
              search={(previous) => applyFilterPatch(pickFilters(previous), { project }) as never}
              title={`Show the sessions of ${project}`}
            >
              {settings.alias || project}
            </Link>
            {repo ? (
              <a className="sr-repo" href={repo} target="_blank" rel="noreferrer" title={repo}>
                <GitHubMark />
                <span className="visually-hidden">Repository (opens in a new tab)</span>
              </a>
            ) : null}
          </>
        ) : (
          <EmptyValue />
        )
      }
    />
  )
}

/**
 * Session rows with no stat columns, for a card on another page (Home "Sessions"): a list of {@link SessionResult}s that loads their cards in one call.
 * - Each item holds the header, the description and the footer of a session. The items show only with their cards (spec v04); until then each is a quiet block. The snippet line hides when the list is narrower than 560 px (session-result.css `@container session-results`).
 * - The origin chip shows when the global origin filter is "all".
 */
export function SessionResultList({
  rows,
  label,
  lead,
  showOrigin: originShown,
}: {
  rows: readonly SessionRow[]
  label: string
  /** The origin chip. Default: shown when the global origin filter is "all". A page that ignores the filters sets it. */
  showOrigin?: boolean
  /**
   * The {@link SessionResultProps.lead} items of each row, for example the value that sets the order of the list.
   */
  lead?: (row: SessionRow) => ReactNode
}) {
  const ids = useMemo(() => rows.map((row) => text(row.session_id)), [rows])
  const cards = useSessionCards(ids)
  const { settingsFor } = useProjectSettings()
  const globalOrigin = useGlobalFilters().origin === FilterOrigin.All
  const showOrigin = originShown ?? globalOrigin
  const ready = ids.length === 0 || cards.isError || (cards.data !== undefined && !cards.isPlaceholderData)
  if (!ready) {
    return (
      <ul className="session-results" aria-label={label} aria-busy="true">
        {rows.map((row) => (
          <li key={text(row.session_id)} className="sr-waiting" />
        ))}
      </ul>
    )
  }
  return (
    <AgentCardHost cards={cards.data}>
      <ul className="session-results" aria-label={label}>
        {rows.map((row) => {
          const id = text(row.session_id)
          const card = cards.data?.get(id)
          const state = !card && cards.isFetching ? CardState.Pending : CardState.Ready
          const settings = settingsFor(text(row.project))
          return (
            <li key={id}>
              <SessionResult
                row={row}
                card={card}
                cardState={state}
                settings={settings}
                showOrigin={showOrigin}
                lead={lead?.(row)}
              />
              {descriptionText(row, card) ? (
                <div className="sr-desc-zone">
                  <SessionDescription row={row} card={card} />
                </div>
              ) : null}
              <SessionFooter row={row} card={card} cardState={state} settings={settings} />
            </li>
          )
        })}
      </ul>
    </AgentCardHost>
  )
}
