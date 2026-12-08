/**
 * The "Projects" card of Settings: the discovery list (spec settings-onboarding M4). It replaces the M3 list of "Hide" switches.
 * - Each row: the name, the alias, the "Ingest" switch and the facts of the scan, then the "Hide" switch and "Edit" (the Projects edit dialog).
 * - A hidden project has no row in any page, query or Ask answer: the row filters of `stack/clickhouse/users.d/idb.xml` remove its data. The data stays stored, and the collector still sends it while its ingest choice is on.
 * - Hidden projects collapse into one "N hidden projects" disclosure with their names only, so a screen recording of Settings shows no repository.
 * - "No project" has no "Hide" switch: the server refuses to hide it (`ProjectStore.put`).
 * - Only an owner account can change a choice (`canChange`). The server answers 403 to another account.
 * <agent>Each project row renders its actions as the children of `DiscoveryRow`: a new per-project action is one more child there.</agent>
 * @packageDocumentation
 */
import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { IngestMode, ProjectKey, type ProjectSettingsInput } from '../../../shared/contract'
import { discoveryKeys, useDiscovery, useProjectChange } from '../../data/discovery'
import { projectLabel, useProjectSettings } from '../../data/project-links'
import { EditDialog } from '../projects/ProjectsPage'
import { ProjectSummary, SummaryPlace } from '../projects/ProjectSummary'
import { discoveryRows, type DiscoveryListRow, emptyProjectItem } from './discovery-model'
import { DiscoveryRow, IngestAllSwitch, ScanProgress } from './DiscoveryRows'

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function ProjectVisibility() {
  const discovery = useDiscovery()
  const projects = useProjectSettings()
  const change = useProjectChange()
  const client = useQueryClient()
  const helpId = useId()
  const [pending, setPending] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function save(project: string, input: Pick<ProjectSettingsInput, 'alias' | 'hidden' | 'ingest'>) {
    setPending(project)
    setError('')
    try {
      await change(project, input)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project was not changed.')
    } finally {
      setPending(null)
    }
  }

  if (discovery.error)
    return (
      <p role="alert">
        The projects did not load.{' '}
        <button type="button" className="text-button" onClick={() => void discovery.refetch()}>
          Try again
        </button>
      </p>
    )
  if (!discovery.data) return <p role="status">Loading the projects…</p>
  const answer = discovery.data
  const ownerOnly = !answer.canChange
  const disabled = ownerOnly || pending !== null
  const { shown, hidden } = discoveryRows(answer, projects.data)
  const defaults = projects.data?.defaults ?? { ticket_prefixes: [], ticket_url: '' }
  const edited = [...shown, ...hidden].find((row) => row.item.project === editing)
  const row = ({ item, stored }: DiscoveryListRow) => (
    <DiscoveryRow
      key={item.project}
      item={item}
      stored={stored}
      ingestAll={answer.ingestAll}
      disabled={disabled}
      onSave={(input) => void save(item.project, input)}
    >
      {item.project === ProjectKey.None ? null : (
        <HideSwitch
          name={projectLabel(item.project, item.alias).text}
          hidden={item.hidden}
          disabled={disabled}
          describedBy={helpId}
          onChange={(next) => void save(item.project, { hidden: next })}
        />
      )}
      <button
        type="button"
        className="text-button"
        data-edit-project={item.project}
        disabled={ownerOnly}
        aria-label={`Edit ${projectLabel(item.project, item.alias).text}`}
        onClick={() => setEditing(item.project)}
      >
        Edit
      </button>
      <ProjectSummary item={stored ?? emptyProjectItem(item.project, defaults)} place={SummaryPlace.Settings} />
    </DiscoveryRow>
  )

  return (
    <div className="project-visibility">
      <div id={helpId} className="hook-settings-help">
        {ownerOnly ? <p>Only an owner account can change a project.</p> : null}
        <p>
          Ingest sends the sessions of a project to the database. Off stops new lines, and the stored lines stay. A
          hidden project does not show on any page, in any query or in Ask, and its data stays stored.
        </p>
      </div>
      <IngestAllSwitch
        on={answer.ingestAll}
        disabled={disabled}
        onChange={(on) => void save(ProjectKey.Defaults, { ingest: on ? IngestMode.On : IngestMode.Off })}
      />
      <ScanProgress scans={answer.scans} />
      {shown.length > 0 ? <ul className="discovery-list">{shown.map(row)}</ul> : <p>No projects yet.</p>}
      {hidden.length > 0 ? (
        <details className="project-visibility-hidden">
          <summary>{plural(hidden.length, 'hidden project')}</summary>
          <ul className="discovery-list">{hidden.map(row)}</ul>
        </details>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {edited ? (
        <EditDialog
          key={edited.item.project}
          item={edited.stored ?? emptyProjectItem(edited.item.project, defaults)}
          defaults={defaults}
          onClose={() => {
            setEditing(null)
            void client.invalidateQueries({ queryKey: discoveryKeys.list })
          }}
        />
      ) : null}
    </div>
  )
}

/** The "Hide" switch of one project. */
function HideSwitch({
  name,
  hidden,
  disabled,
  describedBy,
  onChange,
}: {
  name: string
  hidden: boolean
  disabled: boolean
  describedBy: string
  onChange: (hidden: boolean) => void
}) {
  const id = useId()
  return (
    <label className="hook-settings-switch" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={hidden}
        disabled={disabled}
        aria-label={`Hide ${name}`}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.checked)}
      />
      Hide
    </label>
  )
}
