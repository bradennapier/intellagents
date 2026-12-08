import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  type ProjectItem,
  DEFAULTS_NEED_PREFIX,
  defaultsSettingsInputSchema,
  PROJECT_NAME_MAX,
  ProjectKey,
  projectSettingsInputSchema,
  TICKET_PREFIX_EXCLUDED,
  TICKET_PREFIXES_MAX,
} from '../shared/contract'
import { AiTable, ApiPath, HttpMethod, HttpStatus } from './constants'
import { githubUrl, projectFolder, projectFromPath } from './projects'
import { handleRest } from './rest'
import { FakeDatabase, Models, invokeHandler, result, TestTime } from './test-support'
import { AiStore } from './store'

const DEFAULTS_ROW = {
  project: ProjectKey.Defaults,
  repo_url: '',
  ticket_prefixes: ['SHOP', 'WX'],
  ticket_url: 'https://linear.app/acme/issue/{id}',
  deleted: 0,
  created_at: TestTime,
  updated_at: TestTime,
}
/** Rows of the activity query (`idb.parts`): one per project, host, agent program, repository and model. */
const ACTIVITY = [
  {
    project: 'storefront',
    host: 'laptop',
    harness: 'claude-code',
    repo: 'acme/storefront',
    model: 'claude-opus-5-5',
    sessions: 652,
    first_ts: '2026-09-01T00:00:00.000Z',
    last_ts: '2026-11-17T19:25:11.066Z',
  },
  {
    project: 'storefront',
    host: 'laptop',
    harness: 'claude-code',
    repo: 'acme/storefront',
    model: 'x-ai/grok-4',
    sessions: 648,
    first_ts: '2026-09-01T00:00:00.000Z',
    last_ts: '2026-11-17T19:25:11.066Z',
  },
  {
    project: 'storefront',
    host: 'laptop',
    harness: 'codex',
    repo: 'acme/storefront',
    model: '',
    sessions: 85,
    first_ts: '2026-10-01T00:00:00.000Z',
    last_ts: '2026-11-17T10:00:00.000Z',
  },
  {
    project: 'storefront',
    host: 'workstation',
    harness: 'claude-code',
    repo: 'storefront',
    model: 'x-ai/grok-4',
    sessions: 8,
    first_ts: '2026-11-15T00:00:00.000Z',
    last_ts: '2026-11-16T00:00:00.000Z',
  },
  {
    project: '',
    host: 'workstation',
    harness: 'claude-code',
    repo: '',
    model: 'claude-sonnet-5-5',
    sessions: 419,
    first_ts: '2026-08-01T00:00:00.000Z',
    last_ts: '2026-11-17T19:26:06.312Z',
  },
  {
    project: 'e2e-repo',
    host: 'ci',
    harness: 'claude-code',
    repo: '',
    model: '',
    sessions: 6,
    first_ts: '2026-11-16T11:00:00.000Z',
    last_ts: '2026-11-16T11:14:13.441Z',
  },
]
/** Rows of the folders query (`idb.agents`), in the forms of the live data on 2026-11-17. */
const FOLDERS = [
  {
    project: 'storefront',
    host: 'laptop',
    cwd: '/Users/alex/projects/storefront',
    in_worktree: 0,
    sessions: 631,
    worktrees: [],
    branches: ['main', 'feat/x'],
  },
  {
    project: 'storefront',
    host: 'laptop',
    cwd: '/Users/alex/projects/storefront/.claude/worktrees/guard',
    in_worktree: 0,
    sessions: 900,
    worktrees: [],
    branches: ['feat/guard'],
  },
  {
    project: 'storefront',
    host: 'laptop',
    cwd: '/Users/alex/projects/storefront.feat-storefront',
    in_worktree: 0,
    sessions: 7,
    worktrees: [],
    branches: [],
  },
  {
    project: 'storefront',
    host: 'laptop',
    cwd: '/Users/alex',
    in_worktree: 0,
    sessions: 6,
    worktrees: [],
    branches: [],
  },
  {
    project: 'storefront',
    host: 'laptop',
    cwd: '/Users/alex/projects/storefront',
    in_worktree: 1,
    sessions: 179,
    worktrees: ['checkout-guard', 'feat-x'],
    branches: ['feat/x'],
  },
  {
    project: 'storefront',
    host: 'workstation',
    cwd: '/home/alex/.t3/worktrees/storefront/t3-1',
    in_worktree: 1,
    sessions: 8,
    worktrees: ['t3-1'],
    branches: ['t3/1'],
  },
  {
    project: '',
    host: 'workstation',
    cwd: '/home/alex/projects/notes',
    in_worktree: 0,
    sessions: 300,
    worktrees: [],
    branches: [],
  },
  { project: '', host: 'workstation', cwd: '/home/alex', in_worktree: 0, sessions: 119, worktrees: [], branches: [] },
]
const VALID = { repo_url: '', ticket_prefixes: [], ticket_url: '' }

