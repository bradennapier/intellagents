/** The setup state (`needsSetup`) and the fold of the discovery list (spec settings-onboarding M4). @packageDocumentation */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { IngestMode, ProjectKey, settingsInputSchemaFor } from '../shared/contract'
import { DiscoveryPath, discoveryAnswerSchema, setupAnswerSchema } from '../shared/discovery'
import * as clickhouse from './clickhouse'
import { AiTable, HttpMethod } from './constants'
import { foldDiscovery, NEW_INSTALL_MARKER, setupStore } from './discovery'
import { handleAi } from './entry'
import { FakeDatabase, invokeHandler, result } from './test-support'

const directory = mkdtempSync(join(tmpdir(), 'ask-setup-'))
const db = new FakeDatabase()
const config = { clickhouseUrl: '', readerPassword: '', agentPassword: '', proxyBaseUrl: '', proxyKeyFile: '' }

beforeAll(() => {
  vi.stubEnv('ASK_CONNECTOR_DIR', directory)
  vi.spyOn(clickhouse, 'createClients').mockReturnValue(db.clients)
})
afterAll(() => {
  setupStore().db.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

function call(path: string, method: string, owner: boolean, body?: unknown) {
  return invokeHandler((req, res) => {
    req.method = method
    Object.assign(req, { explorerAccountId: owner ? 'owner' : 'member', explorerInstallOwner: owner })
    return handleAi(req, res, { pathname: path, method, body, config, log: console })
  }, path)
}
const setup = async (owner: boolean) =>
  setupAnswerSchema.parse(JSON.parse((await call(DiscoveryPath.Setup, HttpMethod.Get, owner)).text)).needsSetup
const marker = (count: number) => db.results.set('idb.backfills', result([{ n: count }]))

describe('needsSetup', () => {
  it('is true only for an owner of a new install with "Ingest all" off, until the owner finishes or skips the setup', async () => {
    marker(0)
    expect(await setup(true)).toBe(false)
    marker(1)
    expect(await setup(false)).toBe(false)
    expect(await setup(true)).toBe(true)
    expect(db.query.mock.calls.some(([, options]) => options?.params?.name === NEW_INSTALL_MARKER)).toBe(true)
    expect((await call(DiscoveryPath.Setup, HttpMethod.Put, false, { done: true })).status).toBe(403)
    expect(await setup(true)).toBe(true)
    expect((await call(DiscoveryPath.Setup, HttpMethod.Put, true, { done: false })).status).toBe(400)
    db.tables.set(AiTable.Projects, [{ project: '*', ingest: IngestMode.On, deleted: 0 }])
    expect(await setup(true)).toBe(false)
    db.tables.set(AiTable.Projects, [{ project: '*', ingest: IngestMode.Off, deleted: 0 }])
    expect(await setup(true)).toBe(true)
    expect((await call(DiscoveryPath.Setup, HttpMethod.Put, true, { done: true })).status).toBe(200)
    expect(await setup(true)).toBe(false)
  })
})

describe('the ingest choice', () => {
  it('is on or off for the defaults row, never inherit', () => {
    const defaults = settingsInputSchemaFor(ProjectKey.Defaults)
    expect(defaults.safeParse({ ingest: IngestMode.Inherit }).success).toBe(false)
    expect(defaults.safeParse({ ingest: IngestMode.Off }).success).toBe(true)
    expect(settingsInputSchemaFor('storefront').safeParse({ ingest: IngestMode.Inherit }).success).toBe(true)
  })
})

describe('the discovery list', () => {
  const folder = (project: string, host: string, harness: string, cwd: string, files: number, repo = '') => ({
    project,
    host,
    harness,
    cwd,
    repo,
    files,
    bytes: files * 100,
    last_ts: `2026-0${files}-01T00:00:00.000Z`,
  })
  const rows = [
    folder('storefront', 'laptop', 'claude-code', '/w/storefront', 3, 'storefront'),
    folder('storefront', 'laptop', 'codex', '/w/storefront', 1, 'acme/storefront'),
    folder('storefront', 'desk', 'claude-code', '/w/storefront/api', 2, 'acme/storefront'),
    folder('lab', 'laptop', 'pi', '/w/lab', 1),
  ]

  it('folds the folders of each project, and shows a hidden project by its name only', () => {
    const settings = [
      { project: '*', alias: '', hidden: 0, ingest: IngestMode.On },
      { project: 'lab', alias: 'Lab', hidden: 1, ingest: IngestMode.Off },
    ]
    expect(foldDiscovery(rows, settings)).toEqual({
      ingestAll: true,
      projects: [
        {
          project: 'storefront',
          alias: '',
          hidden: false,
          ingest: IngestMode.Inherit,
          harnesses: [
            { harness: 'claude-code', files: 5 },
            { harness: 'codex', files: 1 },
          ],
          hosts: [
            { host: 'desk', folders: 1 },
            { host: 'laptop', folders: 1 },
          ],
          repo: 'acme/storefront',
          last_ts: '2026-03-01T00:00:00.000Z',
          bytes: 600,
          files: 6,
        },
        {
          project: 'lab',
          alias: 'Lab',
          hidden: true,
          ingest: IngestMode.Off,
          harnesses: [],
          hosts: [],
          repo: '',
          last_ts: '',
          bytes: 0,
          files: 0,
        },
      ],
    })
  })

  it('answers the list with the scan of each computer', async () => {
    db.results.set('FROM idb.discovered', result(rows))
    db.results.set('FROM idb.discovery_scans', result([{ host: 'laptop', files_total: 9, files_seen: 4, done_ms: 0 }]))
    const answer = discoveryAnswerSchema.parse(JSON.parse((await call(DiscoveryPath.List, HttpMethod.Get, false)).text))
    expect(answer.canChange).toBe(false)
    expect(answer.scans).toEqual([{ host: 'laptop', files_total: 9, files_seen: 4, done_at: '' }])
    expect(answer.projects.map((item) => item.project)).toEqual(['storefront', 'lab'])
  })
})
