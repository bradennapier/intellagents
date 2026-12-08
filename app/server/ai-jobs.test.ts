import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  AI_JOB_DEFAULTS,
  defaultsAiInputSchema,
  JobSwitch,
  NO_SESSIONS_FOR_SUMMARY,
  type ProjectAi,
  projectAiInputSchema,
  TitleMode,
} from '../shared/ai-jobs'
import { ProjectKey } from '../shared/contract'
import { AiFeature, type FeatureModels, type ModelChoice, NO_FEATURE_MODELS, ProviderKind } from '../shared/providers'
import {
  attemptNoteId,
  cleanSummary,
  cleanTitle,
  handleProjectJobs,
  hookModes,
  type JobDeps,
  noteModes,
  runHookAnalysis,
  runSessionNotes,
  SESSIONS_PER_RUN,
  TITLE_MAX,
  writeProjectSummary,
} from './ai-jobs'
import { type ClickHouseClient, createClickHouseClient } from './clickhouse'
import { HttpMethod, HttpStatus } from './constants'
import { resolveModel } from './models'
import { ProjectStore } from './projects'
import { AiStore, nextTimestamp } from './store'
import { FakeDatabase } from './test-support'

const choice = (model: string): ModelChoice => ({ provider: 'fake', model })
const row = (ai: Partial<ProjectAi>): ProjectAi => ({
  ai_titles: TitleMode.Inherit,
  ai_summaries: JobSwitch.Inherit,
  ai_model: null,
  hook_analysis: JobSwitch.Inherit,
  ...ai,
})
const features =
  (models: Partial<FeatureModels>): (() => Promise<FeatureModels>) =>
  async () => ({
    ...NO_FEATURE_MODELS,
    ...models,
  })

describe('the text of a job answer', () => {
  it('keeps a title on one line, with no quotes, no period at the end and 80 characters or fewer', () => {
    expect(cleanTitle('  "Fix the\nlogin form."  ')).toBe('Fix the login form')
    const long = cleanTitle(`Move the ${'payment '.repeat(15)}code`)
    expect(long.length).toBeLessThanOrEqual(TITLE_MAX)
    expect(long.endsWith(' ')).toBe(false)
  })

  it('keeps 2 sentences of a session summary', () => {
    expect(cleanSummary('The agent fixed the form. The tests pass. It also ran lint.')).toBe(
      'The agent fixed the form. The tests pass.',
    )
  })
})

describe('the modes of each job', () => {
  it('turns titles and summaries off where no model applies, and gives a project its own model first', () => {
    const rows = new Map([
      [ProjectKey.Defaults, row({ ai_summaries: JobSwitch.On })],
      ['own-model', row({ ai_model: choice('fake-own') })],
      ['titles-off', row({ ai_titles: TitleMode.Off })],
    ])
    const none = noteModes(rows, null)
    expect(none.titles.fallback).toBe(TitleMode.Off)
    expect(none.titles.modes[none.titles.projects.indexOf('own-model')]).toBe(AI_JOB_DEFAULTS.ai_titles)
    expect(none.titles.modes[none.titles.projects.indexOf('titles-off')]).toBe(TitleMode.Off)
    expect(none.models.get('own-model')).toEqual(choice('fake-own'))
    const feature = noteModes(rows, choice('fake-notes'))
    expect([feature.titles.fallback, feature.summaries.fallback]).toEqual([TitleMode.Missing, JobSwitch.On])
    expect(feature.models.get('titles-off')).toEqual(choice('fake-notes'))
  })

  it('makes global hooks follow the * row', () => {
    const modes = hookModes(new Map([['shop', row({ hook_analysis: JobSwitch.On })]]))
    expect(modes.fallback).toBe(JobSwitch.Off)
    expect(modes.modes[modes.projects.indexOf('shop')]).toBe(JobSwitch.On)
    expect(hookModes(new Map([[ProjectKey.Defaults, row({ hook_analysis: JobSwitch.On })]])).fallback).toBe(
      JobSwitch.On,
    )
  })

  it('refuses inherit and a model in the defaults', () => {
    expect(defaultsAiInputSchema.safeParse({ ai_titles: TitleMode.Inherit }).success).toBe(false)
    expect(defaultsAiInputSchema.safeParse({ ai_model: choice('fake-own') }).success).toBe(false)
    expect(defaultsAiInputSchema.safeParse({ ai_titles: TitleMode.All, hook_analysis: JobSwitch.On }).success).toBe(
      true,
    )
    expect(projectAiInputSchema.safeParse({ ai_summaries: 'sometimes' }).success).toBe(false)
  })
})