function database(): FakeDatabase {
  const db = new FakeDatabase()
  db.tables.set(AiTable.Projects, [{ ...DEFAULTS_ROW }])
  db.results.set('FROM idb.parts', result(ACTIVITY))
  db.results.set('FROM idb.agents', result(FOLDERS))
  return db
}

/** The signed-in account of a test request. The explorer sets `explorerInstallOwner` for the owner (`app/server/account.ts`). */
const Viewer = {
  Owner: 'owner-account',
  Member: 'member-account',
  /** A machine request (Basic auth): no account. */
  Machine: '',
} as const
type Viewer = (typeof Viewer)[keyof typeof Viewer]

async function request(
  db: FakeDatabase,
  pathname: string,
  method: string = HttpMethod.Get,
  body: unknown = {},
  viewer: Viewer = Viewer.Owner,
) {
  const response = await invokeHandler((req, res) => {
    if (viewer !== Viewer.Machine)
      Object.assign(req, { explorerAccountId: viewer, explorerInstallOwner: viewer === Viewer.Owner })
    return handleRest(req, res, { pathname, method, body }, db.store, async () => [...Models])
  }, pathname)
  return { status: response.status, data: JSON.parse(response.text) as Record<string, unknown> }
}

describe('Projects API', () => {
  it('lists projects newest first with the defaults and the effective values', async () => {
    const { status, data } = await request(database(), ApiPath.Projects)
    expect(status).toBe(HttpStatus.Ok)
    expect(data.defaults).toEqual({ ticket_prefixes: ['SHOP', 'WX'], ticket_url: DEFAULTS_ROW.ticket_url })
    expect(data.projects).toMatchObject([
      {
        project: '',
        configured: false,
        detected_repo_url: '',
        effective: { repo_url: '', ticket_prefixes: ['SHOP', 'WX'] },
      },
      {
        project: 'storefront',
        sessions: 1393,
        detected_repo_url: 'https://github.com/acme/storefront',
        effective: { repo_url: 'https://github.com/acme/storefront' },
      },
      { project: 'e2e-repo' },
    ])
  })

  it('reads activity and folders from the telemetry database when Ask state has its own database', async () => {
    const state = new FakeDatabase()
    state.tables.set(AiTable.Projects, [{ ...DEFAULTS_ROW }])
    const telemetry = database()
    const store = new AiStore(state.clients, telemetry.reader)
    const response = await invokeHandler(
      (req, res) =>
        handleRest(req, res, { pathname: ApiPath.Projects, method: HttpMethod.Get, body: {} }, store, async () => [
          ...Models,
        ]),
      ApiPath.Projects,
    )
    expect(response.status).toBe(HttpStatus.Ok)
    expect(state.query.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes('FROM idb.'))).toEqual([])
    expect(telemetry.query.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes('FROM idb.'))).toHaveLength(2)
    expect((JSON.parse(response.text) as { projects: unknown[] }).projects).toHaveLength(3)
  })

  it('gives each project its machines, folders, agent programs with their top model, worktrees, branches and first activity', async () => {
    const projects = (await request(database(), ApiPath.Projects)).data.projects as ProjectItem[]
    const monorepo = projects.find((item) => item.project === 'storefront')
    expect(monorepo).toMatchObject({
      sessions: 1393,
      first_ts: '2026-09-01T00:00:00.000Z',
      last_ts: '2026-11-17T19:25:11.066Z',
      worktrees: 3,
      branches: 4,
      agents: [
        { harness: 'claude-code', sessions: 1308, model: 'x-ai/grok-4' },
        { harness: 'codex', sessions: 85, model: '' },
      ],
    })
    expect(monorepo?.hosts).toEqual([
      {
        host: 'laptop',
        sessions: 1385,
        first_ts: '2026-09-01T00:00:00.000Z',
        last_ts: '2026-11-17T19:25:11.066Z',
        folder: '/Users/alex/projects/storefront',
        folder_sessions: 631,
        folders: 4,
        worktree_sessions: 179,
      },
      {
        host: 'workstation',
        sessions: 8,
        first_ts: '2026-11-15T00:00:00.000Z',
        last_ts: '2026-11-16T00:00:00.000Z',
        folder: '',
        folder_sessions: 0,
        folders: 1,
        worktree_sessions: 8,
      },
    ])
    const none = projects.find((item) => item.project === '')
    expect(none?.hosts).toEqual([
      {
        host: 'workstation',
        sessions: 419,
        first_ts: '2026-08-01T00:00:00.000Z',
        last_ts: '2026-11-17T19:26:06.312Z',
        folder: '',
        folder_sessions: 0,
        folders: 2,
        worktree_sessions: 0,
      },
    ])
    expect(projects.find((item) => item.project === 'e2e-repo')?.hosts).toMatchObject([
      { host: 'ci', folder: '', folders: 0 },
    ])
  })

  it('answers a PUT with the item in the shape of the list', async () => {
    const db = database()
    const listed = ((await request(db, ApiPath.Projects)).data.projects as ProjectItem[]).find(
      (item) => item.project === 'storefront',
    )
    const put = (
      await request(db, `${ApiPath.Projects}/storefront`, HttpMethod.Put, { ...VALID, ticket_prefixes: ['OPS'] })
    ).data
    expect(Object.keys(put).sort()).toEqual(Object.keys(listed ?? {}).sort())
    expect(put).toMatchObject({ hosts: listed?.hosts, agents: listed?.agents, configured: true })
  })

  it('stores, overrides and deletes the settings of one project', async () => {
    const db = database()
    const path = `${ApiPath.Projects}/${encodeURIComponent('e2e-repo')}`
    const put = await request(db, path, HttpMethod.Put, {
      repo_url: 'https://example.com/r',
      ticket_prefixes: ['ops', 'OPS', 'abc'],
      ticket_url: '',
    })
    expect(put.data).toMatchObject({
      project: 'e2e-repo',
      configured: true,
      repo_url: 'https://example.com/r',
      ticket_prefixes: ['OPS', 'ABC'],
      ticket_url: '',
      effective: {
        repo_url: 'https://example.com/r',
        ticket_prefixes: ['OPS', 'ABC'],
        ticket_url: DEFAULTS_ROW.ticket_url,
      },
    })
    expect((await request(db, path, HttpMethod.Delete)).data).toEqual({ ok: true })
    expect(db.tables.get(AiTable.Projects)?.find((row) => row.project === 'e2e-repo')?.deleted).toBe(1)
    const after = (await request(db, ApiPath.Projects)).data.projects as Array<{ project: string; configured: boolean }>
    expect(after.find((item) => item.project === 'e2e-repo')?.configured).toBe(false)
    /** `ai.project_summaries` is a plain MergeTree: one row for each summary, with no version and no `deleted` column. */
    for (const [sql] of db.query.mock.calls) {
      if (!sql.includes('FROM ai.') || sql.includes(AiTable.ProjectSummaries)) continue
      expect(sql).toContain(' FINAL ')
      if (!sql.includes('project = {project:String}')) expect(sql).toContain('deleted = 0')
    }
  })

  it('gives a save after "Use the defaults" a newer version than the delete (F6)', async () => {
    const db = database()
    const future = '2099-01-01T00:00:00.000Z'
    db.tables.set(AiTable.Projects, [
      { ...DEFAULTS_ROW },
      {
        project: 'e2e-repo',
        repo_url: '',
        ticket_prefixes: ['OPS'],
        ticket_url: '',
        deleted: 1,
        created_at: TestTime,
        updated_at: future,
      },
    ])
    await request(db, `${ApiPath.Projects}/e2e-repo`, HttpMethod.Put, { ...VALID, ticket_prefixes: ['ABC'] })
    const row = db.tables.get(AiTable.Projects)?.find((item) => item.project === 'e2e-repo')
    expect(row).toMatchObject({ deleted: 0, ticket_prefixes: ['ABC'], updated_at: '2099-01-01T00:00:00.001Z' })
    expect(row?.created_at).not.toBe(TestTime)
  })

  it('refuses 0 prefixes for the defaults and accepts them for a project (F1)', async () => {
    const db = database()
    const defaults = `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.Defaults)}`
    const refused = request(db, defaults, HttpMethod.Put, { ...VALID, ticket_url: DEFAULTS_ROW.ticket_url })
    await expect(refused).rejects.toMatchObject({
      issues: [{ path: ['ticket_prefixes'], message: DEFAULTS_NEED_PREFIX }],
    })
    expect(db.insert).not.toHaveBeenCalled()
    expect((await request(db, `${ApiPath.Projects}/e2e-repo`, HttpMethod.Put, VALID)).data).toMatchObject({
      configured: true,
      effective: { ticket_prefixes: ['SHOP', 'WX'] },
    })
  })

  it('refuses a project name longer than 200 characters (F5)', async () => {
    const db = database()
    const long = 'a'.repeat(PROJECT_NAME_MAX + 1)
    await expect(request(db, `${ApiPath.Projects}/${long}`, HttpMethod.Put, VALID)).rejects.toThrow(
      '200 characters or fewer',
    )
    expect(projectFromPath('a'.repeat(PROJECT_NAME_MAX))).toHaveLength(PROJECT_NAME_MAX)
    expect(db.insert).not.toHaveBeenCalled()
  })

  it('writes the "no project" row through (none) and the defaults through *', async () => {
    const db = database()
    await request(db, `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.NonePath)}`, HttpMethod.Put, {
      ...VALID,
      ticket_prefixes: ['DOC'],
    })
    expect(db.tables.get(AiTable.Projects)?.find((row) => row.project === ProjectKey.None)?.ticket_prefixes).toEqual([
      'DOC',
    ])
    const defaults = await request(
      db,
      `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.Defaults)}`,
      HttpMethod.Put,
      { ...VALID, ticket_prefixes: ['SHOP'], ticket_url: 'https://t.example/{id}' },
    )
    expect(defaults.data).toMatchObject({
      project: ProjectKey.Defaults,
      effective: { ticket_prefixes: ['SHOP'], ticket_url: 'https://t.example/{id}' },
    })
  })

  it('lets only the owner change a project (spec settings-onboarding M3)', async () => {
    const db = database()
    const path = `${ApiPath.Projects}/storefront`
    for (const method of [HttpMethod.Put, HttpMethod.Delete]) {
      await expect(request(db, path, method, { hidden: true }, Viewer.Member)).rejects.toMatchObject({
        status: HttpStatus.Forbidden,
      })
      await expect(request(db, path, method, { hidden: true }, Viewer.Machine)).rejects.toMatchObject({ status: 401 })
    }
    expect(db.insert).not.toHaveBeenCalled()
    expect((await request(db, ApiPath.Projects, HttpMethod.Get, {}, Viewer.Member)).data.canChange).toBe(false)
    expect((await request(db, ApiPath.Projects)).data.canChange).toBe(true)
  })

  it('keeps the other columns when a save changes one field, and keeps the alias on "Use the defaults"', async () => {
    const db = database()
    const path = `${ApiPath.Projects}/storefront`
    const stored = () => db.tables.get(AiTable.Projects)?.find((row) => row.project === 'storefront')
    await request(db, path, HttpMethod.Put, { ticket_prefixes: ['OPS'] })
    await request(db, path, HttpMethod.Put, { alias: ' Shop ' })
    const hidden = await request(db, path, HttpMethod.Put, { hidden: true })
    expect(stored()).toMatchObject({ ticket_prefixes: ['OPS'], alias: 'Shop', hidden: 1, deleted: 0 })
    expect(hidden.data).toMatchObject({
      alias: 'Shop',
      hidden: true,
      sessions: 0,
      hosts: [],
      agents: [],
      configured: true,
    })
    await request(db, path, HttpMethod.Delete)
    expect(stored()).toMatchObject({ ticket_prefixes: [], alias: 'Shop', hidden: 1, deleted: 0 })
    const listed = (await request(db, ApiPath.Projects)).data.projects as ProjectItem[]
    expect(listed.find((item) => item.project === 'storefront')).toMatchObject({ configured: false, hidden: true })
    await expect(request(db, path, HttpMethod.Delete)).rejects.toThrow('no own settings')
    await expect(
      request(db, `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.Defaults)}`, HttpMethod.Put, { hidden: true }),
    ).rejects.toThrow('cannot be hidden')
    await expect(
      request(db, `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.NonePath)}`, HttpMethod.Put, { hidden: true }),
    ).rejects.toThrow('cannot be hidden')
  })

  it('refuses a delete of the defaults, a delete with no own row, an empty name and other methods', async () => {
    const db = database()
    await expect(
      request(db, `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.Defaults)}`, HttpMethod.Delete),
    ).rejects.toThrow('cannot be deleted')
    await expect(request(db, `${ApiPath.Projects}/e2e-repo`, HttpMethod.Delete)).rejects.toThrow('no own settings')
    await expect(request(db, `${ApiPath.Projects}/e2e-repo`, HttpMethod.Patch, VALID)).rejects.toThrow('PUT or DELETE')
    await expect(request(db, ApiPath.Projects, HttpMethod.Post, VALID)).rejects.toThrow('GET')
    await expect(
      request(db, `${ApiPath.Projects}/${encodeURIComponent(ProjectKey.Defaults)}`, HttpMethod.Put, {
        ...VALID,
        ticket_prefixes: ['SHOP'],
        repo_url: 'https://x.example',
      }),
    ).rejects.toThrow('repository URL')
    expect(() => projectFromPath('%20')).toThrow('(none)')
    expect(() => projectFromPath('%E0%A4%A')).toThrow('valid URL value')
    expect(db.insert).not.toHaveBeenCalled()
  })
})

