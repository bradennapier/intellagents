/** @packageDocumentation Session links read the current title and share one title request across each render batch. */
import { useQuery } from '@tanstack/react-query'
import type { ComponentProps } from 'react'
import { SessionPreview } from '../shell/hovercard/SessionPreview'
import { HarnessMark } from '../shell/agents/AgentMarks'
import { useFollowLink } from '../shell/dock/follow-link'
import { appHref } from '../shell/nav'
import { runSavedQuery } from './client'
import { sessionLinkTitle } from './link-labels'
import { labelIds, labelsById, sessionLinkLabelKey, SESSION_LABELS_QUERY, type SessionLabel } from './session-label'

type WaitingLabel = { resolve: (label: SessionLabel | undefined) => void; reject: (error: unknown) => void }
const waiting = new Map<string, WaitingLabel[]>()
const LABEL_BATCH_SIZE = 100
let loading = false

/** Drain large tables one batch at a time. New links can join the queue during a request. */
async function flushLabels() {
  while (waiting.size) {
    const ids = [...waiting.keys()].slice(0, LABEL_BATCH_SIZE)
    try {
      const labels = labelsById((await runSavedQuery(SESSION_LABELS_QUERY, { ids: labelIds(ids) })).rows)
      for (const id of ids) for (const request of waiting.get(id) ?? []) request.resolve(labels.get(id))
    } catch (error) {
      for (const id of ids) for (const request of waiting.get(id) ?? []) request.reject(error)
    } finally {
      for (const id of ids) waiting.delete(id)
    }
  }
  loading = false
}

function loadLabel(id: string): Promise<SessionLabel | undefined> {
  if (id.includes(',')) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    const requests = waiting.get(id) ?? []
    requests.push({ resolve, reject })
    waiting.set(id, requests)
    if (!loading) {
      loading = true
      setTimeout(() => {
        void flushLabels()
      }, 0)
    }
  })
}

/** The facts of a linked session for its link text and mark ({@link useSessionLink}). */
export interface SessionLinkFacts {
  facts: SessionLabel | { harness: string } | undefined
  /** The session id while its label loads, else `undefined`. */
  pendingId: string | undefined
  title: string
  harness: string
  /** The main model of the session, for the vendor mark of the session (`HarnessMark`). `''` until the label loads. */
  model: string
}

export function useSessionLink(sessionId: string | undefined, fallback?: string, harness?: string): SessionLinkFacts {
  const result = useQuery({
    queryKey: sessionLinkLabelKey(sessionId),
    queryFn: () => (sessionId ? loadLabel(sessionId).then((label) => label ?? null) : null),
    enabled: !!sessionId,
  })
  return {
    facts: result.data ?? (harness ? { harness } : undefined),
    pendingId: result.isLoading ? sessionId : undefined,
    title: sessionLinkTitle(sessionId ?? '', result.data?.title, fallback),
    harness: result.data?.harness || harness || '',
    model: result.data?.model ?? '',
  }
}

export function SessionLinkText({
  sessionId,
  title,
  harness,
}: {
  sessionId: string
  title?: string | undefined
  harness?: string | undefined
}) {
  const link = useSessionLink(sessionId, title, harness)
  return (
    <>
      <HarnessMark harness={link.harness} model={link.model} title /> {link.title}
    </>
  )
}

type SessionLinkProps = Omit<ComponentProps<'a'>, 'href' | 'title' | 'children'> & {
  sessionId: string
  title?: string | undefined
  harness?: string | undefined
  search?: Readonly<Record<string, string | undefined>> | undefined
}

/** A normal anchor preserves modified clicks. Plain clicks use the app's existing navigation rules. */
export function SessionLink({ sessionId, title, harness, search, onClick, ...props }: SessionLinkProps) {
  const follow = useFollowLink()
  const link = useSessionLink(search?.node || sessionId, title, harness)
  const params = new URLSearchParams(
    Object.entries(search ?? {}).flatMap(([key, value]) => (value ? [[key, value]] : [])),
  )
  const href = appHref(`/session/${encodeURIComponent(sessionId)}${params.size ? `?${params}` : ''}`)
  return (
    <SessionPreview title={link.title} facts={link.facts} pendingId={link.pendingId} tabIndex={props.tabIndex}>
      <a
        {...props}
        href={href}
        onClick={(event) => {
          onClick?.(event)
          follow(event, href)
        }}
      >
        <HarnessMark harness={link.harness} model={link.model} title /> {link.title}
      </a>
    </SessionPreview>
  )
}

export const isSessionColumn = (name: string) => name === 'session_id' || name === 'root_session_id'

/** A row can describe a child and link to its root in a different column. */
export function TableSessionLink({ id, row }: { id: string; row: Readonly<Record<string, unknown>> }) {
  const own = !row.session_id || row.session_id === id
  return (
    <SessionLink
      sessionId={id}
      title={own && typeof row.title === 'string' ? row.title : undefined}
      harness={own && typeof row.harness === 'string' ? row.harness : undefined}
    />
  )
}
