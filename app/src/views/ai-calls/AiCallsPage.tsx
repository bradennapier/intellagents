/**
 * The AI calls page (spec ai-feature-followups M1 item 6): the running and waiting AI calls, a stop for each, and the call log.
 * - Owners only: the routes answer 403 with {@link AI_CALLS_OWNER_ONLY}, and the page shows that text.
 * - The live lists refresh every {@link LIVE_REFRESH_MS} ms while the page is open. The server leaves out the items of hidden projects.
 * - The table follows the modern-web-guidance "responsive-table" guide through the shared `.result-table` look: a caption, a named scroll region, and the list form on a phone.
 * @packageDocumentation
 */
import '../../shell/table/table.css'
import '../../shell/results/results.css'
import './ai-calls.css'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState } from 'react'
import {
  AI_CALLS_OWNER_ONLY,
  AI_FEATURE_LABEL,
  type AiCallLive,
  type AiCallRow,
  AiCallState,
  AiCallStatus,
  AiCallSubject,
  AiCallTrigger,
} from '../../../shared/ai-calls'
import { AiFeature } from '../../../shared/providers'
import {
  aiCallKeys,
  fetchCallHistory,
  fetchLiveCalls,
  isOwnerOnly,
  LIVE_REFRESH_MS,
  stopCalls,
} from '../../data/ai-calls'
import { formatAgo, formatMs, formatNumber, formatTime, parseTime, shortId } from '../../data/format'
import { type ProjectLabel, useProjectSettings } from '../../data/project-links'
import { SessionLink } from '../../data/session-links'
import { announce } from '../../shell/announce'
import { applyFilterPatch, FilterOrigin, FilterRange, pickFilters } from '../../shell/filters'
import { EmptyValue } from '../../shell/results/EmptyValue'
import { withAsk } from '../../shell/root-search'
import { listCellProps } from '../../shell/table/ResultTable'
import { ViewHeader } from '../../shell/View'

const STATUS_TEXT: Readonly<Record<AiCallStatus, string>> = {
  [AiCallStatus.Done]: 'Done',
  [AiCallStatus.Failed]: 'Failed',
  [AiCallStatus.Timeout]: 'Timed out',
  [AiCallStatus.Stopped]: 'Stopped',
}

const TRIGGER_TEXT: Readonly<Record<AiCallTrigger, string>> = {
  [AiCallTrigger.User]: 'Click',
  [AiCallTrigger.Batch]: 'Batch',
  [AiCallTrigger.Job]: 'Job',
  [AiCallTrigger.Test]: 'Test',
  [AiCallTrigger.Ask]: 'Ask',
}

/** The text of a stored value, or the value itself for a value that this app version does not know. */
function textOf(labels: Readonly<Record<string, string>>, value: string): string {
  return Object.hasOwn(labels, value) ? (labels[value] ?? value) : value
}

type LabelFor = (project: string) => ProjectLabel

/** The time now, again each second while `active`, for the elapsed time of the running items. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

/** The link of the subject of a call: a session, an Ask thread, the Sessions list of a project, or a hook version. */
function Subject({ kind, id, labelFor }: { kind: string; id: string; labelFor: LabelFor }) {
  if (!id) return <EmptyValue />
  if (kind === AiCallSubject.Session) return <SessionLink sessionId={id} />
  if (kind === AiCallSubject.Thread)
    return (
      <Link to="." search={(previous) => withAsk(previous, id) as never} resetScroll={false}>
        Ask conversation
      </Link>
    )
  if (kind === AiCallSubject.Project) {
    const label = labelFor(id)
    return (
      <Link
        to="/sessions"
        search={(previous) =>
          applyFilterPatch(pickFilters(previous), {
            project: id,
            range: FilterRange.All,
            origin: FilterOrigin.All,
          }) as never
        }
        title={label.title}
      >
        {label.text}
      </Link>
    )
  }
  if (kind === AiCallSubject.Hook)
    return (
      <span className="mono" title={id}>
        Hook {shortId(id)}
      </span>
    )
  return <span title={id}>{id}</span>
}

