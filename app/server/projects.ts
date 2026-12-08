import { z } from 'zod'
import {
  IngestMode,
  PROJECT_NAME_MAX,
  type ProjectAgent,
  type ProjectHost,
  ProjectKey,
  projectItemSchema,
  type ProjectItem,
  type ProjectList,
  type ProjectSettingsInput,
  type TicketSettings,
} from '../shared/contract'
import {
  INHERIT_AI,
  JobSwitch,
  type ProjectAi,
  type ProjectAiInput,
  type ProjectSummary,
  projectSummarySchema,
  resolvedDefaults,
  TitleMode,
} from '../shared/ai-jobs'
import { ClickHouseError, type ClickHouseClient, type ClickHouseClients } from './clickhouse'
import { AiTable, HttpStatus } from './constants'
import { RequestError } from './errors'
import { nextTimestamp } from './store'

const settingsRowSchema = z.object({
  project: z.string(),
  repo_url: z.string(),
  ticket_prefixes: z.array(z.string()),
  ticket_url: z.string(),
  /** The defaults keep a row of a server from before the alias and hidden columns (`stack/sql/098-hidden-projects.sql`) valid. */
  alias: z.string().default(''),
  hidden: z.number().default(0),
  /** The defaults keep a row of a server from before the AI job columns (`stack/sql/101-ai-jobs.sql`) valid. */
  ai_titles: z.enum(TitleMode).default(TitleMode.Inherit),
  ai_summaries: z.enum(JobSwitch).default(JobSwitch.Inherit),
  ai_model_provider: z.string().default(''),
  ai_model: z.string().default(''),
  hook_analysis: z.enum(JobSwitch).default(JobSwitch.Inherit),
  /** The default keeps a row of a server from before the ingest column (`stack/sql/100-discovery.sql`) valid. */
  ingest: z.enum(IngestMode).default(IngestMode.Inherit),
  deleted: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
})
type SettingsRow = z.infer<typeof settingsRowSchema>
type AiColumn = 'ai_titles' | 'ai_summaries' | 'ai_model_provider' | 'ai_model' | 'hook_analysis'

/** The AI job settings of a stored row. The model is a choice only when both columns hold a value. */
export function aiOf(row: Partial<Pick<SettingsRow, AiColumn>> | undefined): ProjectAi {
  if (!row) return INHERIT_AI
  const provider = row.ai_model_provider ?? ''
  const model = row.ai_model ?? ''
  return {
    ai_titles: row.ai_titles ?? TitleMode.Inherit,
    ai_summaries: row.ai_summaries ?? JobSwitch.Inherit,
    ai_model: provider && model ? { provider, model } : null,
    hook_analysis: row.hook_analysis ?? JobSwitch.Inherit,
  }
}

/** The AI job columns to store: each field of `input` over the stored row ({@link ProjectStore.put}). */
function aiColumns(input: ProjectAiInput, stored: SettingsRow | undefined): Pick<SettingsRow, AiColumn> {
  const previous = aiOf(stored)
  const model = input.ai_model === undefined ? previous.ai_model : input.ai_model
  return {
    ai_titles: input.ai_titles ?? previous.ai_titles,
    ai_summaries: input.ai_summaries ?? previous.ai_summaries,
    ai_model_provider: model?.provider ?? '',
    ai_model: model?.model ?? '',
    hook_analysis: input.hook_analysis ?? previous.hook_analysis,
  }
}

/** ClickHouse `UNKNOWN_TABLE`: `ai.project_summaries` does not exist before `migrate` applies `101-ai-jobs.sql`. */
const UNKNOWN_TABLE = 60

