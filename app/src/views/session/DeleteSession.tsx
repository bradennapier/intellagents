/**
 * @packageDocumentation
 * "Delete session" in the session page menu, for an owner account only (spec settings-onboarding M6).
 * - The dialog is a native modal `<dialog>` (modern-web-guidance "dialog"). The first focus is on Cancel, the safe action.
 * - The owner types {@link DELETE_WORD}. The server checks the word again and refuses a non-owner with 403 (`app/server/session-delete.ts`).
 * - After the delete, the dialog lists what stays outside its reach. Its close goes to the Sessions page and drops the cached queries.
 */
import './delete-session.css'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Trash2Icon } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  CopyKind,
  DELETE_WORD,
  SECOND_PASS_TRIES,
  SESSION_DELETE_PATH,
  deleteAccessSchema,
  deletePlanSchema,
  deleteResultSchema,
  sharedNodes,
  type DeletePlan,
  type DeleteResult,
} from '../../../shared/session-delete'
import { apiPath } from '../../data/api-path'
import { fetchJson, queryClient } from '../../data/client'
import { formatNumber, formatTime, shortId } from '../../data/format'
import { Spinner } from '../../shell/View'
import { ActionMenu } from '../dashboards/ActionMenu'
import { countOf } from './plural'

const planPath = (sessionId: string) => apiPath(`${SESSION_DELETE_PATH}/${encodeURIComponent(sessionId)}`)

/** One line in Settings while the rows of a deleted session stay in some tables. It renders nothing for an account that is not an owner. */
export function UnfinishedDeletes() {
  const access = useQuery({
    queryKey: ['session-delete-unfinished'],
    queryFn: () => fetchJson(apiPath(SESSION_DELETE_PATH), deleteAccessSchema),
    retry: false,
  })
  const unfinished = access.data?.unfinished
  if (!unfinished?.sessions) return null
  return (
    <p className="delete-unfinished" role="status">
      The delete of {countOf(unfinished.sessions, 'session', 'sessions')} is not done in {unfinished.tables.join(', ')}.
      The app tries again until it is done.
    </p>
  )
}

/** The session menu of the title row. It renders nothing for an account that is not an owner, or when the server has no delete route. */
export function SessionMenu({ sessionId }: { sessionId: string }) {
  const access = useQuery({
    queryKey: ['session-delete-access'],
    queryFn: () => fetchJson(apiPath(SESSION_DELETE_PATH), deleteAccessSchema),
    staleTime: Infinity,
    retry: false,
  })
  const [deleting, setDeleting] = useState<string | null>(null)
  if (!access.data?.canDelete) return null
  return (
    <span className="session-actions">
      <ActionMenu
        label="Session actions"
        title="Session actions"
        items={[{ label: 'Delete session', icon: Trash2Icon, danger: true, onSelect: () => setDeleting(sessionId) }]}
      />
      {deleting ? <DeleteDialog key={deleting} sessionId={deleting} onClose={() => setDeleting(null)} /> : null}
    </span>
  )
}

const COPY_LABELS: Record<CopyKind, string> = {
  [CopyKind.Resumed]: 'Resumed session',
  [CopyKind.CodexFork]: 'Codex fork',
  [CopyKind.CodexSource]: 'Codex session that this fork copied',
}

function DeleteDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const wordId = useId()
  const navigate = useNavigate()
  const plan = useQuery({
    queryKey: ['session-delete-plan', sessionId],
    queryFn: () => fetchJson(planPath(sessionId), deletePlanSchema),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  /** The copies and Ask threads that the owner turned off. Each one starts on. */
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [word, setWord] = useState('')
  const remove = useMutation({
    mutationFn: (data: DeletePlan) =>
      fetchJson(planPath(sessionId), deleteResultSchema, {
        method: 'POST',
        body: JSON.stringify({
          confirm: word,
          copies: data.copies.map((copy) => copy.sessionId).filter((id) => !kept.has(id)),
          threads: data.threads.map((thread) => thread.threadId).filter((id) => !kept.has(id)),
        }),
      }),
  })

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    cancelRef.current?.focus()
  }, [])

  const finish = () => {
    if (!remove.isSuccess) return onClose()
    void navigate({ to: '/sessions' }).then(() => {
      queryClient.removeQueries({ type: 'inactive' })
      void queryClient.resetQueries()
    })
  }
  const toggle = (id: string) =>
    setKept((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <dialog
      ref={dialogRef}
      className="overlay-surface delete-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (remove.isPending) event.preventDefault()
      }}
      onClose={finish}
    >
      {remove.data ? (
        <DeleteDone
          titleId={titleId}
          result={remove.data}
          continuedFrom={plan.data?.continuedFrom ?? []}
          onClose={() => dialogRef.current?.close()}
        />
      ) : (
        <form
          className="delete-dialog-body"
          onSubmit={(event) => {
            event.preventDefault()
            if (plan.data && word === DELETE_WORD) remove.mutate(plan.data)
          }}
        >
          <h2 id={titleId}>Delete this session?</h2>
          <p>
            You cannot undo a delete. It removes the stored data from the database. It does not change a file on your
            computers.
          </p>
          {plan.isPending ? <Spinner label="Reading what the delete removes" /> : null}
          {plan.error ? <p role="alert">{plan.error.message}</p> : null}
          {plan.data ? (
            <PlanDetails plan={plan.data} kept={kept} onToggle={toggle} disabled={remove.isPending} />
          ) : null}
          <label className="delete-word" htmlFor={wordId}>
            Type <strong>{DELETE_WORD}</strong> to confirm
          </label>
          <input
            id={wordId}
            className="delete-word-input"
            value={word}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={!plan.data || remove.isPending}
            onChange={(event) => setWord(event.target.value)}
          />
          {remove.isPending ? (
            <p className="delete-progress" role="status">
              <Spinner label="Deleting" /> Deleting. A large database can take some minutes.
            </p>
          ) : null}
          {remove.error ? <p role="alert">{remove.error.message}</p> : null}
          <div className="delete-dialog-actions">
            <button
              ref={cancelRef}
              type="button"
              className="text-button"
              disabled={remove.isPending}
              onClick={() => dialogRef.current?.close()}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="text-button delete-danger"
              disabled={!plan.data || word !== DELETE_WORD || remove.isPending}
            >
              <Trash2Icon aria-hidden /> Delete
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}

function PlanDetails({
  plan,
  kept,
  onToggle,
  disabled,
}: {
  plan: DeletePlan
  kept: ReadonlySet<string>
  onToggle: (id: string) => void
  disabled: boolean
}) {
  const below = plan.ids.length - 1
  const shared = sharedNodes(plan, new Set(plan.copies.map((copy) => copy.sessionId).filter((id) => !kept.has(id))))
  return (
    <>
      <h3>What the delete removes</h3>
      <ul className="delete-list">
        <li>
          This session{below ? ` and ${countOf(below, 'session', 'sessions')} below it` : ''}: its subagents, Workflow
          runs, and delegated and continued sessions
        </li>
        <li>{countOf(plan.lines, 'transcript line', 'transcript lines')}</li>
        <li>
          {countOf(plan.notes, 'note', 'notes')}, {countOf(plan.tags, 'tag', 'tags')} and{' '}
          {countOf(plan.media, 'media file', 'media files')}
        </li>
        <li>The telemetry rows of these sessions</li>
      </ul>
      {plan.copies.length ? (
        <fieldset className="delete-choices" disabled={disabled}>
          <legend>Copies of this session</legend>
          <p>These sessions repeat lines of this session. The delete removes each copy that stays on.</p>
          {plan.copies.map((copy) => (
            <label key={copy.sessionId}>
              <input
                type="checkbox"
                role="switch"
                checked={!kept.has(copy.sessionId)}
                onChange={() => onToggle(copy.sessionId)}
              />
              <span>
                {COPY_LABELS[copy.kind]} {copy.title || shortId(copy.sessionId)}, {countOf(copy.lines, 'line', 'lines')}
                {copy.started ? `, started ${formatTime(copy.started)}` : ''}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {plan.threads.length ? (
        <fieldset className="delete-choices" disabled={disabled}>
          <legend>Ask threads that name this session</legend>
          <p>Ask can copy text into its answers. The delete removes each thread that stays on.</p>
          {plan.threads.map((thread) => (
            <label key={thread.threadId}>
              <input
                type="checkbox"
                role="switch"
                checked={!kept.has(thread.threadId)}
                onChange={() => onToggle(thread.threadId)}
              />
              <span>{thread.title || 'A private thread of another account'}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {plan.continuedFrom.length ? (
        <div className="delete-note">
          <p>
            This session continues {plan.continuedFrom.map((id) => shortId(id)).join(', ')}. That session stays, and it
            can hold the same text. Delete it on its own page.
          </p>
        </div>
      ) : null}
      {shared.length ? (
        <div className="delete-note">
          <p>These parts also belong to a session that stays. The delete removes them from that session too.</p>
          <ul>
            {shared.map((entry) => (
              <li key={entry.nodeId}>
                <span className="mono">{shortId(entry.nodeId)}</span> also belongs to{' '}
                {entry.stays.map((id) => shortId(id)).join(', ')}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  )
}

function DeleteDone({
  titleId,
  result,
  continuedFrom,
  onClose,
}: {
  titleId: string
  result: DeleteResult
  continuedFrom: readonly string[]
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => closeRef.current?.focus(), [])
  const codex = result.files.some((file) => file.path.includes('/.codex/'))
  return (
    <div className="delete-dialog-body">
      <h2 id={titleId}>The session is deleted</h2>
      <p role="status">
        {countOf(result.sessions, 'session', 'sessions')} and {countOf(result.threads, 'Ask thread', 'Ask threads')} are
        gone from the database. A second pass in 2 minutes removes lines that arrived during the delete.
      </p>
      {result.running.length ? (
        <p>The delete still runs in {result.running.join(', ')}. Their rows stay until it ends.</p>
      ) : null}
      {result.skipped.length ? (
        <p>
          The delete did not start in {result.skipped.join(', ')}, because an earlier delete is not done there. Their
          rows stay until the second pass starts it.
        </p>
      ) : null}
      {result.failed.length ? (
        <p role="alert">The delete failed in {result.failed.join(', ')}. Their rows stay. The app log has the cause.</p>
      ) : null}
      {result.running.length || result.skipped.length || result.failed.length ? (
        <p>
          The second pass tries these tables again once a minute {SECOND_PASS_TRIES} times, then once an hour, until the
          delete is done. Settings shows a line while a delete is not done.
        </p>
      ) : null}
      <h3>What stays outside the delete</h3>
      <ul className="delete-list">
        <li>
          The transcript files on each computer. Remove the secret from these {formatNumber(result.files.length)} files:
          <ul className="delete-files">
            {result.files.map((file) => (
              <li key={`${file.host}\n${file.path}`}>
                {file.host}: <span className="mono">{file.path}</span>
              </li>
            ))}
          </ul>
          {codex ? 'Codex also keeps the text in its own history database on that computer.' : null}
        </li>
        {continuedFrom.length ? (
          <li>
            The sessions that this session continues: {continuedFrom.map((id) => shortId(id)).join(', ')}. They can hold
            the same text. Delete each one on its own page.
          </li>
        ) : null}
        <li>Each backup from before the delete.</li>
        <li>
          The query log of the database (<span className="mono">system.query_log</span>). It keeps the text of each
          query for 30 days, so an earlier search for the secret stays there until then.
        </li>
        <li>Tables that Ask made in its own databases, and Ask threads that quote the secret with no session ID.</li>
        <li>
          Telemetry that a session sends after the delete while it still runs. Claude Code and Codex send it straight to
          the database (<span className="mono">otel.otel_logs</span>), not through the collector.
        </li>
        <li>
          A fork that Codex 0.29 to 0.31 made. Such a fork copied only part of the lines, so the delete does not find
          it.
        </li>
        <li>
          A collector older than this version on another computer. Its <span className="mono">resend</span>,{' '}
          <span className="mono">reconcile --fix</span> or a shorter transcript file there can send the lines again.
          Update the collector on each computer.
        </li>
      </ul>
      <div className="delete-dialog-actions">
        <button ref={closeRef} type="button" className="text-button" onClick={onClose}>
          Go to Sessions
        </button>
      </div>
    </div>
  )
}