/** One running or waiting item, with its "Stop" button. */
function LiveItem({
  item,
  now,
  labelFor,
  onStop,
}: {
  item: AiCallLive
  now: number
  labelFor: LabelFor
  onStop: (ids: string[]) => Promise<void>
}) {
  const textId = useId()
  const [pending, setPending] = useState(false)
  const started = item.started_at ? parseTime(item.started_at) : Number.NaN
  return (
    <li className="ai-call-item">
      <span id={textId} className="ai-call-text">
        <strong>{AI_FEATURE_LABEL[item.feature]}</strong>
        <span className="ai-call-place">
          {item.state === AiCallState.Running
            ? Number.isNaN(started)
              ? 'Running'
              : `Running for ${formatMs(Math.max(0, now - started))}`
            : `Number ${item.position ?? 0} in the queue`}
        </span>
      </span>
      <span className="ai-call-subject">
        <Subject kind={item.subject_kind} id={item.subject_id} labelFor={labelFor} />
      </span>
      <span className="ai-call-model mono" title={item.model}>
        {item.model || <EmptyValue />}
      </span>
      <button
        type="button"
        className="text-button ai-call-stop"
        aria-describedby={textId}
        disabled={pending}
        onClick={async () => {
          setPending(true)
          try {
            await onStop([item.call_id])
          } finally {
            setPending(false)
          }
        }}
      >
        Stop
      </button>
    </li>
  )
}