/** The AI job settings of each `ai.projects` row that is not deleted, the `*` row too. The AI jobs and the hook analysis route read them. */
export async function readProjectAi(reader: ClickHouseClient): Promise<Map<string, ProjectAi>> {
  const result = await reader.query(
    `SELECT project, ai_titles, ai_summaries, ai_model_provider, ai_model, hook_analysis FROM ${AiTable.Projects} FINAL WHERE deleted = 0`,
  )
  return new Map(result.rows.map((row) => [String(row.project), aiOf(aiRowSchema.parse(row))]))
}
const aiRowSchema = settingsRowSchema.pick({
  ai_titles: true,
  ai_summaries: true,
  ai_model_provider: true,
  ai_model: true,
  hook_analysis: true,
})

/** True when a row stores a repository or ticket setting. */
const hasLinkSettings = (row: SettingsRow): boolean =>
  row.repo_url !== '' || row.ticket_prefixes.length > 0 || row.ticket_url !== ''

/**
 * True when a row stores an alias, the hidden state, an own ingest choice or an AI job setting. "Use the defaults"
 * (`ProjectStore.remove`) keeps these.
 */
const hasDisplaySettings = (row: SettingsRow): boolean =>
  row.alias !== '' ||
  row.hidden === 1 ||
  row.ingest !== IngestMode.Inherit ||
  JSON.stringify(aiOf(row)) !== JSON.stringify(INHERIT_AI)

/** True when "Use the defaults" has something to remove: a row with link settings, or a row with none of {@link hasDisplaySettings}. */
const isConfigured = (row: SettingsRow | undefined): boolean =>
  row !== undefined && (hasLinkSettings(row) || !hasDisplaySettings(row))

const activityRowSchema = z.object({
  project: z.string(),
  host: z.string(),
  harness: z.string(),
  repo: z.string(),
  model: z.string(),
  sessions: z.number(),
  first_ts: z.string(),
  last_ts: z.string(),
})
type ActivityRow = z.infer<typeof activityRowSchema>

const folderRowSchema = z.object({
  project: z.string(),
  host: z.string(),
  cwd: z.string(),
  in_worktree: z.coerce.number(),
  sessions: z.number(),
  worktrees: z.array(z.string()),
  branches: z.array(z.string()),
})
type FolderRow = z.infer<typeof folderRowSchema>

/** Repository names that can safely become a GitHub URL. `bin/idb` stores a bare folder name when a repository has no remote. */
const OWNER_REPO = /^[\w.-]+\/[\w.-]+$/

/** Folders of linked worktrees that the `worktree` column does not always mark (an agent that changed into one, a T3 Code worktree). */
const WORKTREE_PATH = /\/\.(?:claude\/worktrees|t3\/worktrees|worktrees)\//

/**
 * Top-level sessions per project, machine, agent program, repository and model, with their first and last activity.
 * - A flat grouping (about 40 rows without the model): the server sums it per project and per machine. About 25 ms for all time.
 * - `model` follows the rule of `idb.sessions.model` (`stack/sql/090-views.sql`), but it also skips `<synthetic>`: it only picks the mark of a program.
 * <agent>Reads `idb.parts` (no FINAL: count, min, max, any and anyLast are safe with unmerged duplicates). Keep it this cheap: a `cwd` or `git_branch` read here doubled the time (they are plain strings of 115 MB and 42 MB), so those come from {@link FOLDERS_SQL}.</agent>
 */
const ACTIVITY_SQL = `SELECT project, host, harness, repo, model, count() AS sessions, min(first_ts) AS first_ts, max(last_ts) AS last_ts
FROM (
  SELECT session_id, anyIf(project, project != '') AS project, any(host) AS host, any(harness) AS harness, anyIf(repo, repo != '') AS repo,
    anyLastIf(model, model NOT IN ('', '<synthetic>')) AS model, min(ts) AS first_ts, max(ts) AS last_ts
  FROM idb.parts WHERE session_id = root_session_id GROUP BY session_id
)
GROUP BY project, host, harness, repo, model`

/**
 * Top-level sessions per project, machine, folder and "in a worktree", with their worktree and branch names.
 * - `idb.agents` holds one row per session and machine with its last `cwd`, `worktree` and `git_branch` (about 9,000 rows, about 6 ms).
 * - Its `project` comes from the same `idb_project_of` as `idb.parts`.
 */
