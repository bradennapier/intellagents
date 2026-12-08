/**
 * The "Projects" card of Settings (spec settings-onboarding M3): a "Hide" switch for each project.
 * - A hidden project has no row in any page, query or Ask answer: the row filters of `stack/clickhouse/users.d/idb.xml` remove its data. The data stays stored.
 * - Hidden projects collapse into one "N hidden projects" disclosure with their names only, so a screen recording of Settings shows no folder or repository.
 * - "No project" has no switch: the server refuses to hide it (`ProjectStore.put`).
 * - Only an owner account can change a switch (`canChange` of `GET /api/ai/projects`). The server answers 403 to another account.
 * @packageDocumentation
 */
import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { type ProjectItem, ProjectKey, type ProjectList } from '../../../shared/contract'
import { projectKeys, projectLabel, saveProject, useProjectSettings } from '../../data/project-links'
import { withSavedItem } from '../projects/projects-model'
import { ProjectSummary, SummaryPlace } from '../projects/ProjectSummary'

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function ProjectVisibility() {
  const query = useProjectSettings()
  const client = useQueryClient()
  const helpId = useId()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')

  /** Saves the hidden state, then marks every cached query result stale: the row filters change the rows of every saved query at once. */
  async function setHidden(project: string, hidden: boolean) {
    setPending(project)
    setError('')
    try {
      const item = await saveProject(project, { hidden })
      client.setQueryData<ProjectList>(projectKeys.all, (list) => (list ? withSavedItem(list, item) : list))
      void client.invalidateQueries()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project was not changed.')
    } finally {
      setPending(null)
    }
  }

  if (query.error)
    return (
      <p role="alert">
        The projects did not load.{' '}
        <button type="button" className="text-button" onClick={() => void query.refetch()}>
          Try again
        </button>
      </p>
    )
  if (!query.data) return <p role="status">Loading the projects…</p>
  const ownerOnly = !query.data.canChange
  const shown = query.data.projects.filter((item) => !item.hidden && item.project !== ProjectKey.None)
  const hidden = query.data.projects.filter((item) => item.hidden)
  const row = (item: ProjectItem) => (
    <ProjectSwitch
      key={item.project}
      item={item}
      disabled={ownerOnly || pending !== null}
      describedBy={helpId}
      onChange={(next) => void setHidden(item.project, next)}
    />
  )

  return (
    <div className="project-visibility">
      <div id={helpId} className="hook-settings-help">
        {ownerOnly ? <p>Only an owner account can hide a project.</p> : null}
        <p>
          A hidden project does not show on any page, in any query or in Ask. Its data stays stored, and the collector
          still sends its sessions. Show it again at any time.
        </p>
      </div>
      {shown.length > 0 ? <ul className="project-visibility-list">{shown.map(row)}</ul> : <p>No projects yet.</p>}
      {hidden.length > 0 ? (
        <details className="project-visibility-hidden">
          <summary>{plural(hidden.length, 'hidden project')}</summary>
          <ul className="project-visibility-list">{hidden.map(row)}</ul>
        </details>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  )
}

/** One project: its name (the alias, with the project name as the tooltip) and its "Hide" switch. */
function ProjectSwitch({
  item,
  disabled,
  describedBy,
  onChange,
}: {
  item: ProjectItem
  disabled: boolean
  describedBy: string
  onChange: (hidden: boolean) => void
}) {
  const id = useId()
  const label = projectLabel(item.project, item.alias ?? '')
  return (
    <li>
      <span className="project-visibility-name" title={label.title ?? label.text}>
        {label.text}
      </span>
      <label className="hook-settings-switch" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={item.hidden ?? false}
          disabled={disabled}
          aria-label={`Hide ${label.text}`}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.checked)}
        />
        Hide
      </label>
      <ProjectSummary item={item} place={SummaryPlace.Settings} />
    </li>
  )
}