describe('a job with no model', () => {
  it('does not read sessions or hooks', async () => {
    const db = new FakeDatabase()
    const deps: JobDeps = {
      reader: db.reader,
      telemetry: db.reader,
      agent: db.agent,
      features: features({}),
      model: vi.fn(),
      log: { warn: vi.fn() },
    }
    expect(await runSessionNotes(deps)).toBe(0)
    expect(await runHookAnalysis(deps)).toBe(0)
    expect(db.query.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes('idb.'))).toEqual([])
    expect(deps.model).not.toHaveBeenCalled()
  })
})

describe('the project job routes', () => {
  it('answer 403 to an account that is not an owner', async () => {
    const req = { headers: {}, explorerAccountId: 'member', explorerInstallOwner: false } as unknown as IncomingMessage
    const store = new FakeDatabase().store
    for (const [path, method] of [
      ['/api/ai/projects/shop/ai', HttpMethod.Put],
      ['/api/ai/projects/shop/summary', HttpMethod.Post],
    ] as const)
      await expect(
        handleProjectJobs(
          req,
          {} as ServerResponse,
          { pathname: path, method, body: {}, log: console },
          store,
          async () => null,
        ),
      ).rejects.toMatchObject({ status: HttpStatus.Forbidden })
  })
})

/**
 * A fake OpenAI-compatible model server. It answers each structured call by the properties of its JSON schema.
 * - A prompt with `FAIL-MODEL` gets 400. A prompt with `LONG-TITLE` gets a title of more than 80 characters.
 */
