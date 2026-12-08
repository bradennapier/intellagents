/**
 * The "Project summaries" card of Settings (spec ai-feature-followups M5): the projects that need a summary, and a batch that writes them on request.
 * - The card asks first: it lists the projects, and the owner chooses which to summarize. Nothing runs before the click.
 * - The server answers 403 to an account that is not an owner. The card shows that text.
 * - Progress comes from the live AI calls: the items of feature "Project summaries" with trigger "batch". The card polls only while such items exist, and shows "Stop" for them.
 * <agent>The batch survives a page reload because the card finds its items in the live calls, not in its own state.</agent>
 * @packageDocumentation
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState } from 'react'
import { type AiCallLive, AiCallState, AiCallTrigger } from '../../../shared/ai-calls'
import { PROJECT_SUMMARIES_OWNER_ONLY, type ProjectSummaryStatus, SummaryNeed } from '../../../shared/ai-jobs'
import { AiFeature } from '../../../shared/providers'
import { aiCallKeys, fetchLiveCalls, LIVE_REFRESH_MS, stopCalls } from '../../data/ai-calls'
import { fetchSummaryStatus, startSummaryBatch, summaryStatusKey } from '../../data/project-jobs'
import { projectKeys, projectLabel } from '../../data/project-links'
import { announce } from '../../shell/announce'

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

const isBatchItem = (item: AiCallLive) =>
  item.feature === AiFeature.ProjectSummaries && item.trigger === AiCallTrigger.Batch

export function ProjectSummariesSettings() {
  const client = useQueryClient()
  const headingId = useId()
  const status = useQuery({
    queryKey: summaryStatusKey,
    queryFn: ({ signal }) => fetchSummaryStatus(signal),
    retry: false,
  })
  const live = useQuery({
    queryKey: aiCallKeys.live,
    queryFn: ({ signal }) => fetchLiveCalls(signal),
    enabled: status.isSuccess,
    refetchInterval: (query) => (query.state.data?.calls.some(isBatchItem) ? LIVE_REFRESH_MS : false),
  })
  const items = live.data?.calls.filter(isBatchItem) ?? []
  const running = items.filter((item) => item.state === AiCallState.Running).length
  const batchActive = items.length > 0
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [missed, setMissed] = useState(0)
  const wasActive = useRef(false)
  const batchProjects = useRef(new Set<string>())

  /**
   * The batch ended: the list shows the projects that still need a summary, and the Projects pages show the new text.
   * - A project of the batch that is still in the list got no new summary: its item failed or was stopped. The notice counts them and links to the AI calls page.
   */
  useEffect(() => {
    for (const item of live.data?.calls.filter(isBatchItem) ?? []) batchProjects.current.add(item.project)
    if (wasActive.current && !batchActive) {
      const done = [...batchProjects.current]
      batchProjects.current = new Set()
      void client.invalidateQueries({ queryKey: projectKeys.all })
      void client.invalidateQueries({ queryKey: summaryStatusKey }).then(() => {
        const after = client.getQueryData<ProjectSummaryStatus>(summaryStatusKey)
        setMissed(done.filter((project) => after?.projects.some((item) => item.project === project)).length)
        setNotice('The batch ended.')
      })
    }
    wasActive.current = batchActive
  }, [batchActive, client, live.data])

  if (status.isError)
    return status.error instanceof Error && status.error.message === PROJECT_SUMMARIES_OWNER_ONLY ? (
      <p>{status.error.message}</p>
    ) : (
      <p role="alert">
        The projects that need a summary could not load.{' '}
        <button type="button" className="text-button" onClick={() => void status.refetch()}>
          Try again
        </button>
      </p>
    )
  if (!status.data) return <p role="status">Checking the projects…</p>

  const projects = status.data.projects
  const chosen = projects.filter((item) => !skipped.has(item.project))
  const missing = projects.filter((item) => item.need === SummaryNeed.Missing).length
  const stale = projects.length - missing

  async function start() {
    setPending(true)
    setError('')
    setNotice('')
    setMissed(0)
    try {
      const { count } = await startSummaryBatch(chosen.map((item) => item.project))
      await live.refetch()
      announce(`Summarizing ${plural(count, 'project')}.`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The batch did not start.')
    } finally {
      setPending(false)
    }
  }

  async function stop() {
    setError('')
    try {
      await stopCalls({ callIds: items.map((item) => item.call_id) })
      await client.invalidateQueries({ queryKey: aiCallKeys.all })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The batch did not stop.')
    }
  }

  if (batchActive)
    return (
      <div className="summary-batch">
        <p role="status">
          Summarizing {plural(items.length, 'project')}: {running} running, {items.length - running} waiting.
        </p>
        <div className="summary-batch-actions">
          <button type="button" className="text-button" onClick={() => void stop()}>
            Stop
          </button>
        </div>
        {error ? <p role="alert">{error}</p> : null}
      </div>
    )

  return (
    <div className="summary-batch">
      {projects.length === 0 ? (
        <p>Each project with sessions has an up-to-date summary.</p>
      ) : (
        <>
          <p id={headingId}>
            {[
              missing ? `${plural(missing, 'project')} ${missing === 1 ? 'has' : 'have'} no summary.` : '',
              stale ? `${plural(stale, 'summary')} ${stale === 1 ? 'is' : 'are'} older than the newest session.` : '',
            ]
              .filter(Boolean)
              .join(' ')}{' '}
            Summarize them now?
          </p>
          <ul className="summary-batch-list" aria-labelledby={headingId}>
            {projects.map((item) => {
              const label = projectLabel(item.project, item.alias)
              return (
                <li key={item.project}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!skipped.has(item.project)}
                      onChange={(event) =>
                        setSkipped((before) => {
                          const next = new Set(before)
                          if (event.target.checked) next.delete(item.project)
                          else next.add(item.project)
                          return next
                        })
                      }
                    />
                    <span title={label.title}>{label.text}</span>
                    <span className="view-field-hint">
                      {item.need === SummaryNeed.Missing ? 'No summary' : 'Older than the newest session'}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <p className="summary-batch-privacy">
            Summarize sends these facts of each chosen project to the model of Project summaries: the project name, the
            repository address, the first and last activity times, the counts, the agent programs and models, the
            computer names, and the session titles and summaries. A session summary comes from the prompts and the last
            agent answer of its session.
          </p>
          <div className="summary-batch-actions">
            <button
              type="button"
              className="text-button"
              disabled={pending || chosen.length === 0}
              onClick={() => void start()}
            >
              {pending ? 'Starting' : `Summarize ${plural(chosen.length, 'project')}`}
            </button>
          </div>
        </>
      )}
      {error ? <p role="alert">{error}</p> : null}
      <p role="status">
        {notice}
        {notice && missed ? (
          <>
            {' '}
            {plural(missed, 'project')} got no new summary. The <Link to="/ai-calls">AI calls</Link> page shows the
            reason.
          </>
        ) : null}
      </p>
    </div>
  )
}
