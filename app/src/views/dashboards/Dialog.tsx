/**
 * @packageDocumentation
 * The modal dialogs of the dashboard pages (modern-web-guidance "dialog"): a titled `<dialog>`, and the question before a change that is hard to undo.
 * - The list page and the dashboard page ask the same question before a delete ({@link deleteQuestion}).
 */
import { XIcon } from 'lucide-react'
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react'
import { DashboardScope } from '../../../shared/dashboard'

/**
 * A modal `<dialog>` that opens with `showModal()` and calls `onClose` once for every close.
 */
export function Dialog({
  title,
  onClose,
  className,
  children,
}: {
  title: string
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className={`dash-dialog ${className ?? ''}`}
      aria-labelledby={id}
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dash-dialog-body">
        <header className="dash-dialog-head">
          <h2 id={id}>{title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            title="Close"
            onClick={() => ref.current?.close()}
          >
            <XIcon aria-hidden />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

/**
 * A question before a change that is hard to undo.
 */
export function ConfirmDialog({
  title,
  body,
  action,
  onConfirm,
  onClose,
  busy,
}: {
  title: string
  body: string
  action: string
  onConfirm: () => void
  onClose: () => void
  busy: boolean
}) {
  return (
    <Dialog title={title} onClose={onClose} className="dash-confirm">
      <p className="dash-confirm-text">{body}</p>
      <footer className="dash-dialog-foot">
        <button type="button" className="text-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="text-button" data-tone="danger" disabled={busy} onClick={onConfirm}>
          {action}
        </button>
      </footer>
    </Dialog>
  )
}

/**
 * The text of the delete question: who loses the dashboard, and where its owner brings it back.
 */
export function deleteQuestion(scope: DashboardScope): string {
  const who =
    scope === DashboardScope.Shared
      ? 'The dashboard leaves the list of every account.'
      : 'The dashboard leaves your list.'
  return `${who} You can restore it from "Recently deleted" on the Dashboards page, from its version history, or with Ask.`
}
