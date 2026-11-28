import { useQuery } from '@tanstack/react-query'
import { MessageSquareTextIcon } from 'lucide-react'
import { useId, useMemo } from 'react'
import { formatTime, parseTime } from '../../data/format'
import { fetchSessionNotes, newestSummary, noteKeys } from '../../data/notes'
import { AgentFocusKind, useAskAbout } from '../../shell/agent-context'
import { ClampedMarkdown } from './reader/widgets'

/** The summary clips after about this many lines behind "Read more" (spec U11: the user asked for 4 to 5). */
const SUMMARY_LINES = 5

/**
 * The newest saved summary of the node being read, under the session header (spec unified-explorer U11).
 * - No summary: only an "Ask for a summary" button, which opens the dock with this session as the focus. Its name differs from the header's "Ask about this session", because both show on the same page.
 * - A failed read (a 503 means the Ask module is not deployed) shows nothing, and the read does not retry.
 * - The dock's `save_note` card invalidates the notes, so a new summary shows without a reload ({@link noteKeys}).
 */
export function SessionSummary({ nodeId, title }: { nodeId: string; title: string }) {
  const askAbout = useAskAbout()
  const headingId = useId()
  const notes = useQuery({
    queryKey: noteKeys.session(nodeId),
    queryFn: ({ signal }) => fetchSessionNotes(nodeId, signal),
    retry: false,
  })
  const summary = useMemo(() => (notes.data ? newestSummary(notes.data) : null), [notes.data])
  if (!notes.isSuccess) return null
  if (!summary) {
    return (
      <p className="summary-ask">
        <button
          type="button"
          className="text-button ask-button"
          onClick={() =>
            askAbout({
              kind: AgentFocusKind.Session,
              title,
              summary: `Session ${nodeId}. It has no saved summary yet.`,
            })
          }
        >
          <MessageSquareTextIcon aria-hidden />
          Ask for a summary
        </button>
      </p>
    )
  }
  const saved = parseTime(summary.createdAt)
  return (
    <section className="session-summary" aria-labelledby={headingId}>
      <header className="session-summary-head">
        <h2 id={headingId}>Summary</h2>
        <span className="session-summary-date">
          Saved{' '}
          <time dateTime={Number.isNaN(saved) ? summary.createdAt : new Date(saved).toISOString()}>
            {formatTime(summary.createdAt)}
          </time>
        </span>
      </header>
      <ClampedMarkdown text={summary.body} lines={SUMMARY_LINES} subject="of the summary" />
    </section>
  )
}