/** "Stop all" and its one confirm step. The safe button gets the focus (modern-web-guidance "dialog"). It stops the items that the page shows. */
function StopAll({ ids, onStop }: { ids: string[]; onStop: (ids: string[]) => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const [pending, setPending] = useState(false)
  const questionId = useId()
  if (!asking)
    return (
      <button type="button" className="text-button ai-calls-danger" onClick={() => setAsking(true)}>
        Stop all
      </button>
    )
  return (
    <div className="ai-calls-confirm" role="group" aria-labelledby={questionId}>
      <p id={questionId}>{ids.length === 1 ? 'Stop 1 AI call?' : `Stop all ${formatNumber(ids.length)} AI calls?`}</p>
      <div className="settings-actions">
        <button
          type="button"
          className="text-button ai-calls-danger"
          disabled={pending}
          onClick={async () => {
            setPending(true)
            try {
              await onStop(ids)
              setAsking(false)
            } finally {
              setPending(false)
            }
          }}
        >
          {ids.length === 1 ? 'Stop it' : 'Stop all'}
        </button>
        <button type="button" className="text-button" autoFocus onClick={() => setAsking(false)}>
          Keep them running
        </button>
      </div>
    </div>
  )
}

/** "Running now" and "Waiting". When an item leaves the lists, the call log loads again. */
function LiveCalls({ labelFor }: { labelFor: LabelFor }) {
  const client = useQueryClient()
  const live = useQuery({
    queryKey: aiCallKeys.live,
    queryFn: ({ signal }) => fetchLiveCalls(signal),
    refetchInterval: LIVE_REFRESH_MS,
    retry: false,
  })
  const [error, setError] = useState<string | null>(null)
  const calls = live.data?.calls ?? []
  const running = calls.filter((item) => item.state === AiCallState.Running)
  const waiting = calls.filter((item) => item.state === AiCallState.Waiting)
  const now = useNow(running.length > 0)
  const shown = useRef(new Set<string>())
  useEffect(() => {
    const ids = new Set(calls.map((item) => item.call_id))
    if ([...shown.current].some((id) => !ids.has(id)))
      void client.invalidateQueries({ queryKey: [...aiCallKeys.all, 'history'] })
    shown.current = ids
  }, [calls, client])

  const stop = async (ids: string[]) => {
    setError(null)
    try {
      const { stopped } = await stopCalls({ callIds: ids })
      announce(stopped === 1 ? 'The server stopped 1 AI call' : `The server stopped ${stopped} AI calls`)
    } catch (failure) {
      setError(`The AI calls were not stopped. ${failure instanceof Error ? failure.message : String(failure)}`)
    } finally {
      void client.invalidateQueries({ queryKey: aiCallKeys.all })
    }
  }

  if (live.error && !isOwnerOnly(live.error))
    return (
      <p role="alert" className="view-alert">
        The running AI calls did not load. {live.error.message}
      </p>
    )
  const lists = [
    { title: 'Running now', items: running, empty: 'No AI call runs now.' },
    { title: 'Waiting', items: waiting, empty: 'No AI call waits.' },
  ]
  return (
    <section className="ai-calls-live" aria-label="Running and waiting AI calls">
      <div className="ai-calls-toolbar">
        <p className="ai-calls-count">
          {live.isPending
            ? 'Loading the running AI calls.'
            : `${formatNumber(running.length)} running, ${formatNumber(waiting.length)} waiting`}
        </p>
        {calls.length ? <StopAll ids={calls.map((item) => item.call_id)} onStop={stop} /> : null}
      </div>
      {error ? (
        <p role="alert" className="view-alert">
          {error}
        </p>
      ) : null}
      <div className="ai-calls-lists">
        {lists.map((list) => (
          <div key={list.title} className="ai-calls-list">
            <h2>{list.title}</h2>
            {list.items.length ? (
              <ul>
                {list.items.map((item) => (
                  <LiveItem key={item.call_id} item={item} now={now} labelFor={labelFor} onStop={stop} />
                ))}
              </ul>
            ) : (
              <p className="ai-calls-empty">{list.empty}</p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

/** The duration of a call, or the empty value for a call that did not start. */
function Duration({ row }: { row: AiCallRow }) {
  const ms = parseTime(row.finished_at) - parseTime(row.started_at)
  return Number.isNaN(ms) ? <EmptyValue /> : <>{formatMs(Math.max(0, ms))}</>
}

function HistoryRow({ row, labelFor }: { row: AiCallRow; labelFor: LabelFor }) {
  const tokens =
    row.total_tokens === null
      ? undefined
      : `${formatNumber(row.prompt_tokens ?? 0)} input, ${formatNumber(row.completion_tokens ?? 0)} output`
  return (
    <tr>
      <td>
        <time dateTime={row.started_at} title={formatTime(row.started_at)}>
          {formatAgo(row.started_at)}
        </time>
      </td>
      <td {...listCellProps(1)}>{textOf(AI_FEATURE_LABEL, row.feature)}</td>
      <td>{textOf(TRIGGER_TEXT, row.trigger)}</td>
      <td {...listCellProps(2)}>
        <span className="cell-clip">
          <Subject kind={row.subject_kind} id={row.subject_id} labelFor={labelFor} />
        </span>
      </td>
      <td className="mono">
        {row.model ? (
          <span className="cell-clip" title={row.model}>
            {row.model}
          </span>
        ) : (
          <EmptyValue />
        )}
      </td>
      <td className="num">
        <Duration row={row} />
      </td>
      <td className="num" title={tokens}>
        {row.total_tokens === null ? <EmptyValue /> : formatNumber(row.total_tokens)}
      </td>
      <td {...listCellProps(3)}>
        <span className="ai-call-status" data-status={row.status}>
          {textOf(STATUS_TEXT, row.status)}
        </span>
      </td>
      <td {...listCellProps(4, 'Error')}>
        {row.error ? (
          <span className="cell-clip" title={row.error}>
            {row.error}
          </span>
        ) : (
          <EmptyValue />
        )}
      </td>
    </tr>
  )
}

/** The call table of the call log and of the project page. `captionId` names the scroll region. */
export function CallsTable({
  rows,
  labelFor,
  captionId,
  caption = 'AI call history, newest first',
}: {
  rows: readonly AiCallRow[]
  labelFor: LabelFor
  captionId: string
  caption?: string
}) {
  return (
    <div className="result-table ai-calls-table" data-list="">
      <div className="result-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table>
          <caption id={captionId} className="visually-hidden">
            {caption}
          </caption>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Feature</th>
              <th scope="col">Trigger</th>
              <th scope="col">Subject</th>
              <th scope="col">Model</th>
              <th scope="col" className="num">
                Duration
              </th>
              <th scope="col" className="num">
                Tokens
              </th>
              <th scope="col">Status</th>
              <th scope="col">Error</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <HistoryRow key={row.call_id} row={row} labelFor={labelFor} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** The call log, newest first, with a filter for the feature and for the status. "Show more" loads the next page. */
function CallHistory({ labelFor }: { labelFor: LabelFor }) {
  const [feature, setFeature] = useState<AiFeature | ''>('')
  const [status, setStatus] = useState<AiCallStatus | ''>('')
  const captionId = useId()
  const history = useInfiniteQuery({
    queryKey: aiCallKeys.history(feature, status),
    queryFn: ({ pageParam, signal }) => fetchCallHistory({ feature, status, project: '', before: pageParam }, signal),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
    retry: false,
  })
  const rows = history.data?.pages.flatMap((page) => page.calls) ?? []
  return (
    <section className="ai-calls-history" aria-labelledby={`${captionId}-title`}>
      <h2 id={`${captionId}-title`}>History</h2>
      <div className="results-tools">
        <label className="results-sort">
          <span>Feature</span>
          <select
            className="menu-select"
            value={feature}
            onChange={(event) => setFeature(Object.values(AiFeature).find((key) => key === event.target.value) ?? '')}
          >
            <option value="">All features</option>
            {Object.values(AiFeature).map((key) => (
              <option key={key} value={key}>
                {AI_FEATURE_LABEL[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="results-sort">
          <span>Status</span>
          <select
            className="menu-select"
            value={status}
            onChange={(event) => setStatus(Object.values(AiCallStatus).find((key) => key === event.target.value) ?? '')}
          >
            <option value="">All statuses</option>
            {Object.values(AiCallStatus).map((key) => (
              <option key={key} value={key}>
                {STATUS_TEXT[key]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {history.error ? (
        <p role="alert" className="view-alert">
          The AI call history did not load. {history.error.message}
        </p>
      ) : history.isPending ? (
        <p className="ai-calls-empty">Loading the AI call history.</p>
      ) : rows.length === 0 ? (
        <p className="ai-calls-empty">No AI call matches the filters.</p>
      ) : (
        <CallsTable rows={rows} labelFor={labelFor} captionId={captionId} />
      )}
      {history.hasNextPage ? (
        <button
          type="button"
          className="text-button ai-calls-more"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? 'Loading' : 'Show more'}
        </button>
      ) : null}
    </section>
  )
}

/** The AI calls page. It ignores the global filters (`ignoresFilters` in `shell/nav.ts`). */
export function AiCallsPage() {
  const { labelFor } = useProjectSettings()
  const access = useQuery({
    queryKey: aiCallKeys.live,
    queryFn: ({ signal }) => fetchLiveCalls(signal),
    refetchInterval: LIVE_REFRESH_MS,
    retry: false,
  })
  return (
    <div className="view ai-calls">
      <ViewHeader
        title="AI calls"
        filters={false}
        intro="Each model call of this install: Ask replies, session titles and summaries, hook analyses and project summaries."
      />
      {isOwnerOnly(access.error) ? (
        <p role="alert" className="view-alert">
          {AI_CALLS_OWNER_ONLY}
        </p>
      ) : (
        <>
          <LiveCalls labelFor={labelFor} />
          <CallHistory labelFor={labelFor} />
        </>
      )}
    </div>
  )
}
