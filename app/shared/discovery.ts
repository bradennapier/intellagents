/**
 * The discovery list and the first sign-in setup (spec settings-onboarding M4).
 * - `GET /api/ai/discovery`: the projects that the collectors found, from `idb.discovered` (`stack/sql/100-discovery.sql`).
 * - `GET` and `PUT /api/setup`: whether the setup dialog opens for this account.
 * @packageDocumentation
 */
import { z } from 'zod'
import { IngestMode } from './contract'

export const DiscoveryPath = {
  /** The discovered projects, the ingest choices and the scan of each computer. */
  List: '/api/ai/discovery',
  /** The setup state. `explorer/lib/app.mjs` sends it to the Ask module with the `/api/ai/` routes. */
  Setup: '/api/setup',
} as const

/** The discovery scan of one computer: one row of `idb.discovery_scans`. */
export const discoveryScanSchema = z.object({
  host: z.string(),
  /** Transcript files on the computer, and the files whose first lines the collector read. */
  files_total: z.number().int().nonnegative(),
  files_seen: z.number().int().nonnegative(),
  /** ISO time. Empty while the scan runs. */
  done_at: z.string(),
})
export type DiscoveryScan = z.infer<typeof discoveryScanSchema>

/**
 * One project of the discovery list.
 * - A hidden project has its name, its alias and its choices only: the row filter of `idb.discovered` removes its folders.
 */
export const discoveredProjectSchema = z.object({
  /** The project name of `idb_project_of(repo, cwd)`. `''` is the "no project" row. */
  project: z.string(),
  alias: z.string(),
  hidden: z.boolean(),
  ingest: z.enum(IngestMode),
  /** Transcript files of each agent program, most files first. */
  harnesses: z.array(z.object({ harness: z.string(), files: z.number().int().nonnegative() })),
  /** Session folders on each computer, most folders first. */
  hosts: z.array(z.object({ host: z.string(), folders: z.number().int().nonnegative() })),
  /** The `owner/name` repository, else the repository folder name, else `''`. */
  repo: z.string(),
  /** ISO time of the newest transcript file, or `''`. */
  last_ts: z.string(),
  bytes: z.number().nonnegative(),
  files: z.number().int().nonnegative(),
})
export type DiscoveredProject = z.infer<typeof discoveredProjectSchema>

export const discoveryAnswerSchema = z.object({
  /** True for an owner account. Only an owner can change a choice (`PUT /api/ai/projects/<project>`). */
  canChange: z.boolean(),
  /** The `*` row: "Ingest all discovered projects and sessions". */
  ingestAll: z.boolean(),
  scans: z.array(discoveryScanSchema),
  /** Newest activity first. */
  projects: z.array(discoveredProjectSchema),
})
export type DiscoveryAnswer = z.infer<typeof discoveryAnswerSchema>

export const setupAnswerSchema = z.object({
  /** True only for an owner of a new install (the marker `ingest-default-new`) that did not finish or skip the setup dialog. */
  needsSetup: z.boolean(),
})
export type SetupAnswer = z.infer<typeof setupAnswerSchema>

/** `PUT /api/setup` body: the owner finished or skipped the setup dialog. */
export const setupDoneSchema = z.strictObject({ done: z.literal(true) })

/** True when the collector sends the sessions of the project: its own choice, else the `*` row. */
export const ingestOn = (ingest: IngestMode, ingestAll: boolean): boolean =>
  ingest === IngestMode.On || (ingest === IngestMode.Inherit && ingestAll)
