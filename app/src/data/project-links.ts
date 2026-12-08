import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import { z } from 'zod'
import {
  type ProjectItem,
  ProjectKey,
  type ProjectList,
  projectItemSchema,
  projectListSchema,
  type ProjectSettingsInput,
  TICKET_ID_PLACEHOLDER,
} from '../../shared/contract'
import { fetchJson } from './client'
import { NO_PROJECT_VALUE, projectName } from './format'

/**
 * `GET /api/ai/projects`, `PUT` and `DELETE /api/ai/projects/<project>` (`app/server/projects.ts`).
 * <agent>A 503 means the Ask module is not deployed. Links then fall back to {@link NO_PROJECT_SETTINGS}: no ticket and no repository links, PR links still work.</agent>
 */
export const PROJECTS_ROUTE = '/api/ai/projects'

/**
 * Query keys of the project settings.
 * <agent>Invalidate {@link projectKeys.all} after {@link saveProject} or {@link deleteProject}, so every link on the page uses the new settings.</agent>
 */
export const projectKeys = { all: ['ai-projects'] as const }

/** The settings that the link helpers read for one project. */
export interface ProjectLinkSettings {
  /** The effective repository page: the stored URL, else `https://github.com/<detected_repo>`, else `''`. */
  repo_url: string
  /** The effective prefixes. The SQL ticket rule already applied them to every ticket that a query returns. */
  ticket_prefixes: readonly string[]
  /** The effective link template with `{id}`, or `''`. */
  ticket_url: string
  /** The project's detected `owner/name` repository, or `''`. {@link prLabel} compares a PR with it. */
  detected_repo: string
  /** The display name of the project, or `''`. Use {@link projectLabel} to show a project. */
  alias: string
}

/** The settings when the list has not loaded or failed. */
export const NO_PROJECT_SETTINGS: ProjectLinkSettings = {
  repo_url: '',
  ticket_prefixes: [],
  ticket_url: '',
  detected_repo: '',
  alias: '',
}

const PR_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/
/** A GitHub owner: a letter or digit, then letters, digits or single hyphens, 39 characters at most. */
const GITHUB_OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9])*$/
const GITHUB_OWNER_MAX = 39
const GITHUB_REPO_NAME = /^[A-Za-z0-9._-]+$/

/**
 * The parts of an `owner/repo#123` ref that GitHub can have, else `undefined`.
 * - Refuses `../..#1`, `evil.example/x#1` and `-/-#0`: a security review transcript holds such text, and `idb_pr_refs` keeps it.
 * <agent>`idb_pr_ref_valid` in `stack/sql/097-projects.sql` is the SQL form of the same rule: `queries/session_cards.sql` drops these refs. Change both together.</agent>
 */
export function parsePrRef(ref: string): { owner: string; repo: string; number: string } | undefined {
  const match = PR_REF.exec(ref)
  if (!match) return undefined
  const [, owner = '', repo = '', number = ''] = match
  if (owner.length > GITHUB_OWNER_MAX || !GITHUB_OWNER.test(owner)) return undefined
  if (!GITHUB_REPO_NAME.test(repo) || repo === '.' || repo === '..') return undefined
  if (!/^[1-9]\d*$/.test(number)) return undefined
  return { owner, repo, number }
}
const GITHUB_REPO_URL = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i

/**
 * The text when it is an `http:` or `https:` URL, else `undefined`.
 * - Every helper in this file returns through it, so a stored `javascript:` or `data:` value never becomes a link.
 */
export function safeHttpUrl(text: string | null | undefined): string | undefined {
  if (!text) return undefined
  try {
    const { protocol } = new URL(text)
    return protocol === 'http:' || protocol === 'https:' ? text : undefined
  } catch {
    return undefined
  }
}

/** The ticket page: the template with `{id}` replaced by the encoded id. `undefined` with no template or no `{id}` in it. */
export function ticketUrl(settings: Pick<ProjectLinkSettings, 'ticket_url'>, id: string): string | undefined {
  if (!settings.ticket_url.includes(TICKET_ID_PLACEHOLDER)) return undefined
  return safeHttpUrl(settings.ticket_url.replace(TICKET_ID_PLACEHOLDER, encodeURIComponent(id)))
}

/** `owner/repo#123` → `https://github.com/owner/repo/pull/123`. `undefined` for a ref that {@link parsePrRef} refuses. */
export function prUrl(ref: string): string | undefined {
  const parts = parsePrRef(ref)
  return parts ? safeHttpUrl(`https://github.com/${parts.owner}/${parts.repo}/pull/${parts.number}`) : undefined
}

/** `owner/name` of a GitHub repository URL or an `owner/name` value, in lower case, else `''`. */
function repoKey(repo: string): string {
  const url = GITHUB_REPO_URL.exec(repo)
  if (url) return `${url[1]}/${url[2]}`.toLowerCase()
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo.toLowerCase() : ''
}

