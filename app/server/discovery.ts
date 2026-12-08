/**
 * The discovery list and the setup state (spec settings-onboarding M4).
 * - `GET /api/ai/discovery`: the folders of `idb.discovered`, folded per project, with the ingest choices of `ai.projects`.
 * - `GET` and `PUT /api/setup`: `needsSetup` and the `setup_done_at` time in the app-state SQLite (`install.sqlite`).
 * @packageDocumentation
 */
import { chmodSync, mkdirSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { IngestMode, ProjectKey } from '../shared/contract'
import {
  type DiscoveredProject,
  type DiscoveryAnswer,
  type DiscoveryScan,
  type SetupAnswer,
  setupDoneSchema,
} from '../shared/discovery'
import { accountId, isInstallOwner } from './account'
import type { ClickHouseClient } from './clickhouse'
import { AiTable, HttpMethod, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'

/**
 * One row of `idb.discovered` with its project. The reader's row filter removes the folders of hidden projects.
 * <agent>No FINAL cost worry: one row per computer, program and folder (hundreds of rows). `files > 0` drops the folders with no file left.</agent>
 */
const DISCOVERED_SQL = `SELECT idb_project_of(repo, cwd) AS project, host, harness, cwd, repo, files, bytes, last_ts
FROM idb.discovered FINAL WHERE files > 0`
const SCANS_SQL = `SELECT host, files_total, files_seen, toUnixTimestamp64Milli(done_at) AS done_ms
FROM idb.discovery_scans FINAL ORDER BY host`
const SETTINGS_SQL = `SELECT project, alias, hidden, ingest FROM ${AiTable.Projects} FINAL WHERE deleted = 0`
/** The marker that the first `migrate` of a new install writes (`stack/sql/100-discovery.sql`). */
export const NEW_INSTALL_MARKER = 'ingest-default-new'

const folderRowSchema = z.object({
  project: z.string(),
  host: z.string(),
  harness: z.string(),
  cwd: z.string(),
  repo: z.string(),
  files: z.number(),
  bytes: z.number(),
  last_ts: z.string(),
})
export type FolderRow = z.infer<typeof folderRowSchema>
const settingRowSchema = z.object({
  project: z.string(),
  alias: z.string().default(''),
  hidden: z.number().default(0),
  ingest: z.enum(IngestMode).default(IngestMode.Inherit),
})
export type SettingRow = z.infer<typeof settingRowSchema>
const scanRowSchema = z.object({
  host: z.string(),
  files_total: z.number(),
  files_seen: z.number(),
  done_ms: z.number(),
})

const ranked = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))

/**
 * Folds the folder rows into one item per project, with the choices of its settings row.
 * - A hidden project keeps its name and choices only, also when the reader of the rows has no row filter.
 * - The repository: an `owner/name` value first, then the value of the most files.
 */
export function foldDiscovery(
  rows: readonly FolderRow[],
  settings: readonly SettingRow[],
): Pick<DiscoveryAnswer, 'ingestAll' | 'projects'> {
  const own = new Map(settings.map((row) => [row.project, row]))
  const projects = new Map<string, FolderRow[]>()
  for (const row of rows) projects.set(row.project, [...(projects.get(row.project) ?? []), row])
  for (const row of settings) if (row.hidden === 1 && !projects.has(row.project)) projects.set(row.project, [])
  const items = [...projects].map(([project, all]): DiscoveredProject => {
    const setting = own.get(project)
    const hidden = setting?.hidden === 1
    const folders = hidden ? [] : all
    const harnesses = new Map<string, number>()
    const hosts = new Map<string, Set<string>>()
    const repos = new Map<string, number>()
    for (const row of folders) {
      harnesses.set(row.harness, (harnesses.get(row.harness) ?? 0) + row.files)
      hosts.set(row.host, (hosts.get(row.host) ?? new Set()).add(row.cwd))
      if (row.repo) repos.set(row.repo, (repos.get(row.repo) ?? 0) + row.files + (row.repo.includes('/') ? 1e9 : 0))
    }
    return {
      project,
      alias: setting?.alias ?? '',
      hidden,
      ingest: setting?.ingest ?? IngestMode.Inherit,
      harnesses: ranked(harnesses).map(([harness, files]) => ({ harness, files })),
      hosts: [...hosts]
        .map(([host, set]) => ({ host, folders: set.size }))
        .sort((a, b) => b.folders - a.folders || a.host.localeCompare(b.host)),
      repo: ranked(repos)[0]?.[0] ?? '',
      last_ts: folders.reduce((time, row) => (row.last_ts > time ? row.last_ts : time), ''),
      bytes: folders.reduce((sum, row) => sum + row.bytes, 0),
      files: folders.reduce((sum, row) => sum + row.files, 0),
    }
  })
  return {
    ingestAll: own.get(ProjectKey.Defaults)?.ingest === IngestMode.On,
    projects: items
      .filter((item) => item.project !== ProjectKey.Defaults)
      .sort((a, b) => b.last_ts.localeCompare(a.last_ts) || a.project.localeCompare(b.project)),
  }
}

