import '../trends/fields.css'
import '../../shell/results/results.css'
import './projects.css'
import { useQueryClient } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  type ProjectItem,
  ProjectKey,
  type ProjectList,
  type ProjectSettingsInput,
  type TicketSettings,
} from '../../../shared/contract'
import { projectName } from '../../data/format'
import { deleteProject, projectKeys, projectLabel, saveProject, useProjectSettings } from '../../data/project-links'
import { announce } from '../../shell/announce'
import { Card } from '../../shell/Card'
import { usePhone } from '../../shell/phone'
import { Sheet, SheetSize } from '../../shell/sheet/Sheet'
import { ViewHeader } from '../../shell/View'
import { draftFrom, withoutOwnSettings, withSavedItem } from './projects-model'
import { ProjectAiSettings } from './ProjectAiSettings'
import { ProjectsList } from './ProjectsList'
import { ProjectSummary, SummaryPlace } from './ProjectSummary'
import { SettingsForm } from './SettingsForm'

/** Placeholder rows while the list loads. A fixed count, so the page does not jump when the rows arrive. */
const SKELETON_ROWS = 6

/** The cache writes after a save or a delete: the new values show at once, then the refetch brings the effective values of every row. */
function useProjectWrites() {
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

/** The settings that apply to every project with no settings of its own. */
function DefaultsCard({ defaults, list }: { defaults: TicketSettings; list: ProjectList }) {
  const writes = useProjectWrites()
  return (
    <Card title="Defaults" className="projects-defaults">
      <p className="projects-card-note">
        These settings apply to every project that has no ticket settings of its own.
      </p>
      <SettingsForm
        key={JSON.stringify(defaults)}
        saved={draftFrom(defaults)}
        repoPlaceholder={null}
        revert
        project={ProjectKey.Defaults}
        onSave={(input) => writes.save(ProjectKey.Defaults, { ...input, repo_url: '' })}
      />
      <ProjectAiSettings project={ProjectKey.Defaults} ai={list.ai_defaults} />
    </Card>
  )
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

/** The edit form of one project, inside the dialog or the sheet. */
function EditForm({ item, defaults, onClose }: { item: ProjectItem; defaults: TicketSettings; onClose: () => void }) {
  const writes = useProjectWrites()
  return (
    <SettingsForm
      saved={draftFrom(item)}
      defaults={defaults}
      repoPlaceholder={item.detected_repo_url}
      aliasPlaceholder={projectName(item.project)}
      onSave={async (input) => {
        await writes.save(item.project, input)
        onClose()
      }}
      onCancel={onClose}
      extra={item.configured ? <ResetControl item={item} onDone={onClose} /> : null}
    />
  )
}

/** The edit form with the AI job settings and the summary of the project (spec settings-onboarding M5). */
function EditPanel(props: { item: ProjectItem; defaults: TicketSettings; onClose: () => void }) {
  return (
    <>
      <EditForm {...props} />
      <ProjectAiSettings project={props.item.project} ai={props.item.ai} />
      <ProjectSummary item={props.item} place={SummaryPlace.Dialog} />
    </>
  )
}

/**
 * The edit dialog: a modal `<dialog>` on a desktop, the shared {@link Sheet} on a phone.
 * - The desktop dialog closes with Escape, Cancel and the close button. A click outside does not close it, so typed values are not lost (modern-web-guidance "dialog", `closedby` none for a form).
 * - The first field gets the focus after `showModal()`: React handles `autoFocus` in script, so the dialog focus steps do not see it. The browser returns the focus to the "Edit" button on close.
 */
export function EditDialog({
  item,
  defaults,
  onClose,
}: {
  item: ProjectItem
  defaults: TicketSettings
  onClose: () => void
}) {
  const phone = usePhone()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const label = projectLabel(item.project, item.alias ?? '')
  const title = label.text

  useLayoutEffect(() => {
    if (phone) return
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input')?.focus()
  }, [phone])

  if (phone)
    return (
      <Sheet open onClose={onClose} title={title} size={SheetSize.Content} className="projects-sheet">
        <div className="sheet-pad">
          <EditPanel item={item} defaults={defaults} onClose={onClose} />
        </div>
      </Sheet>
    )
  return (
    <dialog ref={dialogRef} className="projects-dialog" aria-labelledby={titleId} onClose={onClose}>
      <header className="projects-dialog-head">
        <h2 id={titleId} title={label.title}>
          {title}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={`Close ${title}`}
          onClick={() => dialogRef.current?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      <div className="projects-dialog-body">
        <EditPanel item={item} defaults={defaults} onClose={() => dialogRef.current?.close()} />
      </div>
    </dialog>
  )
}

/**
 * The projects list and the edit dialog of one project.
 * - Closing the editor puts the focus on the row's "Edit" button. The browser's own focus return fails after "Use the defaults": the focused confirm button unmounts first, and the focus then fell to the page heading (review F11).
 */
function ProjectsSection({ list }: { list: ProjectList }) {
  const [editing, setEditing] = useState<string | null>(null)
  const item = editing === null ? undefined : list.projects.find((entry) => entry.project === editing)
  const closeEditor = (project: string) => {
    setEditing(null)
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(`[data-edit-project="${CSS.escape(project)}"]`)
        ?.focus({ preventScroll: true }),
    )
  }
  return (
    <>
      <ProjectsList list={list} onEdit={setEditing} />
      {item ? (
        <EditDialog key={item.project} item={item} defaults={list.defaults} onClose={() => closeEditor(item.project)} />
      ) : null}
    </>
  )
}

function LoadingState() {
  return (
    <div className="projects-loading" aria-busy="true" aria-label="Loading the projects">
      <div className="projects-skeleton-card" />
      <div className="projects-skeleton-table">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <div key={index} className="projects-skeleton-row">
            <span />
            <span />
            <span />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The Projects page: the defaults card, then the projects in the result list form of the Sessions list (spec v03), with an edit dialog.
 * - The page ignores the global filters: `ignoresFilters` in `shell/nav.ts` lists `/projects`. The session counts are for all time and every origin, so the Sessions links set the range and the origin to all (review F2).
 * - Every link to a stored URL goes through the helpers of `data/project-links.ts`, never straight into `href`.
 */
export function ProjectsPage() {
  const query = useProjectSettings()
  return (
    <div className="view projects">
      <ViewHeader
        title="Projects"
        filters={false}
        intro="Repository and ticket settings for each project. The Sessions list uses them for its links."
      />
      {query.error ? (
        <div role="alert" className="view-alert projects-error">
          <p>The projects did not load. {query.error.message}</p>
          <button
            type="button"
            className="text-button"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? 'Retrying' : 'Retry'}
          </button>
        </div>
      ) : query.data ? (
        <>
          <DefaultsCard defaults={query.data.defaults} list={query.data} />
          <section className="projects-list" aria-labelledby="projects-list-title">
            <h2 id="projects-list-title">Projects</h2>
            <ProjectsSection list={query.data} />
          </section>
        </>
      ) : (
        <LoadingState />
      )}
    </div>
  )
}
