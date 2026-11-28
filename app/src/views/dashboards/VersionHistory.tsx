/**
 * @packageDocumentation
 * The version history of a dashboard in the shared sheet (`shell/sheet/Sheet.tsx`): each saved version, newest first, with its author, time and note.
 * - "View" opens the version read-only (`?version=`). "Restore" saves its spec as a new version, so a restore can be undone too.
 */
import { useQuery } from '@tanstack/react-query'
import { EyeIcon, HistoryIcon } from 'lucide-react'
import { DashboardAction, type DashboardVersion } from '../../../shared/dashboard'
import { SavedTime } from '../../saved/components/States'
import { Sheet, SheetSize } from '../../shell/sheet/Sheet'
import { countOf } from '../session/plural'
import { dashboardKeys, type DashboardsApi } from './api'

/**
 * The plain words of each action.
 */
const ACTION_TEXT: Readonly<Record<DashboardAction, string>> = {
  [DashboardAction.Create]: 'Created',
  [DashboardAction.Update]: 'Changed',
  [DashboardAction.Restore]: 'Restored',
  [DashboardAction.Delete]: 'Deleted',
  [DashboardAction.Clone]: 'Copied',
  [DashboardAction.Migrate]: 'Moved from older panels',
}

interface VersionHistoryProps {
  open: boolean
  onClose: () => void
  api: DashboardsApi
  demo: boolean
  dashboardId: string
  /**
   * The version on screen, when the page shows an older one. Absent: the newest.
   */
  viewing?: number | undefined
  canRestore: boolean
  onView: (version: number | undefined) => void
  onRestore: (version: number) => void
  restoring: boolean
}

export function VersionHistory({
  open,
  onClose,
  api,
  demo,
  dashboardId,
  viewing,
  canRestore,
  onView,
  onRestore,
  restoring,
}: VersionHistoryProps) {
  const versions = useQuery({
    queryKey: dashboardKeys.versions(demo, dashboardId),
    queryFn: () => api.versions(dashboardId),
    enabled: open,
  })
  return (
    <Sheet open={open} onClose={onClose} title="Version history" size={SheetSize.Content} className="dash-history">
      {versions.isPending ? (
        <p className="dash-history-empty" role="status">
          Loading the versions.
        </p>
      ) : versions.isError ? (
        <p className="dash-history-empty" role="alert">
          The versions did not load. {versions.error instanceof Error ? versions.error.message : ''}
        </p>
      ) : (
        <ol className="dash-history-list">
          {versions.data.map((row: DashboardVersion, index) => {
            /**
             * The list is newest first, so the first row is the newest version: it has no restore button.
             */
            const isCurrent = index === 0
            const isViewed = viewing === row.version || (viewing === undefined && isCurrent)
            return (
              <li key={row.version} data-current={isCurrent || undefined} data-viewed={isViewed || undefined}>
                <div className="dash-history-head">
                  <span className="dash-history-version">Version {row.version}</span>
                  <span className="dash-chip" data-action={row.action}>
                    {ACTION_TEXT[row.action]}
                  </span>
                  {isCurrent ? <span className="dash-chip dash-chip-accent">Newest</span> : null}
                </div>
                <p className="dash-history-meta">
                  {row.authorName || 'An account'} · <SavedTime value={row.createdAt} /> ·{' '}
                  {countOf(row.widgetCount, 'widget', 'widgets')} · {row.scope}
                </p>
                {row.note ? <p className="dash-history-note">{row.note}</p> : null}
                <div className="dash-history-actions">
                  {isViewed ? null : (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onView(isCurrent ? undefined : row.version)}
                    >
                      <EyeIcon aria-hidden />
                      {isCurrent ? 'View the newest' : 'View'}
                    </button>
                  )}
                  {!isCurrent && canRestore ? (
                    <button
                      type="button"
                      className="text-button"
                      disabled={restoring}
                      onClick={() => onRestore(row.version)}
                    >
                      <HistoryIcon aria-hidden />
                      Restore
                    </button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </Sheet>
  )
}
