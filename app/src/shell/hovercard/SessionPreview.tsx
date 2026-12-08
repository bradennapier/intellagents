/** @packageDocumentation Session details from the row or label that supplied the link. */
import { InfoIcon } from 'lucide-react'
import type { ReactElement } from 'react'
import { useQuery } from '@tanstack/react-query'
import { sessionLinkTitle } from '../../data/link-labels'
import { sessionLinkLabelKey, type SessionLabel } from '../../data/session-label'
import { formatTime } from '../../data/format'
import { harnessLabel } from '../../gallery/format'
import { HarnessMark } from '../agents/AgentMarks'
import { useHoverCards } from '../phone'
import { pushSheet } from '../sheet/Sheet'
import { DetailsTooltip } from './DetailsTooltip'
import './session-preview.css'
import { useProjectSettings } from '../../data/project-links'

export interface SessionPreviewFacts {
  harness?: string | undefined
  project?: string | undefined
  place?: string | undefined
  started?: string | undefined
  model?: string | undefined
  tickets?: readonly string[] | undefined
  summary?: string | undefined
  subagent?: { type: string; description: string } | undefined
}

interface SessionPreviewProps {
  children: ReactElement
  title: string
  facts?: SessionPreviewFacts | undefined
  pendingId?: string | undefined
  tabIndex?: number | undefined
  /**
   * Replaces the details view in the hover card and the touch sheet.
   * - The element mounts only when the preview opens, so it can load data then (for example `TreeNodePreview`).
   */
  details?: ReactElement | undefined
}

/** The details view of a session preview: title, description and facts. */
export function SessionDetails({
  title,
  facts,
  pending,
}: Pick<SessionPreviewProps, 'title' | 'facts'> & { pending?: boolean }) {
  const { labelFor } = useProjectSettings()
  const rows = [
    ['Program', facts?.harness && harnessLabel(facts.harness)],
    ['Project', facts?.project && labelFor(facts.project).text],
    ['Branch or worktree', facts?.place],
    ['Started', facts?.started && formatTime(facts.started)],
    ['Model', facts?.model],
    ['Agent type', facts?.subagent?.type],
    ['Tickets', facts?.tickets?.slice(0, 5).join(', ')],
  ].filter(([, value]) => value)
  const summary = facts?.summary || facts?.subagent?.description
  return (
    <span className="hc-card session-preview">
      <strong className="hc-title">
        <HarnessMark harness={facts?.harness || ''} model={facts?.model ?? ''} title /> {title}
      </strong>
      {summary && summary !== title ? <span className="session-preview-summary">{summary}</span> : null}
      {rows.map(([label, value]) => (
        <span className="session-preview-row" key={label}>
          <span>{label}</span>
          <span>{value}</span>
        </span>
      ))}
      {!rows.length && !summary ? (
        <span>{pending ? 'Loading session details…' : 'No session details available.'}</span>
      ) : null}
    </span>
  )
}

/** The sheet can open while the link's title request is in flight. Observe that request until it finishes. */
function PendingDetails({ id, title, facts }: Pick<SessionPreviewProps, 'title' | 'facts'> & { id: string }) {
  const result = useQuery<SessionLabel | null>({ queryKey: sessionLinkLabelKey(id), enabled: false })
  return (
    <SessionDetails
      title={sessionLinkTitle(id, result.data?.title, title)}
      facts={result.data ?? facts}
      pending={result.isLoading}
    />
  )
}

/** The link keeps its own click handling. A separate touch button opens the same details. */
export function SessionPreview({ children, title, facts, pendingId, tabIndex, details }: SessionPreviewProps) {
  const hover = useHoverCards()
  const content = details ?? <SessionDetails title={title} facts={facts} pending={Boolean(pendingId)} />
  return (
    <>
      <DetailsTooltip trigger={children}>{content}</DetailsTooltip>
      {!hover ? (
        <button
          type="button"
          className="session-preview-info"
          tabIndex={tabIndex}
          aria-label={`Session details for ${title}`}
          aria-haspopup="dialog"
          onClick={(event) => {
            event.stopPropagation()
            pushSheet({
              title: 'Session details',
              content: !details && pendingId ? <PendingDetails id={pendingId} title={title} facts={facts} /> : content,
            })
          }}
        >
          <InfoIcon aria-hidden />
        </button>
      ) : null}
    </>
  )
}
