import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import {
  type ProjectItem,
  type ProjectList,
  type ProjectSettingsInput,
  type TicketSettings,
} from '../../../shared/contract'
import { projectName } from '../../data/format'
import { deleteProject, projectKeys, saveProject } from '../../data/project-links'
import { announce } from '../../shell/announce'
import { draftFrom, withoutOwnSettings, withSavedItem } from './projects-model'
import { SettingsForm } from './SettingsForm'

/** The cache writes after a save or a delete: the new values show at once, then the refetch brings the effective values of every row. */
export function useProjectWrites() {
  const client = useQueryClient()
  const refresh = () => client.invalidateQueries({ queryKey: projectKeys.all })
  return {
    save: async (project: string, input: ProjectSettingsInput) => {
      const item = await saveProject(project, input)
      client.setQueryData<ProjectList>(projectKeys.all, (list) => (list ? withSavedItem(list, item) : list))
      void refresh()
      return item
    },
    reset: async (project: string) => {
      await deleteProject(project)
      client.setQueryData<ProjectList>(projectKeys.all, (list) => (list ? withoutOwnSettings(list, project) : list))
      void refresh()
    },
  }
}

/** The one confirm step of "Use the defaults". The safe button gets the focus (modern-web-guidance "dialog"). */
function ResetControl({ item, onDone }: { item: ProjectItem; onDone: () => void }) {
  const writes = useProjectWrites()
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const questionId = useId()
  if (!asking)
    return (
      <button type="button" className="text-button projects-reset" onClick={() => setAsking(true)}>
        Use the defaults
      </button>
    )
  return (
    <div className="projects-confirm" role="group" aria-labelledby={questionId}>
      <p id={questionId}>Remove the settings of this project? The defaults and the detected repository apply again.</p>
      {error ? (
        <p role="alert" className="view-alert">
          The settings were not removed. {error}
        </p>
      ) : null}
      <div className="settings-actions">
        <button
          type="button"
          className="text-button projects-danger"
          disabled={pending}
          onClick={async () => {
            setPending(true)
            try {
              await writes.reset(item.project)
              announce('The project uses the defaults')
              onDone()
            } catch (failure) {
              setError(failure instanceof Error ? failure.message : String(failure))
              setPending(false)
            }
          }}
        >
          Remove the settings
        </button>
        <button type="button" className="text-button" autoFocus onClick={() => setAsking(false)}>
          Keep them
        </button>
      </div>
    </div>
  )
}

/**
 * The edit form of one project, inside the dialog, the sheet or the project page.
 * - Without `onClose`, the form has no Cancel button and stays open after a save (the project page). The page gives the form a `key` that follows the stored values.
 */
export function EditForm({
  item,
  defaults,
  onClose,
}: {
  item: ProjectItem
  defaults: TicketSettings
  onClose?: () => void
}) {
  const writes = useProjectWrites()
  return (
    <SettingsForm
      saved={draftFrom(item)}
      defaults={defaults}
      repoPlaceholder={item.detected_repo_url}
      aliasPlaceholder={projectName(item.project)}
      onSave={async (input) => {
        await writes.save(item.project, input)
        onClose?.()
      }}
      {...(onClose ? { onCancel: onClose } : {})}
      extra={item.configured ? <ResetControl item={item} onDone={() => onClose?.()} /> : null}
    />
  )
}
