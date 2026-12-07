/**
 * @packageDocumentation The Settings card "Updates" (spec in-app-updater, M6): the state of this checkout and "Check for updates".
 * - Only the owner sees it, and only after the first poll of the host updater (`canUpdate` true).
 * - With `INTELLAGENTS_UPDATE_CHECK=off`, this card is the only way to check.
 * <agent>All text and rules come from `settingsCard()` in `shell/update/update-model.ts`. The `POST` and its refusal text: `useUpdatePost()` in `shell/update/UpdateDialog.tsx`.</agent>
 */
import { useUpdateStatus } from '../../data/update'
import { usePhone } from '../../shell/phone'
import { DialogAction, settingsCard } from '../../shell/update/update-model'
import { openUpdateDetails, useUpdatePost } from '../../shell/update/UpdateDialog'

/** True when the Settings page shows the "Updates" card, its grid row and the owner's intro text. */
export function useShowUpdates(): boolean {
  return useUpdateStatus().memory.status !== null
}

export function UpdateSettings() {
  const { memory, now } = useUpdateStatus()
  const post = useUpdatePost()
  const phone = usePhone()
  const view = settingsCard(memory, now, post.busy)
  if (!view) return null
  return (
    <div className="update-settings">
      {view.notice ? <p className="update-notice">{view.notice}</p> : null}
      {view.offline ? <p>{view.offline}</p> : null}
      {view.lines.map((line, index) => (
        <p key={index}>{line}</p>
      ))}
      <div className="toolbar">
        {view.openDetails ? (
          <button
            type="button"
            className="text-button"
            aria-haspopup="dialog"
            onClick={(event) => openUpdateDetails(event.currentTarget, phone)}
          >
            Open update details
          </button>
        ) : null}
        <button
          type="button"
          className="text-button"
          disabled={view.check.disabled}
          onClick={() => void post.run(DialogAction.Check)}
        >
          {view.check.label}
        </button>
      </div>
      {view.check.note ? <p>{view.check.note}</p> : null}
      {post.refused ? <p role="alert">{post.refused.text}</p> : null}
    </div>
  )
}