describe('projectSettingsInputSchema', () => {
  const error = (input: object) =>
    projectSettingsInputSchema.safeParse({ ...VALID, ...input }).error?.issues[0]?.message
  it('accepts empty values and http or https URLs', () => {
    expect(projectSettingsInputSchema.parse(VALID)).toEqual(VALID)
    expect(error({ repo_url: 'http://git.example/a', ticket_url: 'https://t.example/browse/{id}' })).toBeUndefined()
  })
  it('refuses another protocol and a URL longer than 300 characters', () => {
    expect(error({ repo_url: 'javascript:alert(1)' })).toContain('http: or https:')
    expect(error({ repo_url: 'notaurl' })).toContain('http: or https:')
    expect(error({ repo_url: `https://x.example/${'a'.repeat(300)}` })).toContain('300 characters')
    expect(error({ ticket_url: 'ftp://t.example/{id}' })).toContain('http: or https:')
  })
  it('refuses white space and control characters in a URL and keeps {id} as typed (F4)', () => {
    for (const bad of [
      '\u0001https://example.com/',
      'https://example.com/a\tb',
      'https://example.com/a b',
      'https://example.com/a\nb',
      'https://example.com/\u007F',
    ])
      expect(error({ repo_url: bad })).toContain('spaces, tabs or control characters')
    expect(error({ ticket_url: 'https://t.example/{id} x' })).toContain('spaces, tabs or control characters')
    expect(
      projectSettingsInputSchema.parse({
        ...VALID,
        repo_url: '  https://example.com/r  ',
        ticket_url: 'https://t.example/{id}',
      }),
    ).toMatchObject({ repo_url: 'https://example.com/r', ticket_url: 'https://t.example/{id}' })
  })
  it('needs {id} exactly one time in the ticket link', () => {
    expect(error({ ticket_url: 'https://t.example/' })).toContain('exactly one time')
    expect(error({ ticket_url: 'https://t.example/{id}/{id}' })).toContain('exactly one time')
  })
  it('changes prefixes to upper case, removes duplicates and checks the count', () => {
    expect(
      projectSettingsInputSchema.parse({ ...VALID, ticket_prefixes: ['shop', ' SHOP', 'ops'] }).ticket_prefixes,
    ).toEqual(['SHOP', 'OPS'])
    expect(
      error({
        ticket_prefixes: Array.from({ length: TICKET_PREFIXES_MAX + 1 }, (_, i) => `P${String.fromCharCode(65 + i)}`),
      }),
    ).toContain('10 ticket prefixes')
  })
  it('accepts only 2 to 10 letters and refuses a prefix that the ticket finder skips (F3)', () => {
    for (const bad of ['S', 'SHOP2', 'E2E', '1SHOP', 'SHOP-1', 'ABCDEFGHIJK'])
      expect(error({ ticket_prefixes: [bad] })).toBe('Each ticket prefix must be 2 to 10 letters, for example ENG.')
    for (const skipped of ['md', 'TOP', 'NO', 'UTF'])
      expect(error({ ticket_prefixes: [skipped] })).toContain('The ticket finder skips this prefix')
    expect(error({ ticket_prefixes: ['AB', 'ABCDEFGHIJ'] })).toBeUndefined()
  })
  it('keeps the exclusion list equal to the one of idb_tickets (F3)', () => {
    const schema = readFileSync(new URL('../../stack/sql/001-schema.sql', import.meta.url), 'utf8')
    const block = /CREATE OR REPLACE FUNCTION idb_tickets AS[\s\S]*?NOT has\(\[([^\]]*)\]/.exec(schema)?.[1] ?? ''
    expect([...block.matchAll(/'([^']*)'/g)].map((match) => match[1])).toEqual([...TICKET_PREFIX_EXCLUDED])
  })
  it('needs 1 or more prefixes in the defaults (F1)', () => {
    expect(defaultsSettingsInputSchema.safeParse(VALID).error?.issues[0]).toMatchObject({
      path: ['ticket_prefixes'],
      message: DEFAULTS_NEED_PREFIX,
    })
    expect(defaultsSettingsInputSchema.parse({ ...VALID, ticket_prefixes: ['shop'] }).ticket_prefixes).toEqual(['SHOP'])
  })
})

describe(projectFolder.name, () => {
  const row = (cwd: string, sessions: number, in_worktree = 0) => ({ cwd, sessions, in_worktree })
  it('prefers the folder named like the project over a more frequent one', () => {
    expect(projectFolder('storefront', [row('/Users/alex', 40), row('/Users/alex/projects/storefront', 3)])).toEqual({
      folder: '/Users/alex/projects/storefront',
      sessions: 3,
    })
  })
  it('takes the most frequent folder when no folder has the project name', () => {
    expect(projectFolder('docs-site', [row('/x/instances/default/_default', 38), row('/x', 2)])).toEqual({
      folder: '/x/instances/default/_default',
      sessions: 38,
    })
  })
  it('never takes a worktree session or a folder under a worktree folder', () => {
    expect(
      projectFolder('weather-cli', [
        row('/h/projects/weather-cli', 5, 1),
        row('/h/.t3/worktrees/weather-cli/t3-1', 9),
        row('/h/weather-cli/.claude/worktrees/weather-cli', 9),
        row('/h/.worktrees/weather-cli', 9),
      ]),
    ).toEqual({ folder: '', sessions: 0 })
  })
  it('gives no folder for the "no project" row', () => {
    expect(projectFolder(ProjectKey.None, [row('/home/alex/projects/notes', 300)])).toEqual({ folder: '', sessions: 0 })
  })
})

describe(githubUrl.name, () => {
  it('links only an owner/name value', () => {
    expect(githubUrl('acme/storefront')).toBe('https://github.com/acme/storefront')
    expect(githubUrl('weather-cli')).toBe('')
    expect(githubUrl('')).toBe('')
  })
})
