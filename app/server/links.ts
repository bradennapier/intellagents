import { z } from 'zod'
import { LinkView, SavedTab, type LinkOutput } from '../shared/contract'
import { ThreadScope } from '../shared/threads'
import { RequestError } from './errors'
import sessionLabelsSql from '../../queries/session_labels.sql?raw'
import { labelsById } from '../src/data/session-label'
import { meaningfulSessionTitle, sessionLinkTitle } from '../shared/session-link-title'
import type { ClickHouseClient } from './clickhouse'
import { AiTable } from './constants'

/**
 * Origin of every explorer link. The model never sees another host.
 * - Set `EXPLORER_PUBLIC_ORIGIN` when the explorer runs on another host, for example `https://explorer.example.com`.
 * - The default is the local explorer server (`explorer/server.mjs` listens on port 8080).
 * @see `SITE_ORIGIN` in `app/src/site-origin.ts`: the client reads `VITE_EXPLORER_PUBLIC_ORIGIN` for the same value.
 */
export const EXPLORER_ORIGIN: string =
  process.env.EXPLORER_PUBLIC_ORIGIN?.replace(/\/+$/, '') || 'http://localhost:8080'

/** URL layouts of the explorer. */
export const LinkStyle = {
  /** Before U5: the old explorer's hash routes at `/` (`#/session/<id>?…`), and the new app under `/app/`. Links in old notes still work: the app rewrites `/#/…` and the server answers 308 for `/app/…`. */
  Classic: 'classic',
  /** The unified explorer at `/` (`/session/<id>?…`). Compare and query pages stay at `/classic/#/…`. */
  Unified: 'unified',
} as const
export type LinkStyle = (typeof LinkStyle)[keyof typeof LinkStyle]

/**
 * The link style that `link_to` uses on the live server: {@link LinkStyle.Unified} since the unified-explorer U5 cut-over.
 * - Rollback of U5 (the old explorer back at `/`) must switch this back to {@link LinkStyle.Classic}.
 * @see the unified-explorer spec, step U5 (not published, see `docs/specs/README.md`)
 */
export const CURRENT_LINK_STYLE: LinkStyle = LinkStyle.Unified

const optionalText = z.string().max(500).optional()

/**
 * Global filters of every explorer page. Empty values are dropped.
 * <agent>Mirrors `FILTER_KEYS` in `explorer/public/core.js:51` and in `src/shell/filters.ts`, in the same order. `links.test.ts` fails when the lists differ.</agent>
 */
export const linkFiltersSchema = z.object({
  range: optionalText,
  from: optionalText,
  to: optionalText,
  origin: optionalText,
  project: optionalText,
  host: optionalText,
  harness: optionalText,
  client: optionalText,
  model: optionalText,
  ticket: optionalText,
  pr: optionalText,
})
export type LinkFilters = z.infer<typeof linkFiltersSchema>

/** Filter keys in URL order. */
export const LINK_FILTER_KEYS = linkFiltersSchema.keyof().options

/** Input of `link_to`, and of {@link buildLink} without `label`. */
export const linkInputSchema = z.object({
  view: z.enum(LinkView),
  /** Required for the session view. */
  sessionId: optionalText,
  /** The selected session node. The URL still opens its root session. */
  nodeId: optionalText,
  /** The `part_uid` to open the transcript at. */
  partUid: optionalText,
  /** Text to mark in the transcript. */
  find: optionalText,
  /** Search text: full-text search for the search view, the list search for the sessions view. */
  q: optionalText,
  /** Part kind filter of the search view. */
  kind: optionalText,
  metric: optionalText,
  dim: optionalText,
  split: optionalText,
  /** Required for the query view: the saved query name. */
  queryName: optionalText,
  threadId: optionalText,
  tab: z.enum(SavedTab).optional(),
  tag: optionalText,
  filters: linkFiltersSchema.optional(),
  /** The destination title. Session links read the stored title and use this only when that title is unavailable. */
  label: z.string().max(200).optional(),
})
export type LinkInput = z.infer<typeof linkInputSchema>
export type LinkTarget = Omit<LinkInput, 'label'>