async function fakeModelServer() {
  const requests: { model: string; content: string; schema: string[] }[] = []
  const server: Server = createServer(async (req, res) => {
    const json = { 'Content-Type': 'application/json' }
    if (req.method === 'GET')
      return void res
        .writeHead(200, json)
        .end(JSON.stringify({ data: ['fake-notes', 'fake-own', 'fake-hooks', 'fake-summary'].map((id) => ({ id })) }))
    let raw = ''
    for await (const chunk of req) raw += String(chunk)
    const body = JSON.parse(raw) as {
      model: string
      messages: { role: string; content: string }[]
      response_format?: { json_schema?: { schema?: { properties?: Record<string, unknown> } } }
    }
    const schema = Object.keys(body.response_format?.json_schema?.schema?.properties ?? {})
    const content = body.messages
      .filter((message) => message.role === 'user')
      .map((message) => message.content)
      .join('\n')
    requests.push({ model: body.model, content, schema })
    if (schema.includes('title') && content.includes('FAIL-MODEL'))
      return void res.writeHead(400, json).end(JSON.stringify({ error: { message: 'fake failure' } }))
    const marker = /m5-[0-9a-f]{8}-[a-z0-9-]+/.exec(content)?.[0] ?? 'session'
    const output = schema.includes('executes')
      ? {
          executes: 'Runs a script.',
          effect: 'It prints text.',
          purpose: 'Show a note.',
          unexpected: false,
          unexpected_reason: '',
          unused: false,
          unused_reason: '',
        }
      : schema.includes('title')
        ? {
            title: content.includes('LONG-TITLE') ? `Title ${'very long words '.repeat(10)}` : `Title of ${marker}`,
            summary: 'The agent changed the code. The tests pass. This third sentence goes away.',
          }
        : { summary: `The project ${marker} has one session. The agent works on the code.` }
    /** A schema call with no tools streams one JSON text (`response_format: json_schema` and `stream: true`). */
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    const chunk = (choices: unknown[], extra = {}) =>
      `data: ${JSON.stringify({ id: 'fake-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices, ...extra })}\n\n`
    res
      .writeHead(200, { 'Content-Type': 'text/event-stream' })
      .end(
        chunk([{ index: 0, delta: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: null }]) +
          chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]) +
          chunk([], { usage }) +
          'data: [DONE]\n\n',
      )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const connection = {
    id: 'fake',
    name: 'Fake',
    kind: ProviderKind.OpenAiCompatible,
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiKey: '',
  }
  return {
    requests,
    model: async (model: ModelChoice) => {
      const { info, adapter } = await resolveModel(model, [connection])
      return { id: info.id, adapter }
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

/**
 * The jobs on a real ClickHouse (spec settings-onboarding M5, "Tests").
 * - Set IDB_TEST_CLICKHOUSE_URL to a throwaway server with the schema of `scripts/stack.py migrate`, for example
 *   `http://127.0.0.1:<port>/?user=<user>&password=<password>`. Never use an install.
 * - The test sets the `*` row to off, so sessions of other tests do not become candidates.
 */
const TEST_URL = process.env.IDB_TEST_CLICKHOUSE_URL
describe.skipIf(!TEST_URL)('AI jobs on ClickHouse', () => {
  const run = randomUUID().slice(0, 8)
  const name = (part: string) => `m5-${run}-${part}`
  const P = {
    missing: name('missing'),
    all: name('all'),
    off: name('off'),
    many: name('many'),
    empty: name('empty'),
    hooksOn: name('hooks-on'),
    hooksOff: name('hooks-off'),
  }
  const S = {
    untitled: name('untitled'),
    t3: name('t3'),
    ask: name('ask'),
    busy: name('busy'),
    old: name('old'),
    subagent: name('subagent'),
    allT3: name('all-t3'),
    off: name('off-session'),
    fail: name('fail'),
    long: name('long'),
  }
  const many = Array.from({ length: SESSIONS_PER_RUN + 2 }, (_, index) => name(`many-${index}`))
  let admin: ClickHouseClient
  let store: AiStore
  let projects: ProjectStore
  let model: Awaited<ReturnType<typeof fakeModelServer>>
  let deps: JobDeps
  const rows = async (sql: string, params: Record<string, string> = {}) => (await admin.query(sql, { params })).rows
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const insert = (table: string, values: Record<string, unknown>[]) =>
    admin.command(`INSERT INTO ${table} FORMAT JSONEachRow\n${values.map((value) => JSON.stringify(value)).join('\n')}`)
  let offset = 0
  const part = (session: string, project: string, minutes: number, role: string, text: string, root = session) => ({
    ts: minutesAgo(minutes),
    host: 'm5-laptop',
    harness: 'claude-code',
    session_id: session,
    root_session_id: root,
    project,
    cwd: `/home/test/projects/${project}`,
    file_key: `${session}.jsonl`,
    offset: offset++,
    role,
    part_type: 'text',
    text,
    part_uid: `${session}:${offset}`,
  })
  const session = (id: string, project: string, minutes: number, prompt = `Please update ${id}.`) => [
    part(id, project, minutes + 5, 'user', prompt),
    part(id, project, minutes, 'assistant', `I updated ${id}.`),
  ]
  const notes = async (ids: string[]) =>
    rows(
      `SELECT note_id, kind, session_id, title, body, model, deleted FROM ai.notes FINAL
       WHERE session_id IN {ids:Array(String)} AND startsWith(note_id, 'job-') ORDER BY note_id`,
      { ids: `[${ids.map((id) => `'${id}'`).join(',')}]` },
    )
  const setAi = (project: string, ai: Partial<ProjectAi>) => projects.put(project, {}, ai)

  beforeAll(async () => {
    const url = new URL(TEST_URL ?? '')
    admin = createClickHouseClient({
      url: `${url.protocol}//${url.host}/`,
      user: url.searchParams.get('user') || 'default',
      password: url.searchParams.get('password') ?? '',
    })
    store = new AiStore({ reader: admin, agent: admin })
    projects = new ProjectStore(store.clients)
    model = await fakeModelServer()
    deps = {
      reader: admin,
      telemetry: admin,
      agent: admin,
      features: features({
        [AiFeature.SessionNotes]: choice('fake-notes'),
        [AiFeature.HookAnalysis]: choice('fake-hooks'),
      }),
      model: model.model,
      log: { warn: vi.fn() },
    }
    await insert('idb.parts', [
      ...session(S.untitled, P.missing, 120),
      ...session(S.t3, P.missing, 120),
      ...session(S.ask, P.missing, 120),
      ...session(S.busy, P.missing, 10),
      ...session(S.old, P.missing, 8 * 24 * 60),
      ...session(S.subagent, P.missing, 120),
      part(name('subagent-child'), P.missing, 10, 'assistant', 'A subagent still works.', S.subagent),
      ...session(S.fail, P.missing, 120, 'FAIL-MODEL for this session.'),
      ...session(S.long, P.missing, 120, `LONG-TITLE for ${name('long')}.`),
      ...session(S.allT3, P.all, 120),
      ...session(S.off, P.off, 120),
      ...many.flatMap((id, index) => session(id, P.many, 100 + index)),
    ])
    await insert('idb.session_meta', [
      { session_id: S.t3, source: 't3-code', title: 'T3 title', updated_at: minutesAgo(60) },
      { session_id: S.allT3, source: 't3-code', title: 'T3 title of all', updated_at: minutesAgo(60) },
    ])
    await insert('ai.notes', [
      { note_id: randomUUID(), kind: 'title', session_id: S.ask, title: 'Ask title', body: 'Ask title', deleted: 0 },
    ])
    await setAi(ProjectKey.Defaults, {
      ai_titles: TitleMode.Off,
      ai_summaries: JobSwitch.Off,
      hook_analysis: JobSwitch.Off,
    })
    await setAi(P.missing, { ai_titles: TitleMode.Missing })
    await setAi(P.all, { ai_titles: TitleMode.All, ai_summaries: JobSwitch.On, ai_model: choice('fake-own') })
    await setAi(P.off, { ai_titles: TitleMode.Off })
  })

  afterAll(async () => {
    for (const project of Object.values(P))
      await setAi(project, { ai_titles: TitleMode.Off, ai_summaries: JobSwitch.Off, hook_analysis: JobSwitch.Off })
    await model?.close()
  })

  it('titles the quiet untitled sessions of the last 7 days, with the model of each project, one time only', async () => {
    await runSessionNotes(deps)
    const stored = await notes(Object.values(S))
    const byId = new Map(stored.map((note) => [String(note.note_id), note]))
    expect(byId.get(attemptNoteId('title', S.untitled))).toMatchObject({
      title: `Title of ${S.untitled}`,
      model: 'fake-notes',
      deleted: 0,
    })
    expect(byId.has(attemptNoteId('summary', S.untitled))).toBe(false)
    /** `missing` skips a T3 Code title and an Ask title. A busy, old or still running session is not a candidate. */
    for (const id of [S.t3, S.ask, S.busy, S.old, S.subagent, S.off])
      expect(stored.filter((note) => note.session_id === id)).toEqual([])
    /** `all` also titles a session with a T3 Code title, and the project's own model writes it. */
    expect(byId.get(attemptNoteId('title', S.allT3))).toMatchObject({ model: 'fake-own', deleted: 0 })
    expect(byId.get(attemptNoteId('summary', S.allT3))).toMatchObject({
      body: 'The agent changed the code. The tests pass.',
      deleted: 0,
    })
    expect(String(byId.get(attemptNoteId('title', S.long))?.title).length).toBeLessThanOrEqual(TITLE_MAX)
    /** A failed call leaves a deleted attempt row: no title shows, and the job does not try again. */
    expect(byId.get(attemptNoteId('title', S.fail))).toMatchObject({ title: '', deleted: 1 })
    const titles = await rows(
      `SELECT session_id, meta_title, meta_title_source FROM idb.session_meta_preferred
       WHERE session_id IN {ids:Array(String)} ORDER BY session_id`,
      { ids: `['${S.t3}','${S.allT3}','${S.fail}']` },
    )
    expect(titles).toEqual([
      { session_id: S.allT3, meta_title: `Title of ${S.allT3}`, meta_title_source: 'ai' },
      { session_id: S.t3, meta_title: 'T3 title', meta_title_source: 't3-code' },
    ])
    const calls = model.requests.length
    await runSessionNotes(deps)
    expect(model.requests.slice(calls).filter((request) => request.content.includes(run))).toEqual([])
  })

  it(`takes at most ${SESSIONS_PER_RUN} sessions in one run`, async () => {
    await setAi(P.many, { ai_titles: TitleMode.Missing })
    await runSessionNotes(deps)
    expect(await notes(many)).toHaveLength(SESSIONS_PER_RUN)
    await runSessionNotes(deps)
    expect(await notes(many)).toHaveLength(many.length)
  })

  it('analyzes the new hook versions of opted-in projects only, and global hooks by the * row', async () => {
    const version = (part: string) => name(`version-${part}`)
    const hook = (part: string, script: string) => ({
      version_id: version(part),
      hook_id: name(`hook-${part}`),
      agent: 'claude-code',
      event: 'PostToolUse',
      command: `$HOME/hooks/${part}.sh`,
      handler: '{}',
      script_status: 'stored',
      script_bytes: script.length,
      script_text: script,
    })
    const source = (part: string, folder: string) => ({
      host: 'm5-laptop',
      agent: 'claude-code',
      source_kind: folder ? 'project' : 'user',
      source_path: `${folder || '/home/test'}/.claude/settings.json`,
      folder,
      hook_id: name(`hook-${part}`),
      version_id: version(part),
      event: 'PostToolUse',
      command: `$HOME/hooks/${part}.sh`,
      active: 1,
    })
    await insert('idb.hooks', [
      hook('on', 'echo m5-on'),
      hook('off', 'echo m5-off'),
      hook('global', 'echo m5-global'),
      hook('script', 'echo m5-script-text'),
    ])
    await insert('idb.hook_sources', [
      source('on', `/home/test/projects/${P.hooksOn}`),
      source('off', `/home/test/projects/${P.hooksOff}`),
      source('global', ''),
    ])
    /** Each write gets a newer version than every stored row, also the rows of an earlier test run. */
    const sendScriptText = async (enabled: number) => {
      const [newest] = await rows(
        `SELECT toString(max(updated_at)) AS at FROM ai.hook_settings WHERE setting = 'send_script_text'`,
      )
      const at = String(newest?.at ?? '')
      const updated_at = nextTimestamp(at.startsWith('1970') || !at ? [] : [`${at.replace(' ', 'T')}Z`])
      await insert('ai.hook_settings', [{ setting: 'send_script_text', enabled, updated_at }])
    }
    await setAi(P.hooksOn, { hook_analysis: JobSwitch.On })
    await setAi(P.hooksOff, { hook_analysis: JobSwitch.Off })
    const analyzed = async () =>
      (
        await rows(
          `SELECT version_id, model, sent_script, status FROM ai.hook_analyses FINAL
           WHERE startsWith(version_id, {prefix:String}) ORDER BY version_id`,
          { prefix: name('version-') },
        )
      ).map((item) => [item.version_id, item.model, item.sent_script, item.status])
    await runHookAnalysis(deps)
    expect(await analyzed()).toEqual([[version('on'), 'fake-hooks', 0, 'done']])
    await setAi(ProjectKey.Defaults, { hook_analysis: JobSwitch.On })
    try {
      await runHookAnalysis(deps)
      expect(await analyzed()).toEqual([
        [version('global'), 'fake-hooks', 0, 'done'],
        [version('on'), 'fake-hooks', 0, 'done'],
      ])
      /** The owner's setting "Send hook script text to the model" decides for the job. */
      await sendScriptText(1)
      await insert('idb.hook_sources', [source('script', `/home/test/projects/${P.hooksOn}`)])
      await runHookAnalysis(deps)
      expect((await analyzed()).find((item) => item[0] === version('script'))).toEqual([
        version('script'),
        'fake-hooks',
        1,
        'done',
      ])
      expect(model.requests.some((request) => request.content.includes('echo m5-script-text'))).toBe(true)
    } finally {
      await setAi(ProjectKey.Defaults, { hook_analysis: JobSwitch.Off })
      await sendScriptText(0)
    }
  })

  it('writes a project summary from the project facts, and refuses a project with no sessions', async () => {
    const summaryModel = async () => model.model(choice('fake-summary'))
    const summary = await writeProjectSummary(store, P.missing, summaryModel, console)
    expect(summary).toMatchObject({ model: 'fake-summary', summary: expect.stringContaining('The project') })
    const request = model.requests.at(-1)
    expect(request?.content).toContain(`Title of ${S.untitled}`)
    expect(request?.content).toContain('T3 title')
    expect(request?.content).not.toContain('/home/test')
    const listed = (await projects.list()).projects.find((item) => item.project === P.missing)
    expect(listed?.summary).toEqual(summary)
    await setAi(P.empty, { ai_titles: TitleMode.Off })
    await expect(writeProjectSummary(store, P.empty, summaryModel, console)).rejects.toMatchObject({
      message: NO_SESSIONS_FOR_SUMMARY,
      status: HttpStatus.Conflict,
    })
  })
})
