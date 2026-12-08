import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquareTextIcon, SparklesIcon } from 'lucide-react'
import { useEffect, useId, useMemo, useRef } from 'react'
import type { Note } from '../../../shared/contract'
import { formatTime, parseTime } from '../../data/format'
import {
  featuresAvailableKey,
  fetchFeaturesAvailable,
  fetchSessionNotes,
  newestSummary,
  noteKeys,
  writeSessionSummary,
} from '../../data/notes'
import { AgentFocusKind, useAskAbout } from '../../shell/agent-context'
import { MarkdownHtml } from '../../shell/markdown/safe-markdown'
import { ClampedMarkdown } from './reader/widgets'
import { isStale, SummaryButton, summaryButton } from './summary-model'

/** The summary clips after about this many lines behind "Read more". Ask can save a summary note of any length, so the clamp stays (spec ai-feature-followups M4). */
const SUMMARY_LINES = 12

const WRITE_TEXT = {
  [SummaryButton.Write]: 'Write summary',
  [SummaryButton.Refresh]: 'Refresh summary',
  [SummaryButton.Again]: 'Summarize again',
} as const

/**
 * The newest saved summary of the node being read, under the session header (spec unified-explorer U11, spec ai-feature-followups M4).
 * - The button comes from {@link summaryButton}: "Write summary", "Refresh summary" and "Summarize again" call the summary route for an owner of a project with a summary model. Other accounts get "Ask for a summary", which opens the dock. Its name differs from the header's "Ask about this session", because both show on the same page.
 * - A summary renders `<details>` as a disclosure ({@link MarkdownHtml.Disclosure}). A summary older than `lastActivity` gets a notice.
 * - A failed notes read (a 503 means the Ask module is not deployed) shows nothing, and the read does not retry. A failed features read gives "Ask for a summary".
 * - A failed write keeps the old summary and shows the error. The dock's `save_note` card invalidates the notes, so a summary from Ask shows without a reload ({@link noteKeys}).
 * <agent>The page mounts it with `key={nodeId}`, so the write state of one node never shows on another.</agent>
 */
export function SessionSummary({
  nodeId,
  title,
  project,
  lastActivity,
}: {
  nodeId: string
  title: string
  project: string
  /** The last activity of the node (ISO time). */
  lastActivity: string
}) {
  const askAbout = useAskAbout()
  const client = useQueryClient()
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const notes = useQuery({
    queryKey: noteKeys.session(nodeId),
    queryFn: ({ signal }) => fetchSessionNotes(nodeId, signal),
    retry: false,
  })
  const available = useQuery({
    queryKey: featuresAvailableKey(project),
    queryFn: ({ signal }) => fetchFeaturesAvailable(project, signal),
    retry: false,
  })
  const write = useMutation({
    mutationFn: () => writeSessionSummary(nodeId),
    onSuccess: (note) => {
      client.setQueryData<Note[]>(noteKeys.session(nodeId), (old) => [
        note,
        ...(old ?? []).filter((item) => item.noteId !== note.noteId),
      ])
      void client.invalidateQueries({ queryKey: noteKeys.session(nodeId) })
    },
  })
  const summary = useMemo(() => (notes.data ? newestSummary(notes.data) : null), [notes.data])
  /** The write button goes away or changes when the summary shows: the focus moves to the summary heading, not to the page. */
  useEffect(() => {
    if (write.isSuccess) headingRef.current?.focus()
  }, [write.isSuccess])
  if (!notes.isSuccess || available.isPending) return null
  const button = summaryButton(summary, lastActivity, available.data?.sessionSummary === true)
  const writeButton =
    button === SummaryButton.Write || button === SummaryButton.Refresh || button === SummaryButton.Again ? (
      <button
        type="button"
        className="text-button summary-write"
        aria-disabled={write.isPending || undefined}
        onClick={() => {
          if (!write.isPending) write.mutate()
        }}
      >
        {button === SummaryButton.Write ? <SparklesIcon aria-hidden /> : null}
        {write.isPending ? 'Writing the summary…' : WRITE_TEXT[button]}
      </button>
    ) : null
  const failure = write.error ? (
    <span role="alert" className="summary-error">
      {write.error.message}
    </span>
  ) : null
  if (!summary) {
    return (
      <p className="summary-ask">
        {button === SummaryButton.Ask ? (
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
        ) : (
          writeButton
        )}
        {failure}
      </p>
    )
  }
  const written = parseTime(summary.createdAt)
  const stale = isStale(summary.createdAt, lastActivity)
  return (
    <section className="session-summary" aria-labelledby={headingId}>
      <header className="session-summary-head">
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          Summary
        </h2>
        <span className="session-summary-date">
          Written{' '}
          <time dateTime={Number.isNaN(written) ? summary.createdAt : new Date(written).toISOString()}>
            {formatTime(summary.createdAt)}
          </time>
          {summary.model ? ` by ${summary.model}` : null}
        </span>
        {stale ? null : writeButton}
      </header>
      {stale ? (
        <p className="session-summary-stale">
          The session has new activity since this summary.
          {writeButton ? <> {writeButton}</> : null}
        </p>
      ) : null}
      {failure ? <p className="session-summary-error">{failure}</p> : null}
      <ClampedMarkdown
        text={summary.body}
        lines={SUMMARY_LINES}
        subject="of the summary"
        html={MarkdownHtml.Disclosure}
      />
    </section>
  )
}