/**
 * `GET /api/ai/discovery`. Any signed-in account reads it. `canChange` says whether the account may change a choice.
 * @param settingsReader Reads `ai.projects` (the Ask state database).
 * @param telemetry Reads `idb.discovered` and `idb.discovery_scans` with the row filters of the reader user.
 */
export async function listDiscovery(
  settingsReader: ClickHouseClient,
  telemetry: ClickHouseClient,
  canChange: boolean,
): Promise<DiscoveryAnswer> {
  const [folders, settings, scans] = await Promise.all([
    telemetry.query(DISCOVERED_SQL),
    settingsReader.query(SETTINGS_SQL),
    telemetry.query(SCANS_SQL),
  ])
  const folded = foldDiscovery(
    folders.rows.map((row) => folderRowSchema.parse(row)),
    settings.rows.map((row) => settingRowSchema.parse(row)),
  )
  return {
    canChange,
    ...folded,
    scans: scans.rows.map((row): DiscoveryScan => {
      const scan = scanRowSchema.parse(row)
      const done = scan.done_ms > 0 ? new Date(scan.done_ms).toISOString() : ''
      return { host: scan.host, files_total: scan.files_total, files_seen: scan.files_seen, done_at: done }
    }),
  }
}

/** `setup_done_at` and later install settings, in `install.sqlite` of the app-state folder (the folder of `grants.sqlite`). */
export class SetupStore {
  readonly db: DatabaseSync
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'install.sqlite')
    this.db = new DatabaseSync(path)
    chmodSync(path, 0o600)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS install_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
    )
  }
  /** The ISO time when an owner finished or skipped the setup dialog, or `undefined`. */
  doneAt(): string | undefined {
    const row = this.db.prepare("SELECT value FROM install_settings WHERE name = 'setup_done_at'").get()
    return typeof row?.value === 'string' ? row.value : undefined
  }
  markDone(now = new Date()): void {
    this.db
      .prepare("INSERT OR REPLACE INTO install_settings VALUES ('setup_done_at', ?, ?)")
      .run(now.toISOString(), now.getTime())
  }
}

let store: SetupStore | undefined
export function setupStore(): SetupStore {
  return (store ??= new SetupStore(process.env.ASK_CONNECTOR_DIR ?? join(homedir(), '.local/state/ask-connectors')))
}

/**
 * True when the setup dialog opens: an owner, a new install, "Ingest all" off, and no finished or skipped setup.
 * - "Ingest all" is on for the demo (`./intellagents demo` writes its `*` row): its owner has nothing to choose.
 */
export const needsSetup = (state: {
  owner: boolean
  newInstall: boolean
  ingestAll: boolean
  doneAt: string | undefined
}): boolean => state.owner && state.newInstall && !state.ingestAll && state.doneAt === undefined

/**
 * `GET /api/setup` answers {@link SetupAnswer}. `PUT /api/setup` with `{ "done": true }` stores `setup_done_at` (owner only).
 * - The reads run only for an owner with no `setup_done_at`. An existing install never stores `setup_done_at`, so its owner gets
 *   one marker count at each page load. The `*` row read runs only for a new install.
 * @param clients `telemetry` reads `idb.backfills`. `settings` reads `ai.projects` (the Ask state database).
 */
export async function handleSetup(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  body: unknown,
  clients: { telemetry: ClickHouseClient; settings: ClickHouseClient },
): Promise<void> {
  accountId(req)
  const owner = isInstallOwner(req)
  if (method === HttpMethod.Put) {
    if (!owner) throw new RequestError('Only an owner account can finish the setup.', HttpStatus.Forbidden)
    setupDoneSchema.parse(body)
    setupStore().markDone()
    return jsonResponse(res, { needsSetup: false } satisfies SetupAnswer)
  }
  if (method !== HttpMethod.Get) throw new RequestError('Use GET or PUT for the setup.', HttpStatus.MethodNotAllowed)
  const doneAt = owner ? setupStore().doneAt() : undefined
  let newInstall = false
  let ingestAll = false
  if (owner && doneAt === undefined) {
    const result = await clients.telemetry.query('SELECT count() AS n FROM idb.backfills WHERE name = {name:String}', {
      params: { name: NEW_INSTALL_MARKER },
    })
    newInstall = Number(result.rows[0]?.n ?? 0) > 0
  }
  if (newInstall) {
    const star = await clients.settings.query(
      `SELECT toString(ingest) AS ingest FROM ${AiTable.Projects} FINAL WHERE project = {project:String} AND deleted = 0`,
      { params: { project: ProjectKey.Defaults } },
    )
    ingestAll = star.rows[0]?.ingest === IngestMode.On
  }
  return jsonResponse(res, { needsSetup: needsSetup({ owner, newInstall, ingestAll, doneAt }) } satisfies SetupAnswer)
}