/** `encodeURIComponent` that also encodes `!'()*`, so that a URL never closes a Markdown link. */
const encodeSegment = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

/** Query string with the non-empty filters first, then the non-empty extras. `URLSearchParams` encodes each value. */
function query(filters: LinkFilters | undefined, extra: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const key of LINK_FILTER_KEYS) {
    const value = filters?.[key]?.trim()
    if (value) params.set(key, value)
  }
  for (const [key, value] of Object.entries(extra)) if (value?.trim()) params.set(key, value.trim())
  const text = params.toString()
  return text ? `?${text}` : ''
}

function required(value: string | undefined, field: keyof LinkTarget, view: LinkView): string {
  const text = value?.trim()
  if (!text) throw new RequestError(`A ${view} link needs ${field}.`)
  return text
}

/** Hash route of the old explorer: `#/<path>?<filters and extras>`. */
function classicHash(target: LinkTarget): string {
  const { filters } = target
  switch (target.view) {
    case LinkView.Overview:
      return `#/${query(filters, {})}`
    /** The old Sessions page reads its text search from `q` (`explorer/public/pages.js:161`); the unified app reads `search`. */
    case LinkView.Sessions:
      return `#/sessions${query(filters, { q: target.q })}`
    case LinkView.Session:
      return `#/session/${encodeSegment(required(target.sessionId, 'sessionId', target.view))}${query(filters, { node: target.nodeId, part: target.partUid, q: target.find })}`
    case LinkView.Search:
      return `#/search${query(filters, { q: target.q, kind: target.kind })}`
    case LinkView.Compare:
      return `#/compare${query(filters, { metric: target.metric, dim: target.dim, split: target.split })}`
    case LinkView.Query:
      return `#/query/${encodeSegment(required(target.queryName, 'queryName', target.view))}${query(filters, {})}`
    case LinkView.Ask:
    case LinkView.Saved:
    case LinkView.Charts:
      throw new RequestError(`The old explorer has no ${target.view} view.`)
  }
}

/** Ask and Saved in either style. `appBase` is `/app/` before U5 and `/` after it. */
function appPath(target: LinkTarget, appBase: string): string | undefined {
  if (target.view === LinkView.Ask) return `${appBase}ask${query(undefined, { thread: target.threadId })}`
  if (target.view === LinkView.Saved) return `${appBase}saved${query(undefined, { tab: target.tab, tag: target.tag })}`
  return undefined
}

/**
 * Absolute explorer URL for one view.
 * - `classic`: the old explorer's hash routes. Ask, Saved and Charts go to `/app/`, without the global filters.
 * - `unified`: the new app's routes. Compare and query stay at `/classic/#/…`. Ask and Saved take no global filters.
 * - Sessions text search: `unified` writes `search` (`src/views/sessions/search.ts`), `classic` writes `q` (the old page's key).
 * - Unified param names must match the views' `search.ts` schemas. `links.test.ts` parses each link with them.
 * - Filters with an empty value are dropped. Every value is percent-encoded.
 * @throws {RequestError} When the session view has no `sessionId` or the query view has no `queryName`.
 */
export function buildLink(target: LinkTarget, style: LinkStyle = CURRENT_LINK_STYLE): string {
  if (style === LinkStyle.Classic) {
    if (target.view === LinkView.Charts) return `${EXPLORER_ORIGIN}/app/`
    return `${EXPLORER_ORIGIN}${appPath(target, '/app/') ?? `/${classicHash(target)}`}`
  }
  const { filters } = target
  const app = appPath(target, '/')
  if (app) return `${EXPLORER_ORIGIN}${app}`
  switch (target.view) {
    case LinkView.Charts:
      return `${EXPLORER_ORIGIN}/charts${query(filters, {})}`
    case LinkView.Overview:
      return `${EXPLORER_ORIGIN}/${query(filters, {})}`
    case LinkView.Sessions:
      return `${EXPLORER_ORIGIN}/sessions${query(filters, { search: target.q })}`
    case LinkView.Session:
      return `${EXPLORER_ORIGIN}/session/${encodeSegment(required(target.sessionId, 'sessionId', target.view))}${query(filters, { node: target.nodeId, part: target.partUid, q: target.find })}`
    case LinkView.Search:
      return `${EXPLORER_ORIGIN}/search${query(filters, { q: target.q, kind: target.kind })}`
    default:
      return `${EXPLORER_ORIGIN}/classic/${classicHash(target)}`
  }
}