const FOLDERS_SQL = `SELECT project, host, cwd, toUInt8(worktree != '') AS in_worktree, count() AS sessions,
  groupUniqArrayIf(toString(worktree), worktree != '') AS worktrees, groupUniqArrayIf(git_branch, git_branch NOT IN ('', 'HEAD')) AS branches
FROM idb.agents FINAL WHERE session_id = root_session_id
GROUP BY project, host, cwd, in_worktree`

/** The last part of a folder path, in lower case. */
const lastPathPart = (path: string): string => path.replace(/\/+$/, '').split('/').pop()?.toLowerCase() ?? ''

/**
 * The folder of the main checkout of `project` on one machine, with its session count, from the {@link FOLDERS_SQL} rows of that machine.
 * - Candidates: folders of sessions with no worktree, not under a worktree folder ({@link WORKTREE_PATH}).
 * - A folder whose last path part equals the project name wins (the project name comes from the repository name), then the most sessions, then the shorter path.
 * - `''` for the "no project" row: its sessions share no checkout.
 */
export function projectFolder(
  project: string,
  rows: readonly Pick<FolderRow, 'cwd' | 'in_worktree' | 'sessions'>[],
): { folder: string; sessions: number } {
  if (project === ProjectKey.None) return { folder: '', sessions: 0 }
  const name = project.toLowerCase()
  const best = rows
    .filter((row) => row.in_worktree === 0 && row.cwd !== '' && !WORKTREE_PATH.test(row.cwd))
    .sort(
      (a, b) =>
        Number(lastPathPart(b.cwd) === name) - Number(lastPathPart(a.cwd) === name) ||
        b.sessions - a.sessions ||
        a.cwd.length - b.cwd.length ||
        a.cwd.localeCompare(b.cwd),
    )[0]
  return best ? { folder: best.cwd, sessions: best.sessions } : { folder: '', sessions: 0 }
}

/** The facts of one project from the {@link ACTIVITY_SQL} and {@link FOLDERS_SQL} rows. */
interface ProjectActivity {
  sessions: number
  first_ts: string
  last_ts: string
  detected_repo: string
  hosts: ProjectHost[]
  agents: ProjectAgent[]
  worktrees: number
  branches: number
}

const add = (map: Map<string, number>, key: string, value: number) => map.set(key, (map.get(key) ?? 0) + value)
const minTime = (a: string, b: string) => (a === '' || (b !== '' && b < a) ? b : a)
const maxTime = (a: string, b: string) => (b > a ? b : a)
/** Keys by count, largest first, then by name. */
const ranked = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))