/**
 * The short name of a PR: `#123` when it is in the project's own repository, else `repo#123`. `''` for a ref that {@link parsePrRef} refuses, so no chip text is made from it.
 * @param projectRepo - `owner/name` or a GitHub URL, for example {@link ProjectLinkSettings.detected_repo} or `repo_url`.
 */
export function prLabel(ref: string, projectRepo: string): string {
  const parts = parsePrRef(ref)
  if (!parts) return ''
  const own = repoKey(projectRepo)
  return own !== '' && own === `${parts.owner}/${parts.repo}`.toLowerCase()
    ? `#${parts.number}`
    : `${parts.repo}#${parts.number}`
}

/** The effective repository page of a project, through {@link safeHttpUrl}. */
export function repoUrl(settings: Pick<ProjectLinkSettings, 'repo_url'>): string | undefined {
  return safeHttpUrl(settings.repo_url)
}

/** The settings of one project name from the list. A project that is not in the list gets the defaults and no repository. */
export function projectSettings(list: ProjectList | undefined, project: string): ProjectLinkSettings {
  if (!list) return NO_PROJECT_SETTINGS
  const item = list.projects.find((entry) => entry.project === project)
  if (item) return { ...item.effective, detected_repo: item.detected_repo, alias: item.alias ?? '' }
  return {
    repo_url: '',
    ticket_prefixes: list.defaults.ticket_prefixes,
    ticket_url: list.defaults.ticket_url,
    detected_repo: '',
    alias: '',
  }
}

/** The text and the tooltip of a project name. */
export interface ProjectLabel {
  /** The alias when the project has one, else {@link projectName}. */
  text: string
  /** The project name, for the `title` tooltip, when `text` is an alias. Filters and URLs always use the project name. */
  title: string | undefined
}

/** The {@link ProjectLabel} of a project name with the `alias` of its settings. */
export function projectLabel(project: string, alias: string): ProjectLabel {
  return alias === '' ? { text: projectName(project), title: undefined } : { text: alias, title: projectName(project) }
}

/** The names of the hidden projects in the list. The row filters already remove their data from every query. */
export const hiddenProjects = (list: ProjectList | undefined): string[] =>
  list?.projects.filter((item) => item.hidden).map((item) => item.project) ?? []

/** The path of one project. The "no project" row uses {@link ProjectKey.NonePath}, because a path segment cannot be empty. */
export function projectPath(project: string): string {
  return `${PROJECTS_ROUTE}/${encodeURIComponent(project === ProjectKey.None ? ProjectKey.NonePath : project)}`
}

/** The `name` search value of the project page. The "no project" row uses {@link ProjectKey.NonePath}, because an empty value drops the key. */
export const projectParam = (project: string): string => (project === ProjectKey.None ? ProjectKey.NonePath : project)

/** The item of the project page for a `name` value, or undefined. A hidden project gives undefined too: it must read as a project that does not exist. */
export function projectForParam(list: ProjectList, name: string): ProjectItem | undefined {
  const project = name === ProjectKey.NonePath ? ProjectKey.None : name
  const item = list.projects.find((entry) => entry.project === project)
  return item?.hidden ? undefined : item
}

export const fetchProjects = (signal?: AbortSignal): Promise<ProjectList> =>
  fetchJson(PROJECTS_ROUTE, projectListSchema, signal ? { signal } : {})

/** Stores the settings of one project (`*` = the defaults). Answers the item in the list shape. */
export const saveProject = (project: string, input: ProjectSettingsInput): Promise<ProjectItem> =>
  fetchJson(projectPath(project), projectItemSchema, { method: 'PUT', body: JSON.stringify(input) })

/** Removes the project's own settings, so the defaults apply again. The server refuses `*`. */
export const deleteProject = (project: string): Promise<{ ok: boolean }> =>
  fetchJson(projectPath(project), z.object({ ok: z.boolean() }), { method: 'DELETE' })

/**
 * The project list, loaded once per 5 minutes, and {@link projectSettings} bound to it.
 * - `settingsFor` gives {@link NO_PROJECT_SETTINGS} while the list loads or after an error, so a row renders at once without links.
 * - `labelFor` gives the {@link projectLabel} of a project name: its alias, with the name as the tooltip.
 */
export function useProjectSettings() {
  const result = useQuery({
    queryKey: projectKeys.all,
    queryFn: ({ signal }) => fetchProjects(signal),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const { data } = result
  const settingsFor = useCallback((project: string) => projectSettings(data, project), [data])
  const labelFor = useCallback(
    (project: string) =>
      projectLabel(project, projectSettings(data, project === NO_PROJECT_VALUE ? ProjectKey.None : project).alias),
    [data],
  )
  return { ...result, settingsFor, labelFor }
}
