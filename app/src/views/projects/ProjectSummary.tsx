/**
 * The newest project summary and "Write summary" (spec settings-onboarding M5).
 * - {@link SummaryPlace.Row}: the text only, cut to 2 lines, in a row of the Projects list. The edit dialog shows the full text.
 * - {@link SummaryPlace.Dialog}: the text, its model and time, and "Write summary", in the Projects edit dialog.
 * - {@link SummaryPlace.Page}: the same as the dialog, with an `h2` heading, on the project page.
 * - {@link SummaryPlace.Settings}: the same in a disclosure, in a row of the Settings project list, so the list stays short.
 * - A hidden project shows nothing: the row filter removes its summaries, and Settings shows its name only.
 * @packageDocumentation
 */
import '../trends/fields.css'
import './ai-jobs.css'
import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { NO_SESSIONS_FOR_SUMMARY } from '../../../shared/ai-jobs'
import type { ProjectItem } from '../../../shared/contract'
import { formatAgo, formatTime } from '../../data/format'
import { updateProjectCache, writeProjectSummary } from '../../data/project-jobs'
import { useProjectSettings } from '../../data/project-links'
import { MarkdownHtml } from '../../shell/markdown/safe-markdown'
import { Markdown } from '../session/reader/widgets'
import { summaryLine } from './projects-model'

export const SummaryPlace = { Row: 'row', Dialog: 'dialog', Page: 'page', Settings: 'settings' } as const
export type SummaryPlace = (typeof SummaryPlace)[keyof typeof SummaryPlace]

/** "Write summary" for an owner account: one model call, then the new text in the cached list. */
function WriteSummary({ item }: { item: ProjectItem }) {
  const client = useQueryClient()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const empty = item.sessions === 0
  async function write() {
    setPending(true)
    setFailure('')
    setNotice('')
    try {
      updateProjectCache(client, item.project, { summary: await writeProjectSummary(item.project) })
      setNotice('The summary is written.')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The summary was not written.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="pj-summary-actions">
      <button
        type="button"
        className="text-button"
        disabled={pending || empty}
        title={empty ? NO_SESSIONS_FOR_SUMMARY : undefined}
        onClick={() => void write()}
      >
        {pending ? 'Writing the summary' : 'Write summary'}
      </button>
      {failure ? (
        <span role="alert" className="pj-summary-error">
          {failure}
        </span>
      ) : null}
      <span role="status" className="view-field-hint">
        {notice}
      </span>
    </div>
  )
}

export function ProjectSummary({ item, place }: { item: ProjectItem; place: SummaryPlace }) {
  const canChange = useProjectSettings().data?.canChange === true
  const headingId = useId()
  if (item.hidden) return null
  const summary = item.summary
  if (place === SummaryPlace.Row)
    return summary ? (
      <p className="pj-summary-line" title={summaryLine(summary.summary)}>
        {summaryLine(summary.summary)}
      </p>
    ) : null
  const text = summary ? (
    <>
      <Markdown className="pj-summary-text" text={summary.summary} html={MarkdownHtml.Disclosure} />
      <p className="view-field-hint">
        Written by {summary.model},{' '}
        <time dateTime={summary.created_at} title={formatTime(summary.created_at)}>
          {formatAgo(summary.created_at)}
        </time>
        .
      </p>
    </>
  ) : (
    <p className="view-field-hint">{item.sessions === 0 ? NO_SESSIONS_FOR_SUMMARY : 'No summary yet.'}</p>
  )
  if (place === SummaryPlace.Settings)
    return (
      <div className="pj-summary" data-place={place}>
        {summary ? (
          <details>
            <summary>Summary</summary>
            {text}
          </details>
        ) : null}
        {canChange ? <WriteSummary item={item} /> : null}
      </div>
    )
  return (
    <section className="pj-summary" data-place={place} aria-labelledby={headingId}>
      {place === SummaryPlace.Page ? <h2 id={headingId}>Project summary</h2> : <h3 id={headingId}>Project summary</h3>}
      {text}
      {canChange ? <WriteSummary item={item} /> : null}
    </section>
  )
}