/** Folds the flat rows of both queries into one {@link ProjectActivity} per project. */
export function projectActivity(
  activity: readonly ActivityRow[],
  folders: readonly FolderRow[],
): Map<string, ProjectActivity> {
  const result = new Map<string, ProjectActivity>()
  const projects = new Set(activity.map((row) => row.project))
  for (const project of projects) {
    const rows = activity.filter((row) => row.project === project)
    const folderRows = folders.filter((row) => row.project === project)
    const repos = new Map<string, number>()
    const harnesses = new Map<string, number>()
    const harnessModels = new Map<string, Map<string, number>>()
    const hosts = new Map<string, { sessions: number; first_ts: string; last_ts: string }>()
    for (const row of rows) {
      if (row.repo.includes('/')) add(repos, row.repo, row.sessions)
      add(harnesses, row.harness, row.sessions)
      if (row.model !== '') {
        const models = harnessModels.get(row.harness) ?? new Map<string, number>()
        harnessModels.set(row.harness, add(models, row.model, row.sessions))
      }
      const host = hosts.get(row.host) ?? { sessions: 0, first_ts: '', last_ts: '' }
      hosts.set(row.host, {
        sessions: host.sessions + row.sessions,
        first_ts: minTime(host.first_ts, row.first_ts),
        last_ts: maxTime(host.last_ts, row.last_ts),
      })
    }
    const hostList = [...hosts]
      .map(([host, stats]): ProjectHost => {
        const own = folderRows.filter((row) => row.host === host)
        const chosen = projectFolder(project, own)
        return {
          host,
          ...stats,
          folder: chosen.folder,
          folder_sessions: chosen.sessions,
          folders: new Set(own.map((row) => row.cwd).filter((cwd) => cwd !== '')).size,
          worktree_sessions: own.filter((row) => row.in_worktree !== 0).reduce((sum, row) => sum + row.sessions, 0),
        }
      })
      .sort((a, b) => b.sessions - a.sessions || a.host.localeCompare(b.host))
    /** The old rule: the most sessions, then the larger name (`argMaxIf(repo, (sessions, repo))`). */
    const detected = [...repos].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? ''
    result.set(project, {
      sessions: rows.reduce((sum, row) => sum + row.sessions, 0),
      first_ts: rows.reduce((time, row) => minTime(time, row.first_ts), ''),
      last_ts: rows.reduce((time, row) => maxTime(time, row.last_ts), ''),
      detected_repo: detected,
      hosts: hostList,
      agents: ranked(harnesses).map(([harness, sessions]) => ({
        harness,
        sessions,
        model: ranked(harnessModels.get(harness) ?? new Map<string, number>())[0]?.[0] ?? '',
      })),
      worktrees: new Set(folderRows.flatMap((row) => row.worktrees)).size,
      branches: new Set(folderRows.flatMap((row) => row.branches)).size,
    })
  }
  return result
}

/** `https://github.com/<owner>/<name>` for an `owner/name` value, else `''`. */
export function githubUrl(repo: string): string {
  return OWNER_REPO.test(repo) ? `https://github.com/${repo}` : ''
}

/**
 * Reads the `/api/ai/projects/<project>` path segment. `(none)` is the "no project" row.
 * @throws RequestError when the segment is not valid percent-encoding, is empty, or is longer than {@link PROJECT_NAME_MAX} characters.
 */
export function projectFromPath(segment: string): string {
  let name: string
  try {
    name = decodeURIComponent(segment)
  } catch {
    throw new RequestError('The project name is not a valid URL value.')
  }
  if (name === ProjectKey.NonePath) return ProjectKey.None
  if (name.trim() === '') throw new RequestError(`Use ${ProjectKey.NonePath} for the sessions with no project.`)
  if (name.length > PROJECT_NAME_MAX)
    throw new RequestError(`A project name must have ${PROJECT_NAME_MAX} characters or fewer.`)
  return name
}

function defaultsOf(rows: SettingsRow[]): TicketSettings {
  const row = rows.find((item) => item.project === ProjectKey.Defaults)
  return { ticket_prefixes: row?.ticket_prefixes ?? [], ticket_url: row?.ticket_url ?? '' }
}

function itemOf(
  project: string,
  activity: ProjectActivity | undefined,
  own: SettingsRow | undefined,
  defaults: TicketSettings,
  summary: ProjectSummary | null = null,
): ProjectItem {
  const detectedRepo = activity?.detected_repo ?? ''
  const detectedUrl = githubUrl(detectedRepo)
  const repoUrl = own?.repo_url ?? ''
  const prefixes = own?.ticket_prefixes ?? []
  const ticketUrl = own?.ticket_url ?? ''
  return projectItemSchema.parse({
    project,
    sessions: activity?.sessions ?? 0,
    last_ts: activity?.last_ts ?? '',
    first_ts: activity?.first_ts ?? '',
    hosts: activity?.hosts ?? [],
    agents: activity?.agents ?? [],
    worktrees: activity?.worktrees ?? 0,
    branches: activity?.branches ?? 0,
    detected_repo: detectedRepo,
    detected_repo_url: detectedUrl,
    repo_url: repoUrl,
    ticket_prefixes: prefixes,
    ticket_url: ticketUrl,
    configured: isConfigured(own),
    alias: own?.alias ?? '',
    hidden: own?.hidden === 1,
    ai: aiOf(own),
    summary: own?.hidden === 1 ? null : summary,
    ingest: own?.ingest ?? IngestMode.Inherit,
    effective: {
      repo_url: repoUrl || detectedUrl,
      ticket_prefixes: prefixes.length ? prefixes : defaults.ticket_prefixes,
      ticket_url: ticketUrl || defaults.ticket_url,
    },
  })
}

