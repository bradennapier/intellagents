/**
 * The parts of the discovery list (spec settings-onboarding M4): the "Ingest all" switch, the scan of each computer and one row for each
 * project. The Settings "Projects" card (`ProjectVisibility.tsx`) and step 2 of the setup dialog (`views/setup/SetupDialog.tsx`) use them.
 * - A row shows no folder path, so a screen recording of the list shows no folder.
 * @packageDocumentation
 */
import './discovery.css'
import { type ReactNode, useId } from 'react'
import type { ProjectItem, ProjectSettingsInput } from '../../../shared/contract'
import { type DiscoveredProject, type DiscoveryScan, ingestOn } from '../../../shared/discovery'
import { formatAgo, formatBytes, formatNumber } from '../../data/format'
import { projectLabel } from '../../data/project-links'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { ingestChoice } from './discovery-model'

const plural = (count: number, word: string) => `${formatNumber(count)} ${word}${count === 1 ? '' : 's'}`

/** The `*` row as a switch. Off on a new install: the collectors then only discover. */
export function IngestAllSwitch({
  on,
  disabled,
  onChange,
}: {
  on: boolean
  disabled: boolean
  onChange: (on: boolean) => void
}) {
  const id = useId()
  return (
    <div className="discovery-all">
      <label className="hook-settings-switch" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={on}
          disabled={disabled}
          aria-describedby={`${id}-help`}
          onChange={(event) => onChange(event.target.checked)}
        />
        Ingest all discovered projects and sessions
      </label>
      <small id={`${id}-help`}>
        On: the collectors send each project that you did not turn off. Off: they send only the projects that you turn
        on.
      </small>
    </div>
  )
}

/** A native `<progress>` for the scan of each computer: the files whose first lines the collector read. */
export function ScanProgress({ scans }: { scans: readonly DiscoveryScan[] }) {
  const id = useId()
  if (!scans.length)
    return (
      <p className="discovery-note">
        No computer has sent a scan yet. A collector scans within a minute after it starts.
      </p>
    )
  return (
    <ul className="discovery-scans" aria-label="Scan of each computer">
      {scans.map((scan, index) => (
        <li key={scan.host}>
          <label htmlFor={`${id}-${index}`}>{scan.host}</label>
          <progress id={`${id}-${index}`} max={Math.max(scan.files_total, 1)} value={scan.files_seen} />
          <span>
            {scan.done_at
              ? `Scan done: ${plural(scan.files_total, 'file')}`
              : `${formatNumber(scan.files_seen)} of ${plural(scan.files_total, 'file')}`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * One project: its name, an "Alias" field and an "Ingest" switch, then its facts.
 * - `children` holds the actions of the row, for example the "Hide" switch and "Edit" of Settings.
 * - The alias saves when the field loses the focus or on Enter, only when the value changed.
 */
export function DiscoveryRow({
  item,
  stored,
  ingestAll,
  disabled,
  onSave,
  children,
}: {
  item: DiscoveredProject
  stored?: ProjectItem | undefined
  ingestAll: boolean
  disabled: boolean
  onSave: (input: Pick<ProjectSettingsInput, 'alias' | 'ingest'>) => void
  children?: ReactNode
}) {
  const id = useId()
  const label = projectLabel(item.project, item.alias)
  const on = ingestOn(item.ingest, ingestAll)
  const saveAlias = (value: string) => {
    if (value.trim() !== item.alias) onSave({ alias: value.trim() })
  }
  return (
    <li className="discovery-row">
      <div className="discovery-row-head">
        <strong className="discovery-name" title={label.title ?? label.text}>
          {label.text}
        </strong>
        <input
          key={item.alias}
          className="discovery-alias"
          defaultValue={item.alias}
          placeholder="Alias"
          maxLength={80}
          autoComplete="off"
          disabled={disabled}
          aria-label={`Alias of ${label.text}`}
          onBlur={(event) => saveAlias(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') saveAlias(event.currentTarget.value)
          }}
        />
        <label className="hook-settings-switch" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            role="switch"
            checked={on}
            disabled={disabled}
            aria-label={`Ingest ${label.text}`}
            onChange={(event) => onSave({ ingest: ingestChoice(event.target.checked, ingestAll) })}
          />
          Ingest
        </label>
      </div>
      {item.hidden ? null : <Facts item={item} stored={stored} />}
      {children ? <div className="toolbar discovery-actions">{children}</div> : null}
    </li>
  )
}

/** The facts of a row: programs, computers, repository, last activity and size. */
function Facts({ item, stored }: { item: DiscoveredProject; stored: ProjectItem | undefined }) {
  const facts: ReactNode[] = []
  if (item.harnesses.length)
    facts.push(
      <li key="programs" className="discovery-programs">
        {item.harnesses.map((entry) => (
          <span key={entry.harness}>
            <HarnessMark harness={entry.harness} title /> {plural(entry.files, 'session file')}
          </span>
        ))}
      </li>,
    )
  else if (stored?.sessions)
    facts.push(<li key="stored">{plural(stored.sessions, 'stored session')}. No collector scan names this project.</li>)
  if (item.hosts.length)
    facts.push(
      <li key="hosts">{item.hosts.map((entry) => `${entry.host}: ${plural(entry.folders, 'folder')}`).join(', ')}</li>,
    )
  if (item.repo) facts.push(<li key="repo">Repository {item.repo}</li>)
  if (item.last_ts)
    facts.push(
      <li key="activity">
        Last activity {formatAgo(item.last_ts)}
        {item.bytes ? `, ${formatBytes(item.bytes)}` : ''}
      </li>,
    )
  return facts.length ? <ul className="discovery-facts">{facts}</ul> : null
}
