import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  AI_JOB_DEFAULTS,
  attemptNoteId,
  defaultsAiInputSchema,
  FEATURES_AVAILABLE_PATH,
  JobSwitch,
  NO_SESSION_TEXT,
  NO_SESSIONS_FOR_SUMMARY,
  PROJECT_SUMMARIES_PATH,
  PROJECT_SUMMARIES_STATUS_PATH,
  type ProjectAi,
  projectAiInputSchema,
  SESSION_SUMMARY_MODEL_NOT_SET,
  SESSION_SUMMARY_OWNER_ONLY,
  sessionSummaryPath,
  TitleMode,
} from '../shared/ai-jobs'
import { cleanMarkdown, SummaryChars } from '../shared/ai-summaries'
import { NoteKind, type ProjectItem, type ProjectList, ProjectKey } from '../shared/contract'
import { AiFeature, type FeatureModels, type ModelChoice, NO_FEATURE_MODELS, ProviderKind } from '../shared/providers'
import {
  cleanTitle,
  featuresAvailable,
  handleProjectJobs,
  handleSessionSummaries,
  type JobDeps,
  noteModes,
  projectsNeedingSummary,
  startProjectSummaryBatch,
  runHookAnalysis,
  runSessionNotes,
  SESSIONS_PER_RUN,
  SUMMARY_INPUT_CHARS,
  temporaryFailure,
  TITLE_MAX,
  writeProjectSummary,
  writeSessionSummary,
} from './ai-jobs'
import { AiCallQueue } from './ai-calls'
import { type ClickHouseClient, createClickHouseClient } from './clickhouse'
import { DatabaseUser, HttpMethod, HttpStatus } from './constants'
import { handleHooks, HOOK_ANALYSIS_OFF, hookSourceRule } from './hooks'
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

  it('keeps the Markdown of a summary: trimmed, with its line breaks, and 3 or more line breaks made 2', () => {
    expect(cleanMarkdown('  The agent fixed the form.\r\n\n\n\n- The tests pass.\n  - All 12.\n\n', 1500)).toBe(
      'The agent fixed the form.\n\n- The tests pass.\n  - All 12.',
    )
  })

  it('cuts a long summary at a line end, within the limit of each kind', () => {
    const line = `- ${'word '.repeat(30).trim()}.`
    const long = `The agent fixed the form.\n\n${Array.from({ length: 30 }, () => line).join('\n')}`
    for (const limit of [SummaryChars.Session, SummaryChars.Project]) {
      const cut = cleanMarkdown(long, limit)
      expect(cut.length).toBeLessThanOrEqual(limit)
      expect(cut.endsWith(line)).toBe(true)
    }
    expect(cleanMarkdown('one two three', 8)).toBe('one two')
  })
})