/**
 * The project settings of `GET`, `PUT` and `DELETE /api/ai/projects`. Reads as `reader`, writes as `agent`.
 * - `PUT` and `DELETE` need an owner account (`rest.ts`): the `hidden` column controls the row filters of `stack/clickhouse/users.d/idb.xml`.
 * <agent>
 * - The SQL ticket rule (`idb_project_tickets` in `stack/sql/097-projects.sql`) reads the same rows on each query, so a write here changes the tickets of every query at once.
 * - The UI reads the effective values through `app/src/data/project-links.ts`.
 * </agent>
 */
export class ProjectStore {
  /**
   * @param clients The Ask state database: `ai.projects` reads and writes.
   * @param telemetry The telemetry reader for `idb.*` ({@link ACTIVITY_SQL}, {@link FOLDERS_SQL}). It differs from `clients.reader` when Ask state has its own database (`AiStore.telemetryReader`, the combined preview).
   */
  constructor(
    private readonly clients: ClickHouseClients,
    private readonly telemetry: ClickHouseClient = clients.reader,
  ) {}

  private async settingsRows(): Promise<SettingsRow[]> {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Projects} FINAL WHERE deleted = 0 ORDER BY project`,
    )
    return result.rows.map((row) => settingsRowSchema.parse(row))
  }

  private async activityRows(): Promise<ActivityRow[]> {
    const result = await this.telemetry.query(ACTIVITY_SQL)
    return result.rows.map((row) => activityRowSchema.parse(row))
  }

  private async folderRows(): Promise<FolderRow[]> {
    const result = await this.telemetry.query(FOLDERS_SQL)
    return result.rows.map((row) => folderRowSchema.parse(row))
  }

  /** The newest summary of each project, as `reader`: the row filter removes the summaries of hidden projects. */
  private async summaries(): Promise<Map<string, ProjectSummary>> {
    try {
      const result = await this.clients.reader.query(
        `SELECT project, summary, model, created_at FROM ${AiTable.ProjectSummaries} ORDER BY created_at DESC LIMIT 1 BY project`,
      )
      return new Map(result.rows.map((row) => [String(row.project), projectSummarySchema.parse(row)]))
    } catch (error) {
      if (error instanceof ClickHouseError && error.code === UNKNOWN_TABLE) return new Map()
      throw error
    }
  }

  /** The 4 reads run at the same time: the answer waits for the slowest one ({@link ACTIVITY_SQL}). */
  async list(): Promise<ProjectList> {
    const [settings, activity, folders, summaries] = await Promise.all([
      this.settingsRows(),
      this.activityRows(),
      this.folderRows(),
      this.summaries(),
    ])
    const defaults = defaultsOf(settings)
    const own = new Map(settings.filter((row) => row.project !== ProjectKey.Defaults).map((row) => [row.project, row]))
    const byProject = projectActivity(activity, folders)
    const names = new Set([...byProject.keys(), ...own.keys()])
    const projects = [...names]
      .map((name) => {
        const settings = own.get(name)
        /** A hidden project shows its name only, also when the telemetry reader has no row filter. */
        const activity = settings?.hidden === 1 ? undefined : byProject.get(name)
        return itemOf(name, activity, settings, defaults, summaries.get(name))
      })
      .sort((a, b) => b.last_ts.localeCompare(a.last_ts) || a.project.localeCompare(b.project))
    const star = settings.find((row) => row.project === ProjectKey.Defaults)
    return { defaults, projects, ai_defaults: resolvedDefaults(star && aiOf(star)) }
  }

  private async item(project: string): Promise<ProjectItem> {
    const list = await this.list()
    if (project === ProjectKey.Defaults)
      return {
        ...itemOf(
          project,
          undefined,
          {
            project,
            repo_url: '',
            ...list.defaults,
            alias: '',
            hidden: 0,
            ...aiColumns({}, undefined),
            ingest: (await this.newestRow(project))?.ingest ?? IngestMode.Off,
            deleted: 0,
            created_at: '',
            updated_at: '',
          },
          list.defaults,
        ),
        ai: list.ai_defaults,
      }
    const found = list.projects.find((item) => item.project === project)
    if (!found) throw new RequestError('This project does not exist.', HttpStatus.NotFound)
    return found
  }

  /** The newest row of one project, also a deleted one: a new version must have a higher `updated_at` than a delete. */
  private async newestRow(project: string): Promise<SettingsRow | undefined> {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Projects} FINAL WHERE project = {project:String}`,
      { params: { project } },
    )
    return result.rows[0] === undefined ? undefined : settingsRowSchema.parse(result.rows[0])
  }

  /**
   * Stores the fields of `input` over the stored row, so a save of one field keeps the other columns.
   * - A deleted row counts as no row: its old values do not come back.
   * - The "no project" row cannot be hidden: a line with no folder has the project `''` in every session, so its row filter would remove lines of every project.
   */
  async put(project: string, input: ProjectSettingsInput, ai: ProjectAiInput = {}): Promise<ProjectItem> {
    if (project === ProjectKey.Defaults && input.repo_url)
      throw new RequestError('The defaults cannot hold a repository URL.')
    if (project === ProjectKey.None && input.hidden)
      throw new RequestError('The sessions with no project cannot be hidden. Each session has lines with no folder.')
    const previous = await this.newestRow(project)
    const now = nextTimestamp(previous ? [previous.updated_at] : [])
    const stored = previous && previous.deleted === 0 ? previous : undefined
    await this.clients.agent.insert(AiTable.Projects, [
      {
        project,
        ...aiColumns(ai, stored),
        repo_url: input.repo_url ?? stored?.repo_url ?? '',
        ticket_prefixes: input.ticket_prefixes ?? stored?.ticket_prefixes ?? [],
        ticket_url: input.ticket_url ?? stored?.ticket_url ?? '',
        alias: input.alias ?? stored?.alias ?? '',
        hidden: input.hidden === undefined ? (stored?.hidden ?? 0) : Number(input.hidden),
        ingest:
          input.ingest ?? stored?.ingest ?? (project === ProjectKey.Defaults ? IngestMode.Off : IngestMode.Inherit),
        deleted: 0,
        created_at: stored?.created_at ?? now,
        updated_at: now,
      },
    ])
    return this.item(project)
  }

  /**
   * "Use the defaults": removes the repository and ticket settings of one project.
   * - The alias and the hidden state stay. A row with neither is marked deleted.
   */
  async remove(project: string): Promise<void> {
    if (project === ProjectKey.Defaults) throw new RequestError('The defaults cannot be deleted. Change them with PUT.')
    const previous = (await this.settingsRows()).find((row) => row.project === project)
    if (!previous || !isConfigured(previous))
      throw new RequestError('This project has no own settings.', HttpStatus.NotFound)
    await this.clients.agent.insert(AiTable.Projects, [
      {
        ...previous,
        ...(hasDisplaySettings(previous) ? { repo_url: '', ticket_prefixes: [], ticket_url: '' } : { deleted: 1 }),
        updated_at: nextTimestamp([previous.updated_at]),
      },
    ])
  }
}