/** Short link text when the model passes no label. */
export function defaultLinkLabel(target: LinkTarget): string {
  switch (target.view) {
    case LinkView.Overview:
      return 'Overview'
    case LinkView.Sessions:
      return target.q?.trim() ? `Sessions: ${target.q.trim()}` : 'Sessions'
    case LinkView.Session:
      return sessionLinkTitle(target.nodeId || target.sessionId || '')
    case LinkView.Search:
      return target.q?.trim() ? `Search: ${target.q.trim()}` : 'Search'
    case LinkView.Compare:
      return 'Compare'
    case LinkView.Query:
      return `Query: ${target.queryName?.trim() ?? ''}`
    case LinkView.Ask:
      return target.threadId ? 'Untitled thread' : 'Ask'
    case LinkView.Saved:
      return target.tag?.trim()
        ? `Tag: ${target.tag.trim()}`
        : target.tab === SavedTab.Dashboards
          ? 'Saved dashboards'
          : target.tab === SavedTab.Tags
            ? 'Saved tags'
            : 'Saved notes'
    case LinkView.Charts:
      return 'Charts'
  }
}

/** Link text stays on one line. Escape Markdown brackets, backslashes, and table separators. */
const escapeLabel = (label: string) =>
  label
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]|]/g, (char) => `\\${char}`)

/** The `link_to` result: the URL, its label and the Markdown link that the model copies into its answer. */
export function linkTo({ label, ...target }: LinkInput, style: LinkStyle = CURRENT_LINK_STYLE): LinkOutput {
  const url = buildLink(target, style)
  const text =
    target.view === LinkView.Session
      ? sessionLinkTitle(target.nodeId || target.sessionId || '', undefined, label)
      : target.view === LinkView.Ask
        ? (meaningfulSessionTitle(label, target.threadId || '') ?? defaultLinkLabel(target))
        : label?.replace(/\s+/g, ' ').trim() || defaultLinkLabel(target)
  return { url, label: text, markdown: `[${escapeLabel(text)}](${url})` }
}

/**
 * Read the same title facts as the app. A missing title never prevents navigation.
 * - `account` is the account of the chat. The title of a private Ask thread of another account never becomes a link label (`shared/threads.ts`).
 */
export async function resolvedLinkTo(
  input: LinkInput,
  reader: ClickHouseClient,
  signal?: AbortSignal,
  account?: string,
): Promise<LinkOutput> {
  if (input.view === LinkView.Session) {
    const id = input.nodeId?.trim() || input.sessionId?.trim()
    // Validate required destination fields before a database read.
    buildLink(input)
    if (!id) return linkTo(input)
    try {
      const labels = labelsById((await reader.query(sessionLabelsSql, { params: { ids: id }, signal })).rows, {
        timeZone: 'UTC',
      })
      return linkTo({ ...input, label: sessionLinkTitle(id, labels.get(id)?.title, input.label) })
    } catch (error) {
      signal?.throwIfAborted()
      return linkTo(input)
    }
  }
  if (input.view === LinkView.Ask && input.threadId) {
    try {
      const result = await reader.query(
        `SELECT title, owner, scope FROM ${AiTable.Threads} FINAL WHERE deleted = 0 AND thread_id = {threadId:String} LIMIT 1`,
        { params: { threadId: input.threadId }, signal },
      )
      const row = result.rows[0]
      const visible = row?.scope !== ThreadScope.Private || (account !== undefined && row.owner === account)
      const title = visible ? row?.title : undefined
      return linkTo({ ...input, ...(typeof title === 'string' && title.trim() ? { label: title } : {}) })
    } catch (error) {
      signal?.throwIfAborted()
      return linkTo(input)
    }
  }
  return linkTo(input)
}