describe('the modes of each job', () => {
  it('turns titles off where no model applies, and gives a project its own model first', () => {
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
    expect(feature.titles.fallback).toBe(TitleMode.Missing)
    expect(feature.models.get('titles-off')).toEqual(choice('fake-notes'))
  })

  it('turns off the projects of a model that does not resolve, and the fallback when the feature model does not', () => {
    const rows = new Map([
      ['broken', row({ ai_model: choice('gone-model') })],
      ['works', row({ ai_titles: TitleMode.All })],
    ])
    const usable = (model: ModelChoice) => model.model !== 'gone-model'
    const modes = noteModes(rows, choice('fake-notes'), usable)
    expect(modes.titles.modes[modes.titles.projects.indexOf('broken')]).toBe(TitleMode.Off)
    expect(modes.titles.modes[modes.titles.projects.indexOf('works')]).toBe(TitleMode.All)
    expect(noteModes(rows, choice('gone-model'), usable).titles.fallback).toBe(TitleMode.Off)
  })

  it('makes global hooks follow the * row', () => {
    const rule = hookSourceRule(new Map([['shop', row({ hook_analysis: JobSwitch.On })]]))
    expect(rule.fallback).toBe(JobSwitch.Off)
    expect(rule.modes[rule.projects.indexOf('shop')]).toBe(JobSwitch.On)
    expect(hookSourceRule(new Map([[ProjectKey.Defaults, row({ hook_analysis: JobSwitch.On })]])).fallback).toBe(
      JobSwitch.On,
    )
  })

  it('writes an attempt only for a failure that a later call cannot pass', () => {
    const failure = (code?: string | number) => Object.assign(new Error('x'), code === undefined ? {} : { code })
    for (const code of [undefined, '429', 429, '500', '503', '401', 'timeout', 'aborted', 'rate_limit_exceeded'])
      expect(temporaryFailure(failure(code)), String(code)).toBe(true)
    for (const code of ['400', 'structured-output-validation-failed', 'structured-output-parse-failed', 'parse-error'])
      expect(temporaryFailure(failure(code)), code).toBe(false)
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

describe('the session summary routes', () => {
  const member = { headers: {}, explorerAccountId: 'member', explorerInstallOwner: false } as unknown as IncomingMessage
  const deps = { features: features({ [AiFeature.SessionNotes]: choice('fake-notes') }), model: vi.fn(), log: console }

  it('answer 403 to a summary request of an account that is not an owner, with no read and no model call', async () => {
    const db = new FakeDatabase()
    await expect(
      handleSessionSummaries(
        member,
        {} as ServerResponse,
        { pathname: sessionSummaryPath('invented-session'), method: HttpMethod.Post },
        db.store,
        deps,
      ),
    ).rejects.toMatchObject({ status: HttpStatus.Forbidden, message: SESSION_SUMMARY_OWNER_ONLY })
    expect(db.query).not.toHaveBeenCalled()
    expect(deps.model).not.toHaveBeenCalled()
  })

  it('tell an account that is not an owner that it cannot write a summary', async () => {
    const answer = { status: 0, body: '' }
    const res = {
      writeHead: (status: number) => (answer.status = status),
      end: (body: string) => (answer.body = body),
    } as unknown as ServerResponse
    const req = { ...member, url: `${FEATURES_AVAILABLE_PATH}?project=shop` } as unknown as IncomingMessage
    const db = new FakeDatabase()
    expect(
      await handleSessionSummaries(
        req,
        res,
        { pathname: FEATURES_AVAILABLE_PATH, method: HttpMethod.Get },
        db.store,
        deps,
      ),
    ).toBe(true)
    expect(JSON.parse(answer.body)).toEqual({ sessionSummary: false })
    expect(db.query).not.toHaveBeenCalled()
  })

  it('tell an owner that a project can have a summary only with a model', async () => {
    const reader = new FakeDatabase().reader
    expect(await featuresAvailable(reader, 'shop', true, deps.features)).toEqual({ sessionSummary: true })
    expect(await featuresAvailable(reader, 'shop', true, features({}))).toEqual({ sessionSummary: false })
  })
})

describe('the projects that need a summary', () => {
  const item = (project: string, change: Partial<ProjectItem> = {}) =>
    ({
      project,
      alias: '',
      hidden: false,
      sessions: 3,
      last_ts: '2026-12-02T10:00:00.000Z',
      summary: null,
      ...change,
    }) as ProjectItem
  const summary = (created_at: string) => ({ summary: 'The agent works.', model: 'fake', created_at })
  const list = (...projects: ProjectItem[]) => ({ projects }) as ProjectList

  it('lists a project with no summary and a project with a summary older than its newest line', () => {
    expect(
      projectsNeedingSummary(
        list(
          item('no-summary'),
          item('old-summary', { summary: summary('2026-12-01T10:00:00.000Z') }),
          item('fresh-summary', { summary: summary('2026-12-03T10:00:00.000Z') }),
        ),
      ).map(({ project, need }) => [project, need]),
    ).toEqual([
      ['no-summary', 'missing'],
      ['old-summary', 'stale'],
    ])
  })

  it('leaves out a hidden project, a project with no session, the defaults and the "no project" row', () => {
    expect(
      projectsNeedingSummary(
        list(
          item('hidden', { hidden: true }),
          item('empty', { sessions: 0 }),
          item(ProjectKey.Defaults),
          item(ProjectKey.None),
        ),
      ),
    ).toEqual([])
  })
})

describe('the project job routes', () => {
  it('answer 403 to an account that is not an owner', async () => {
    const req = { headers: {}, explorerAccountId: 'member', explorerInstallOwner: false } as unknown as IncomingMessage
    const store = new FakeDatabase().store
    for (const [path, method] of [
      ['/api/ai/projects/shop/ai', HttpMethod.Put],
      ['/api/ai/projects/shop/summary', HttpMethod.Post],
      [PROJECT_SUMMARIES_STATUS_PATH, HttpMethod.Get],
      [PROJECT_SUMMARIES_PATH, HttpMethod.Post],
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
  /** True: each title call gets 429, as from a provider at its rate limit. */
  let limited = false
  /** True: each session summary call gets 400, as from a provider that refuses the request. */
  let failingSummaries = false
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
    if (schema.includes('title') && limited)
      return void res
        .writeHead(429, { ...json, 'retry-after-ms': '1' })
        .end(JSON.stringify({ error: { message: 'fake limit' } }))
    if (schema.includes('title') && content.includes('FAIL-MODEL'))
      return void res.writeHead(400, json).end(JSON.stringify({ error: { message: 'fake failure' } }))
    const sessionSummary = schema.join() === 'summary' && content.startsWith('Session data')
    if (sessionSummary && failingSummaries)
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
        : sessionSummary
          ? {
              summary: `The agent changed ${marker}.\n\n- ${'The tests pass. '.repeat(30).trim()}\n\n<details>\n<summary>🔍 More detail</summary>\n\n- HIDDEN-DETAIL.\n\n</details>`,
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
    limit: (on: boolean) => {
      limited = on
    },
    failSummaries: (on: boolean) => {
      failingSummaries = on
    },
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
    limited: name('limited'),
    shareOn: name('share-on'),
    shareOff: name('share-off'),
    batchNew: name('batch-new'),
    batchOld: name('batch-old'),
    batchFresh: name('batch-fresh'),
    batchHidden: name('batch-hidden'),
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
      ...session(name('batch-new-1'), P.batchNew, 120),
      ...session(name('batch-old-1'), P.batchOld, 120),
      ...session(name('batch-fresh-1'), P.batchFresh, 120),
      ...session(name('batch-hidden-1'), P.batchHidden, 120),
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
    /** Spec ai-feature-followups M4: the job writes no summary, also for a project with `ai_summaries` on. */
    expect(byId.has(attemptNoteId(NoteKind.Summary, S.allT3))).toBe(false)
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

  it('writes one summary for each chosen project of a batch, and a stop keeps the old summary', async () => {
    const summaryRow = (project: string, created_at: string) => ({
      project,
      summary: `Old summary of ${project}.`,
      model: 'fake-old',
      created_at,
    })
    await insert('ai.project_summaries', [
      summaryRow(P.batchOld, minutesAgo(600)),
      summaryRow(P.batchFresh, minutesAgo(10)),
      summaryRow(P.batchHidden, minutesAgo(600)),
    ])
    await projects.put(P.batchHidden, { hidden: true })
    const summaryModel = async () => model.model(choice('fake-summary'))
    const mine = new Set([P.batchNew, P.batchOld, P.batchFresh, P.batchHidden])
    const status = projectsNeedingSummary(await projects.list()).filter((entry) => mine.has(entry.project))
    expect(status.map(({ project, need }) => [project, need]).sort()).toEqual(
      [
        [P.batchNew, 'missing'],
        [P.batchOld, 'stale'],
      ].sort(),
    )
    const newest = async (project: string) =>
      (
        await rows(
          `SELECT model FROM ai.project_summaries WHERE project = {project:String} ORDER BY created_at DESC LIMIT 1`,
          { project },
        )
      )[0]?.model
    const waiting = async (queue: AiCallQueue) => {
      for (let tries = 0; tries < 200 && queue.live().length; tries++) await new Promise((r) => setTimeout(r, 25))
    }

    const stopped = new AiCallQueue({ limit: 1 })
    const first = await startProjectSummaryBatch(store, [P.batchNew, P.batchOld], summaryModel, console, {
      calls: stopped,
    })
    expect(first.count).toBe(2)
    expect(stopped.stop({ batchId: first.batchId })).toBe(2)
    await waiting(stopped)
    expect(await newest(P.batchOld)).toBe('fake-old')
    expect(await newest(P.batchNew)).toBeUndefined()

    const queue = new AiCallQueue()
    const batch = await startProjectSummaryBatch(
      store,
      [P.batchNew, P.batchOld, P.batchFresh, P.batchHidden],
      summaryModel,
      console,
      { calls: queue, account: 'invented-owner' },
    )
    expect(batch.count).toBe(2)
    await waiting(queue)
    expect(await newest(P.batchNew)).toBe('fake-summary')
    expect(await newest(P.batchOld)).toBe('fake-summary')
    expect(await newest(P.batchFresh)).toBe('fake-old')
    expect(await newest(P.batchHidden)).toBe('fake-old')
    /** The queue writes the row after the item leaves the live list, so the row can come a moment later. */
    await expect
      .poll(async () =>
        (
          await rows(
            `SELECT subject_id FROM ai.calls WHERE trigger = 'batch' AND status = 'done' AND subject_id IN {ids:Array(String)} ORDER BY subject_id`,
            { ids: `['${P.batchNew}','${P.batchOld}']` },
          )
        ).map((entry) => entry.subject_id),
      )
      .toEqual([P.batchNew, P.batchOld].sort())
  })

  it('writes one session summary on request with the project model, and a failure keeps the old summary', async () => {
    const summaryDeps = {
      features: deps.features,
      model: model.model,
      log: { warn: vi.fn() },
      calls: new AiCallQueue(),
    }
    const note = await writeSessionSummary(store, S.allT3, summaryDeps, 'invented-owner')
    expect(note).toMatchObject({
      noteId: attemptNoteId(NoteKind.Summary, S.allT3),
      kind: NoteKind.Summary,
      sessionId: S.allT3,
      model: 'fake-own',
    })
    expect(note.body).toContain('<details>')
    expect(model.requests.at(-1)?.schema).toEqual(['summary'])
    const stored = async () => (await notes([S.allT3])).filter((row) => row.kind === NoteKind.Summary)
    expect(await stored()).toEqual([expect.objectContaining({ body: note.body, model: 'fake-own', deleted: 0 })])
    model.failSummaries(true)
    try {
      await expect(writeSessionSummary(store, S.allT3, summaryDeps)).rejects.toMatchObject({
        status: HttpStatus.BadGateway,
        message: expect.stringMatching(/^The model did not write a summary\. \S/),
      })
    } finally {
      model.failSummaries(false)
    }
    expect(await stored()).toEqual([expect.objectContaining({ body: note.body, deleted: 0 })])
  })

  it('answers 404 for a session with no text and 409 when no model applies, with no model call', async () => {
    const summaryDeps = {
      features: deps.features,
      model: model.model,
      log: { warn: vi.fn() },
      calls: new AiCallQueue(),
    }
    const calls = model.requests.length
    await expect(writeSessionSummary(store, name('no-such-session'), summaryDeps)).rejects.toMatchObject({
      status: HttpStatus.NotFound,
      message: NO_SESSION_TEXT,
    })
    await expect(
      writeSessionSummary(store, S.untitled, { ...summaryDeps, features: features({}) }),
    ).rejects.toMatchObject({ status: HttpStatus.Conflict, message: SESSION_SUMMARY_MODEL_NOT_SET })
    expect(model.requests.length).toBe(calls)
  })

  it(`gives a project summary each session summary as plain text of ${SUMMARY_INPUT_CHARS} characters or fewer`, async () => {
    const summaryDeps = {
      features: deps.features,
      model: model.model,
      log: { warn: vi.fn() },
      calls: new AiCallQueue(),
    }
    await writeSessionSummary(store, S.allT3, summaryDeps)
    await writeProjectSummary(store, P.all, async () => model.model(choice('fake-summary')), console)
    const content = model.requests.at(-1)?.content ?? ''
    const facts = JSON.parse(content.slice(content.indexOf('\n') + 1)) as { recentSessions: { summary: string }[] }
    const summary = facts.recentSessions.find((item) => item.summary)?.summary ?? ''
    expect(summary.startsWith(`The agent changed ${S.allT3}. The tests pass.`)).toBe(true)
    expect(summary.length).toBeLessThanOrEqual(SUMMARY_INPUT_CHARS)
    expect(content).not.toContain('HIDDEN-DETAIL')
    expect(content).not.toContain('<details')
  })

  it('gives no place to the sessions of a project whose model does not resolve, and warns once', async () => {
    const broken = name('broken')
    const other = name('other-session')
    const brokenSessions = Array.from({ length: SESSIONS_PER_RUN + 1 }, (_, index) => name(`broken-${index}`))
    await insert('idb.parts', [
      ...brokenSessions.flatMap((id, index) => session(id, broken, 40 + index)),
      ...session(other, P.missing, 200),
    ])
    await setAi(broken, { ai_titles: TitleMode.Missing, ai_model: { provider: 'gone', model: 'gone-model' } })
    const warn = vi.fn()
    try {
      await runSessionNotes({ ...deps, log: { warn } })
      expect(await notes([other])).toHaveLength(1)
      expect(await notes(brokenSessions)).toEqual([])
      expect(warn.mock.calls.filter((call) => call[1] === 'gone')).toHaveLength(1)
    } finally {
      await setAi(broken, { ai_titles: TitleMode.Off, ai_model: null })
    }
  })

  it('writes no attempt after a rate limit, calls that provider no more in the run, and titles the sessions later', async () => {
    const limitedSessions = Array.from({ length: 4 }, (_, index) => name(`limited-${index}`))
    await insert(
      'idb.parts',
      limitedSessions.flatMap((id, index) => session(id, P.limited, 50 + index)),
    )
    await setAi(P.limited, { ai_titles: TitleMode.Missing })
    const calls = model.requests.length
    model.limit(true)
    try {
      expect(await runSessionNotes(deps)).toBe(0)
    } finally {
      model.limit(false)
    }
    const asked = new Set(
      model.requests.slice(calls).flatMap((request) => limitedSessions.filter((id) => request.content.includes(id))),
    )
    expect(asked.size).toBeLessThanOrEqual(2)
    expect(await notes(limitedSessions)).toEqual([])
    await runSessionNotes(deps)
    expect(await notes(limitedSessions)).toHaveLength(limitedSessions.length)
  })

  it('sends no source of a project with hook analysis off, and leaves out versions with no idb.hooks row', async () => {
    const hook = (version: string) => ({
      version_id: version,
      hook_id: `hook-${version}`,
      agent: 'claude-code',
      event: 'Stop',
      command: 'lint.sh',
      handler: '{}',
      script_status: 'stored',
      script_bytes: 4,
      script_text: 'echo',
    })
    const source = (version: string, project: string, file = 'settings') => ({
      host: 'm5-laptop',
      agent: 'claude-code',
      source_kind: 'project',
      source_path: `/home/test/projects/${project}/.claude/${file}.json`,
      folder: `/home/test/projects/${project}`,
      hook_id: `hook-${version}`,
      version_id: version,
      event: 'Stop',
      command: 'lint.sh',
      active: 1,
    })
    const shared = name('hv-m-shared')
    const real = name('hv-z-real')
    const noRow = Array.from({ length: 30 }, (_, index) => name(`hv-a-${String(index).padStart(2, '0')}`))
    await insert('idb.hooks', [hook(shared), hook(real)])
    await insert('idb.hook_sources', [
      source(shared, P.shareOn),
      source(shared, P.shareOff),
      source(real, P.shareOn),
      ...noRow.map((version, index) => source(version, P.shareOn, `settings-${index}`)),
    ])
    await setAi(P.shareOn, { hook_analysis: JobSwitch.On })
    await setAi(P.shareOff, { hook_analysis: JobSwitch.Off })
    const calls = model.requests.length
    await runHookAnalysis(deps)
    const sent = model.requests
      .slice(calls)
      .map((request) => request.content)
      .join('\n')
    expect(sent).toContain(`/home/test/projects/${P.shareOn}`)
    expect(sent).not.toContain(`/home/test/projects/${P.shareOff}`)
    const analyzed = await rows(
      `SELECT version_id FROM ai.hook_analyses FINAL WHERE version_id IN {ids:Array(String)} ORDER BY version_id`,
      { ids: `['${shared}','${real}','${noRow[0]}']` },
    )
    expect(analyzed.map((item) => item.version_id)).toEqual([shared, real])
  })

  it('answers 403 to an analyze request for a version with hook analysis off or in a hidden project', async () => {
    const hex = (part: string) => createHash('sha256').update(name(part)).digest('hex')
    const versions = { off: hex('route-off'), on: hex('route-on'), hidden: hex('route-hidden') }
    const projectOf = { off: name('route-off'), on: name('route-on'), hidden: name('route-hidden') }
    await insert(
      'idb.hooks',
      Object.values(versions).map((version) => ({
        version_id: version,
        hook_id: `hook-${version}`,
        agent: 'claude-code',
        event: 'Stop',
        command: 'route.sh',
        handler: '{}',
        script_status: 'none',
      })),
    )
    await insert(
      'idb.hook_sources',
      (['off', 'on', 'hidden'] as const).map((key) => ({
        host: 'm5-laptop',
        agent: 'claude-code',
        source_kind: 'project',
        source_path: `/home/test/projects/${projectOf[key]}/.claude/settings.json`,
        folder: `/home/test/projects/${projectOf[key]}`,
        hook_id: `hook-${versions[key]}`,
        version_id: versions[key],
        event: 'Stop',
        command: 'route.sh',
        active: 1,
      })),
    )
    await setAi(projectOf.off, { hook_analysis: JobSwitch.Off })
    await setAi(projectOf.on, { hook_analysis: JobSwitch.On })
    await projects.put(projectOf.hidden, { hidden: true }, { hook_analysis: JobSwitch.On })
    const owner = { headers: {}, explorerAccountId: 'owner', explorerInstallOwner: true } as unknown as IncomingMessage
    const answer = { status: 0, body: '' }
    const res = {
      writeHead: (status: number) => (answer.status = status),
      end: (body: string) => (answer.body = body),
    } as unknown as ServerResponse
    const analyze = (telemetry: ClickHouseClient, version: string) =>
      handleHooks(
        owner,
        res,
        { pathname: '/api/ai/hooks/analyze', method: HttpMethod.Post, body: { versionIds: [version] }, log: console },
        { reader: admin, telemetry, agent: admin, model: () => model.model(choice('fake-hooks')) },
      )
    try {
      await expect(analyze(admin, versions.off)).rejects.toMatchObject({
        status: HttpStatus.Forbidden,
        message: HOOK_ANALYSIS_OFF,
      })
      await analyze(admin, versions.on)
      expect(JSON.parse(answer.body)).toMatchObject({ results: [{ versionId: versions.on, status: 'done' }] })
      const readerPassword = process.env.IDB_READER_PASSWORD
      if (process.env.CLICKHOUSE_URL && readerPassword) {
        const reader = createClickHouseClient({
          url: process.env.CLICKHOUSE_URL,
          user: DatabaseUser.Reader,
          password: readerPassword,
        })
        await expect(analyze(reader, versions.hidden)).rejects.toMatchObject({ status: HttpStatus.Forbidden })
      }
    } finally {
      await projects.put(projectOf.hidden, { hidden: false }, { hook_analysis: JobSwitch.Off })
      await setAi(projectOf.on, { hook_analysis: JobSwitch.Off })
    }
  })

  it('leaves the job notes out of the notes list, and keeps them in the notes of one session', async () => {
    /** The server leaves out the job notes. This reader then keeps the notes of this run only, because other tests store other notes. */
    const ownRows: ClickHouseClient = {
      ...admin,
      query: async (sql, options) => {
        const answer = await admin.query(sql, options)
        const rows = answer.rows.filter((row) => String(row.session_id).includes(run))
        return { ...answer, rows, rowCount: rows.length }
      },
    }
    const all = await new AiStore({ reader: ownRows, agent: admin }).listNotes()
    expect(all.length).toBeGreaterThan(0)
    expect(all.some((note) => note.noteId.startsWith('job-'))).toBe(false)
    expect(all.some((note) => note.sessionId === S.ask)).toBe(true)
    expect((await store.listNotes(S.allT3)).map((note) => note.noteId)).toContain(
      attemptNoteId(NoteKind.Title, S.allT3),
    )
  })
})
