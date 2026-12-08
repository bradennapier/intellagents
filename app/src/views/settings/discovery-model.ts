import {
  IngestMode,
  type ProjectItem,
  ProjectKey,
  type ProjectList,
  type TicketSettings,
} from '../../../shared/contract'
import { type DiscoveredProject, type DiscoveryAnswer, ingestOn } from '../../../shared/discovery'

/** One row of the discovery list. `stored` is the item of `GET /api/ai/projects`, when the project has one. */
export interface DiscoveryListRow {
  item: DiscoveredProject
  stored: ProjectItem | undefined
}

/**
 * The rows of the Settings "Projects" card: the discovered projects, then each stored project with no discovered folder.
 * - A stored project with no folder comes from a computer whose collector is older than M4, or from a folder that no longer exists.
 * - `*` never shows as a row: it is the "Ingest all" switch.
 */
export function discoveryRows(
  answer: DiscoveryAnswer,
  list: ProjectList | undefined,
): {
  shown: DiscoveryListRow[]
  hidden: DiscoveryListRow[]
} {
  const stored = new Map((list?.projects ?? []).map((item) => [item.project, item]))
  const found = new Set(answer.projects.map((item) => item.project))
  const extra = (list?.projects ?? [])
    .filter((item) => !found.has(item.project) && item.project !== ProjectKey.Defaults)
    .map((item): DiscoveredProject => ({
      project: item.project,
      alias: item.alias ?? '',
      hidden: item.hidden ?? false,
      ingest: item.ingest ?? IngestMode.Inherit,
      harnesses: [],
      hosts: [],
      repo: item.detected_repo,
      last_ts: item.last_ts,
      bytes: 0,
      files: 0,
    }))
  const rows = [...answer.projects, ...extra].map((item) => ({ item, stored: stored.get(item.project) }))
  return { shown: rows.filter((row) => !row.item.hidden), hidden: rows.filter((row) => row.item.hidden) }
}

/** The projects that the collectors send: each project that is not hidden and whose choice resolves to on. */
export const ingestedCount = (answer: DiscoveryAnswer): number =>
  answer.projects.filter((item) => !item.hidden && ingestOn(item.ingest, answer.ingestAll)).length

/** A project item with no settings and no stored session, for the edit dialog of a project that only a scan found. */
export const emptyProjectItem = (project: string, defaults: TicketSettings): ProjectItem => ({
  project,
  sessions: 0,
  last_ts: '',
  detected_repo: '',
  detected_repo_url: '',
  repo_url: '',
  ticket_prefixes: [],
  ticket_url: '',
  configured: false,
  effective: { ...defaults, repo_url: '' },
})

/**
 * The stored choice for a new switch position.
 * - A project whose switch matches "Ingest all" follows it ({@link IngestMode.Inherit}), so a later change of that switch applies to it too.
 * - Else the project stores its own on or off.
 */
export const ingestChoice = (on: boolean, ingestAll: boolean): IngestMode =>
  on === ingestAll ? IngestMode.Inherit : on ? IngestMode.On : IngestMode.Off
