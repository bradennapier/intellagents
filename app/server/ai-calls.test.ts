/**
 * The AI call queue and the call log (spec ai-feature-followups M1).
 * - Each model call goes through the real TanStack chat completions adapter and a local \`fetch\`. No test calls a provider.
 * - The cases on ClickHouse run only with \`IDB_TEST_CLICKHOUSE_URL\` (a throwaway server, never an install).
 * @packageDocumentation
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { type AnyTextAdapter, chat, type ChatMiddleware, uiMessagesToWire } from '@tanstack/ai'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { z } from 'zod'
import {
  AI_CALL_PAGE,
  AI_CALL_STOPPED,
  AI_CALLS_OWNER_ONLY,
  aiCallHistorySchema,
  type AiCallLive,
  aiCallLiveListSchema,
  AiCallPath,
  AiCallState,
  AiCallStatus,
  AiCallSubject,
  AiCallTrigger,
  AiWorkKind,
} from '../shared/ai-calls'
import { AiFeature, NO_FEATURE_MODELS } from '../shared/providers'
import {
  type AiCall,
  AI_CALLS_AT_ONCE,
  AiCallQueue,
  type AiCallRequest,
  aiCalls,
  FORMAT_ERROR,
  handleAiCalls,
  readCallHistory,
  visibleLiveCalls,
} from './ai-calls'
import { runSessionNotes } from './ai-jobs'
import { handleChat } from './chat'
import {
  type ClickHouseClient,
  ClickHouseError,
  createClickHouseClient,
  type QueryResult,
  type QueryRow,
} from './clickhouse'
import { AiTable, HttpMethod, HttpStatus } from './constants'
import { analyzeHookVersions } from './hooks'
import { requireChatModel } from './models'
import { FakeDatabase, invokeHandler, Models, TestId, userMessage } from './test-support'

const modelId = Models[1].id
const usage = (prompt: number, completion: number) => ({
  prompt_tokens: prompt,
  completion_tokens: completion,
  total_tokens: prompt + completion,
})
const answerSchema = z.object({ answer: z.string() })
const answer = { text: JSON.stringify({ answer: 'yes' }), usage: usage(3, 2) }

/** One answer of the fake model: a text, a tool call, an HTTP error, or no answer until the request aborts. */
type Turn =
  | { text: string; usage?: ReturnType<typeof usage> }
  | { tool: { id: string; name: string; input: unknown }; usage?: ReturnType<typeof usage> }
  | { status: number }
  | 'hang'

function fakeModel(...turns: Turn[]) {
  const requests: { body: string; signal: AbortSignal | undefined }[] = []
  const adapter = createOpenaiChatCompletions(modelId, 'test-key', {
    baseURL: 'http://proxy.invalid/v1',
    fetch: async (_url, init) => {
      const signal = init?.signal ?? undefined
      requests.push({ body: String(init?.body), signal })
      const turn = turns.shift()
      if (!turn) throw new Error('No model fixture remains.')
      if (turn === 'hang')
        return new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason)
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      if ('status' in turn)
        return new Response(JSON.stringify({ error: { message: 'FAKE-PROVIDER-TEXT about the model' } }), {
          status: turn.status,
          headers: { 'Content-Type': 'application/json' },
        })
      const delta =
        'text' in turn
          ? { role: 'assistant', content: turn.text }
          : {
              tool_calls: [
                {
                  index: 0,
                  type: 'function',
                  id: turn.tool.id,
                  function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.input) },
                },
              ],
            }
      const chunk = (body: object) =>
        'data: ' +
        JSON.stringify({ id: randomUUID(), object: 'chat.completion.chunk', created: 0, model: modelId, ...body }) +
        '\n\n'
      return new Response(
        chunk({ choices: [{ index: 0, delta, finish_reason: null }] }) +
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'text' in turn ? 'stop' : 'tool_calls' }] }) +
          (turn.usage ? chunk({ choices: [], usage: turn.usage }) : '') +
          'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    },
  })
  return { adapter, requests }
}

/** One structured call, as the jobs make it. */
const structured = (adapter: AnyTextAdapter, call: AiCall) =>
  chat({
    adapter,
    threadId: 'invented-thread',
    messages: [{ role: 'user', content: 'An invented question.' }],
    outputSchema: answerSchema,
    debug: false,
    abortController: call.abortController,
    middleware: [call.middleware],
  })

/** An \`agent\` client that keeps the \`ai.calls\` rows, and the other rows by table. */
function recorder() {
  const rows: QueryRow[] = []
  const other: { table: AiTable; row: QueryRow }[] = []
  const agent = {
    insert: vi.fn(async (table: AiTable, values: QueryRow[]) => {
      if (table === AiTable.Calls) rows.push(...values)
      else other.push(...values.map((row) => ({ table, row })))
    }),
  }
  return { rows, other, agent }
}

const request = (agent: AiCallRequest['agent'], extra: Partial<AiCallRequest> = {}): AiCallRequest => ({
  feature: AiFeature.SessionNotes,
  trigger: AiCallTrigger.Job,
  subject: { kind: AiCallSubject.Session, id: `session-${randomUUID().slice(0, 8)}`, project: 'invented-shop' },
  agent,
  log: { warn: vi.fn() },
  ...extra,
})

function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/** Fills the slots of \`queue\` with items that wait for \`blockers.open()\`. */
function block(queue: AiCallQueue, agent: AiCallRequest['agent'], count = AI_CALLS_AT_ONCE) {
  const blockers = gate()
  const items = Array.from({ length: count }, () =>
    queue.run(request(agent, { subject: { kind: AiCallSubject.None, id: '' } }), () => blockers.opened),
  )
  return { open: blockers.open, done: () => Promise.all(items) }
}

/** Waits for the abort of the item, as a \`chat()\` call does. */
const untilAborted = (call: AiCall) =>
  new Promise<never>((_resolve, reject) => {
    const { signal } = call.abortController
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

const waiting = (queue: AiCallQueue) => queue.live().filter((item) => item.state === AiCallState.Waiting)

describe('the call recorder', () => {
  it('the probe: a chat() call with outputSchema runs onStart, onUsage and onFinish', async () => {
    const seen: string[] = []
    const probe: ChatMiddleware = {
      name: 'probe',
      onStart: () => void seen.push('start'),
      onUsage: (_ctx, info) => void seen.push(`usage ${info.totalTokens}`),
      onFinish: (_ctx, info) => void seen.push(`finish ${info.usage?.totalTokens ?? 'none'}`),
      onAbort: () => void seen.push('abort'),
      onError: () => void seen.push('error'),
    }
    const { adapter } = fakeModel(answer)
    const output = await chat({
      adapter,
      threadId: 'invented-thread',
      messages: [{ role: 'user', content: 'An invented question.' }],
      outputSchema: answerSchema,
      debug: false,
      middleware: [probe],
    })
    expect(output).toEqual({ answer: 'yes' })
    expect(seen).toEqual(['start', 'usage 5', 'finish 5'])
  })
})

describe('the AI call queue', () => {
  it('records each trigger', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const cases = [
      [
        AiCallTrigger.User,
        AiFeature.ProjectSummaries,
        { kind: AiCallSubject.Project, id: 'invented-shop' },
        'invented-shop',
      ],
      [
        AiCallTrigger.Batch,
        AiFeature.SessionNotes,
        { kind: AiCallSubject.Session, id: 'session-b', project: 'invented-shop' },
        'invented-shop',
      ],
      [AiCallTrigger.Job, AiFeature.HookAnalysis, { kind: AiCallSubject.Hook, id: 'version-1' }, ''],
      [AiCallTrigger.Test, AiFeature.Ask, { kind: AiCallSubject.None, id: '' }, ''],
      [AiCallTrigger.Ask, AiFeature.Ask, { kind: AiCallSubject.Thread, id: TestId.Thread }, ''],
    ] as const
    for (const [trigger, feature, subject] of cases) {
      const { adapter } = fakeModel(answer)
      const item = request(agent, {
        trigger,
        feature,
        subject,
        account: 'owner-1',
        provider: 'invented',
        model: modelId,
      })
      const work = (call: AiCall) => structured(adapter, call)
      const tracked = trigger === AiCallTrigger.Test || trigger === AiCallTrigger.Ask
      expect(await (tracked ? queue.track(item, work) : queue.run(item, work))).toEqual({ answer: 'yes' })
    }
    expect(
      rows.map((row) => [
        row.trigger,
        row.feature,
        row.subject_kind,
        row.subject_id,
        row.project,
        row.status,
        row.total_tokens,
      ]),
    ).toEqual(
      cases.map(([trigger, feature, subject, project]) => [
        trigger,
        feature,
        subject.kind,
        subject.id,
        project,
        AiCallStatus.Done,
        5,
      ]),
    )
    for (const row of rows) {
      expect(row).toMatchObject({
        account: 'owner-1',
        provider: 'invented',
        model: modelId,
        prompt_tokens: 3,
        completion_tokens: 2,
      })
      expect(row).toMatchObject({ cost: null, error_code: '', error: '' })
      expect(Date.parse(String(row.queued_at))).toBeLessThanOrEqual(Date.parse(String(row.started_at)))
      expect(Date.parse(String(row.started_at))).toBeLessThanOrEqual(Date.parse(String(row.finished_at)))
    }
  })

  it(`third item waits until one of ${AI_CALLS_AT_ONCE} running items ends`, async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue()
    const started: string[] = []
    const gates = { a: gate(), b: gate(), c: gate() }
    const items = Object.entries(gates).map(([name, item]) =>
      queue.run(request(agent), async () => {
        started.push(name)
        await item.opened
        return name
      }),
    )
    await vi.waitFor(() => expect(started).toEqual(['a', 'b']))
    expect(queue.live().map((item) => [item.state, item.position])).toEqual([
      [AiCallState.Running, null],
      [AiCallState.Running, null],
      [AiCallState.Waiting, 1],
    ])
    gates.b.open()
    await vi.waitFor(() => expect(started).toEqual(['a', 'b', 'c']))
    gates.a.open()
    gates.c.open()
    expect(await Promise.all(items)).toEqual(['a', 'b', 'c'])
  })

  it('user item goes first, and each group keeps its order', async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue()
    const blockers = block(queue, agent)
    const started: string[] = []
    const item = (id: string, trigger: AiCallTrigger) =>
      queue.run(request(agent, { trigger, subject: { kind: AiCallSubject.Session, id } }), async () => {
        started.push(id)
      })
    const items = [
      item('job-1', AiCallTrigger.Job),
      item('batch-1', AiCallTrigger.Batch),
      item('user-1', AiCallTrigger.User),
      item('user-2', AiCallTrigger.User),
    ]
    expect(waiting(queue).map((entry) => [entry.subject_id, entry.position])).toEqual([
      ['user-1', 1],
      ['user-2', 2],
      ['job-1', 3],
      ['batch-1', 4],
    ])
    blockers.open()
    await Promise.all([...items, blockers.done()])
    expect(started).toEqual(['user-1', 'user-2', 'job-1', 'batch-1'])
  })

  it('a long wait does not time out', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const blockers = block(queue, agent)
    const { adapter } = fakeModel(answer)
    const item = queue.run(request(agent, { timeoutMs: 100 }), (call) => structured(adapter, call))
    await new Promise((resolve) => setTimeout(resolve, 300))
    blockers.open()
    expect(await item).toEqual({ answer: 'yes' })
    expect(rows.map((row) => row.status)).toEqual([AiCallStatus.Done])
  })

  it('a second request with the key of a waiting item makes no new call, and a click moves the item to the user group', async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue()
    const blockers = block(queue, agent)
    const subject = { kind: AiCallSubject.Session, id: 'session-key', project: 'invented-shop' }
    const work = vi.fn(async () => 'once')
    const keyed = (trigger: AiCallTrigger) =>
      queue.run(request(agent, { trigger, kind: AiWorkKind.SessionTitle, subject }), work)
    const earlier = queue.run(
      request(agent, { trigger: AiCallTrigger.Job, subject: { kind: AiCallSubject.Session, id: 'session-earlier' } }),
      async () => 'earlier',
    )
    const first = keyed(AiCallTrigger.Job)
    const other = queue.run(
      request(agent, { trigger: AiCallTrigger.User, subject: { kind: AiCallSubject.Session, id: 'session-other' } }),
      async () => 'other',
    )
    expect(waiting(queue).map((entry) => entry.subject_id)).toEqual(['session-other', 'session-earlier', 'session-key'])
    const second = keyed(AiCallTrigger.User)
    expect(second).toBe(first)
    expect(waiting(queue).map((entry) => entry.subject_id)).toEqual(['session-other', 'session-key', 'session-earlier'])
    blockers.open()
    expect(await Promise.all([first, second, other, earlier])).toEqual(['once', 'once', 'other', 'earlier'])
    expect(work).toHaveBeenCalledTimes(1)
    expect(await keyed(AiCallTrigger.User)).toBe('once')
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('Ask and Test never wait, and use no slot', async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue()
    const blockers = block(queue, agent)
    for (const trigger of [AiCallTrigger.Ask, AiCallTrigger.Test])
      expect(
        await queue.track(request(agent, { trigger, feature: AiFeature.Ask }), async (call) => {
          expect(queue.live().find((item) => item.call_id === call.id)).toMatchObject({
            state: AiCallState.Running,
            position: null,
          })
          return trigger
        }),
      ).toBe(trigger)
    const third = queue.run(request(agent), async () => 'third')
    expect(waiting(queue).map((entry) => entry.position)).toEqual([1])
    blockers.open()
    expect(await third).toBe('third')
  })

  it('stop of a waiting item makes no call', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const blockers = block(queue, agent)
    const { adapter, requests } = fakeModel(answer)
    const item = queue.run(request(agent), (call) => structured(adapter, call))
    const [entry] = waiting(queue)
    if (!entry) throw new Error('Expected a waiting item.')
    expect(queue.stop({ callIds: [entry.call_id] })).toBe(1)
    await expect(item).rejects.toMatchObject({ status: HttpStatus.Conflict, message: AI_CALL_STOPPED })
    expect(requests).toEqual([])
    expect(rows).toMatchObject([
      { call_id: entry.call_id, status: AiCallStatus.Stopped, total_tokens: null, error: '' },
    ])
    expect(queue.live().some((live) => live.call_id === entry.call_id)).toBe(false)
    blockers.open()
    await blockers.done()
  })

  it('stop of a running item aborts chat()', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const { adapter, requests } = fakeModel('hang')
    const item = queue.run(request(agent), (call) => structured(adapter, call))
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const [entry] = queue.live()
    if (!entry) throw new Error('Expected a running item.')
    expect(queue.stop({ callIds: [entry.call_id] })).toBe(1)
    await expect(item).rejects.toMatchObject({ status: HttpStatus.Conflict, message: AI_CALL_STOPPED })
    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(rows).toMatchObject([{ call_id: entry.call_id, status: AiCallStatus.Stopped }])
    expect(queue.live()).toEqual([])
  })

  it('stops a batch, and with no IDs every waiting and running item', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const items = Promise.allSettled([
      queue.run(request(agent, { batchId: 'batch-a' }), untilAborted),
      queue.run(request(agent), untilAborted),
      queue.run(request(agent, { batchId: 'batch-a' }), untilAborted),
      queue.run(request(agent), untilAborted),
    ])
    expect(queue.stop({ batchId: 'batch-a' })).toBe(2)
    expect(queue.live().map((item) => item.batch_id)).toEqual(['', ''])
    expect(queue.stop()).toBe(2)
    expect((await items).map((item) => item.status === 'rejected' && item.reason.status)).toEqual(
      Array(4).fill(HttpStatus.Conflict),
    )
    expect(rows.map((row) => row.status)).toEqual(Array(4).fill(AiCallStatus.Stopped))
    expect(queue.live()).toEqual([])
  })

  it('writes plain text of this app for a failure, never the adapter message', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const status = fakeModel({ status: 400 })
    await expect(queue.run(request(agent), (call) => structured(status.adapter, call))).rejects.toThrow()
    const format = fakeModel({ text: 'FAKE-PROVIDER-TEXT is not JSON' })
    await expect(queue.run(request(agent), (call) => structured(format.adapter, call))).rejects.toThrow()
    const before = Object.assign(new Error('FAKE-PROVIDER-TEXT before the call'), { code: 'ECONNRESET' })
    await expect(queue.run(request(agent), async () => Promise.reject(before))).rejects.toBe(before)
    expect(rows.map((row) => [row.status, row.error])).toEqual([
      [AiCallStatus.Failed, 'The provider answered with HTTP status 400.'],
      [AiCallStatus.Failed, FORMAT_ERROR],
      [AiCallStatus.Failed, 'The model call failed with the error code ECONNRESET.'],
    ])
    expect(rows.map((row) => row.error_code)).toEqual([
      '400',
      expect.stringMatching(/^structured-output-/),
      'ECONNRESET',
    ])
    expect(JSON.stringify(rows)).not.toContain('FAKE-PROVIDER-TEXT')
  })

  it('writes a timeout row when the time limit aborts the call', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    const { adapter, requests } = fakeModel('hang')
    await expect(queue.run(request(agent, { timeoutMs: 50 }), (call) => structured(adapter, call))).rejects.toThrow()
    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(rows).toMatchObject([{ status: AiCallStatus.Timeout, error_code: 'timeout' }])
    expect(String(rows[0]?.error)).toMatch(/time limit/)
  })

  it('writes no row for an item with no model call and no error', async () => {
    const { rows, agent } = recorder()
    const queue = new AiCallQueue()
    expect(await queue.run(request(agent), async () => 'stored')).toBe('stored')
    expect(await queue.track(request(agent, { trigger: AiCallTrigger.Ask }), async () => 'cached')).toBe('cached')
    expect(rows).toEqual([])
  })

  it('logs a failed row write and keeps the result of the item', async () => {
    const warn = vi.fn()
    const queue = new AiCallQueue()
    const agent = {
      insert: vi.fn(async () => {
        throw Object.assign(new Error('fake write failure'), { code: 'ECONNREFUSED' })
      }),
    }
    const { adapter } = fakeModel(answer)
    expect(await queue.run(request(agent, { log: { warn } }), (call) => structured(adapter, call))).toEqual({
      answer: 'yes',
    })
    expect(warn).toHaveBeenCalledWith('AI calls: the call row was not written.', expect.any(String), 'ECONNREFUSED')
  })
})

describe('Ask in the queue', () => {
  const ask = (db: FakeDatabase, adapter: AnyTextAdapter) =>
    invokeHandler((req, res) =>
      handleChat(
        req,
        res,
        {
          threadId: TestId.Thread,
          runId: randomUUID(),
          messages: uiMessagesToWire([userMessage]),
          tools: [],
          context: [],
          state: {},
          forwardedProps: { model: modelId },
        },
        db.store,
        async (id) => ({ info: requireChatModel(Models, id), adapter }),
        console,
      ),
    )

  it('Ask does not wait', async () => {
    const db = new FakeDatabase()
    const blockers = block(aiCalls, db.agent)
    const response = await ask(db, fakeModel({ text: 'An invented reply.' }).adapter)
    expect(response.text).toContain('An invented reply.')
    blockers.open()
    await blockers.done()
    expect(db.tables.get(AiTable.Calls)).toMatchObject([
      {
        feature: AiFeature.Ask,
        trigger: AiCallTrigger.Ask,
        subject_kind: AiCallSubject.Thread,
        subject_id: TestId.Thread,
        status: AiCallStatus.Done,
      },
    ])
  })

  it('sums the usage of each request', async () => {
    const db = new FakeDatabase()
    const tool = { id: 'query-1', name: 'run_query', input: { sql: 'SELECT 1', title: 'One' } }
    const provider = fakeModel({ tool, usage: usage(10, 1) }, { text: 'An invented reply.', usage: usage(20, 4) })
    const response = await ask(db, provider.adapter)
    expect(response.text).toContain('An invented reply.')
    expect(provider.requests).toHaveLength(2)
    expect(db.tables.get(AiTable.Calls)).toMatchObject([
      {
        status: AiCallStatus.Done,
        provider: Models[1].providerId,
        model: modelId,
        prompt_tokens: 30,
        completion_tokens: 5,
        total_tokens: 35,
      },
    ])
  })
})

/** A reader for the title job: 2 candidates of one project, and the input of each session. */
function jobReader(): ClickHouseClient {
  const answerOf = (rows: QueryRow[]): QueryResult => ({ columns: [], rows, rowCount: rows.length, elapsedMs: 1 })
  return {
    query: vi.fn(async (sql: string, options?: { params?: Record<string, string> }) => {
      if (sql.includes('want_title'))
        return answerOf(
          ['session-stop', 'session-next'].map((id) => ({
            session_id: id,
            project: 'invented-shop',
            want_title: 1,
            want_summary: 0,
          })),
        )
      if (sql.includes('idb_useful_prompt')) {
        const id = /'([^']+)'/.exec(options?.params?.ids ?? '')?.[1] ?? ''
        return answerOf([{ session_id: id, prompts: ['An invented prompt.'], answer: 'An invented answer.' }])
      }
      return answerOf([])
    }),
    command: vi.fn(),
    insert: vi.fn(),
  }
}

describe('a stop in the jobs and in the hook analysis', () => {
  /** A title run of 2 sessions with 1 slot. The owner stops the first item while its model call runs. */
  async function stoppedTitleRun() {
    const { rows, other, agent } = recorder()
    const queue = new AiCallQueue({ limit: 1 })
    const notes = JSON.stringify({ title: 'Invented title', summary: 'The agent changed the code.' })
    const provider = fakeModel('hang', { text: notes, usage: usage(4, 2) })
    const reader = jobReader()
    const run = runSessionNotes({
      reader,
      telemetry: reader,
      agent: { ...reader, insert: agent.insert },
      features: async () => ({
        ...NO_FEATURE_MODELS,
        [AiFeature.SessionNotes]: { provider: 'invented', model: modelId },
      }),
      model: async () => ({ id: modelId, adapter: provider.adapter, provider: 'invented' }),
      log: { warn: vi.fn() },
      calls: queue,
    })
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1))
    const [first] = queue.live()
    expect(first?.subject_id).toBe('session-stop')
    expect(queue.stop({ callIds: [first?.call_id ?? ''] })).toBe(1)
    return {
      tried: await run,
      rows,
      notes: other.filter((entry) => entry.table === AiTable.Notes),
      requests: provider.requests,
    }
  }

  it('a stopped title item writes no attempt note', async () => {
    const { rows, notes } = await stoppedTitleRun()
    expect(notes.filter((note) => note.row.session_id === 'session-stop')).toEqual([])
    expect(rows.find((row) => row.subject_id === 'session-stop')).toMatchObject({
      status: AiCallStatus.Stopped,
      trigger: AiCallTrigger.Job,
    })
  })

  it('a stop does not stop the provider for the job run', async () => {
    const { tried, rows, notes, requests } = await stoppedTitleRun()
    expect(requests).toHaveLength(2)
    expect(tried).toBe(1)
    expect(notes.map((note) => [note.row.session_id, note.row.title, note.row.deleted])).toEqual([
      ['session-next', 'Invented title', 0],
    ])
    expect(rows.find((row) => row.subject_id === 'session-next')).toMatchObject({
      status: AiCallStatus.Done,
      total_tokens: 6,
    })
  })

  it('a stopped hook item writes no ai.hook_analyses row and keeps the old analysis', async () => {
    const version = 'a'.repeat(64)
    const stored = {
      version_id: version,
      status: 'done',
      model: 'old-model',
      effect: 'The old analysis.',
      updated_at: '2026-11-28T11:59:00.000Z',
      deleted: 0,
    }
    const { rows, other, agent } = recorder()
    const client: ClickHouseClient = {
      query: vi.fn(async (sql: string) => {
        const rows = sql.includes(AiTable.HookAnalyses)
          ? [stored]
          : sql.includes('AS hook_key FROM idb.hooks')
            ? [{ version_id: version, hook_key: 'key-a' }]
            : sql.includes("JSONExtractString(handler, 'if')")
              ? []
              : sql.includes('FROM idb.hooks FINAL')
                ? [
                    {
                      agent: 'claude-code',
                      event: 'PostToolUse',
                      matcher: '',
                      handler: '{}',
                      command: 'true',
                      script_status: 'missing',
                      script_bytes: 0,
                      script_text: '',
                    },
                  ]
                : []
        return { columns: [], rows, rowCount: rows.length, elapsedMs: 1 }
      }),
      command: vi.fn(),
      insert: agent.insert,
    }
    const queue = new AiCallQueue()
    const runModel = vi.fn(
      (_adapter: AnyTextAdapter, _facts: unknown, _id: string, controller: AbortController) =>
        new Promise<never>((_resolve, reject) =>
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }),
        ),
    )
    const result = analyzeHookVersions(
      { versionIds: [version], force: true },
      {
        reader: client,
        telemetry: client,
        agent: client,
        model: async () => ({ id: 'model-a', adapter: {} as AnyTextAdapter }),
        runModel,
        log: { warn: vi.fn() },
        calls: queue,
      },
    )
    await vi.waitFor(() => expect(runModel).toHaveBeenCalledTimes(1))
    expect(queue.stop()).toBe(1)
    await expect(result).rejects.toMatchObject({ status: HttpStatus.Conflict, message: AI_CALL_STOPPED })
    expect(other).toEqual([])
    expect(rows).toMatchObject([
      { status: AiCallStatus.Stopped, subject_kind: AiCallSubject.Hook, subject_id: 'key-a' },
    ])
  })
})

describe('the AI call routes', () => {
  const route = (
    pathname: string,
    method: string,
    owner: boolean,
    queue: AiCallQueue,
    store = new FakeDatabase().store,
    body: unknown = undefined,
    url = pathname,
  ) =>
    invokeHandler(async (req: IncomingMessage, res) => {
      Object.assign(req, { explorerAccountId: owner ? 'owner-1' : 'member-1', explorerInstallOwner: owner })
      expect(await handleAiCalls(req, res, { pathname, method, body }, store, queue)).toBe(true)
    }, url)

  it('answer 403 with a plain text to an account that is not an owner', async () => {
    for (const path of Object.values(AiCallPath))
      await expect(route(path, HttpMethod.Get, false, new AiCallQueue())).rejects.toMatchObject({
        status: HttpStatus.Forbidden,
        message: AI_CALLS_OWNER_ONLY,
      })
  })

  it('stop a batch, then every item, with POST only', async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue()
    const items = Promise.allSettled([
      queue.run(request(agent, { batchId: 'batch-a' }), untilAborted),
      queue.run(request(agent), untilAborted),
    ])
    await expect(route(AiCallPath.Stop, HttpMethod.Get, true, queue)).rejects.toMatchObject({
      status: HttpStatus.MethodNotAllowed,
    })
    const stop = async (body: unknown) =>
      JSON.parse((await route(AiCallPath.Stop, HttpMethod.Post, true, queue, undefined, body)).text)
    expect(await stop({ batchId: 'batch-a' })).toEqual({ stopped: 1 })
    expect(await stop({})).toEqual({ stopped: 1 })
    expect((await items).map((item) => item.status === 'rejected' && item.reason.status)).toEqual([
      HttpStatus.Conflict,
      HttpStatus.Conflict,
    ])
  })

  it('list the live items with the hidden-project rule', async () => {
    const { agent } = recorder()
    const queue = new AiCallQueue({ limit: 1 })
    const blockers = gate()
    const subjects = [
      { kind: AiCallSubject.Session, id: 'session-shown', project: 'invented-shop' },
      { kind: AiCallSubject.Session, id: 'session-hidden', project: '' },
      { kind: AiCallSubject.Project, id: 'invented-lab' },
      { kind: AiCallSubject.Hook, id: 'version-1' },
    ]
    const items = subjects.map((subject) => queue.run(request(agent, { subject }), () => blockers.opened))
    const db = new FakeDatabase()
    db.results.set('FROM ai.projects FINAL WHERE hidden = 1', {
      columns: [],
      rows: [{ project: 'invented-lab' }],
      rowCount: 1,
      elapsedMs: 1,
    })
    db.results.set('idb.hidden_sessions', {
      columns: [],
      rows: [{ session_id: 'session-hidden' }],
      rowCount: 1,
      elapsedMs: 1,
    })
    const live = aiCallLiveListSchema.parse(
      JSON.parse((await route(AiCallPath.Live, HttpMethod.Get, true, queue, db.store)).text),
    )
    expect(live.calls.map((item: AiCallLive) => [item.subject_id, item.state, item.position])).toEqual([
      ['session-shown', AiCallState.Running, null],
      ['version-1', AiCallState.Waiting, 3],
    ])
    blockers.open()
    await Promise.all(items)
  })

  it('show every live item when no project is hidden, with no session read', async () => {
    const reader = {
      query: vi.fn(async () => ({ columns: [], rows: [], rowCount: 0, elapsedMs: 1 })),
      command: vi.fn(),
      insert: vi.fn(),
    }
    const items = [{ call_id: 'c', subject_kind: AiCallSubject.Session, subject_id: 's', project: '' }] as AiCallLive[]
    expect(await visibleLiveCalls(items, reader, reader)).toEqual(items)
    expect(reader.query).toHaveBeenCalledTimes(1)
  })

  it('give an empty history before migrate makes ai.calls', async () => {
    const db = new FakeDatabase()
    db.query.mockImplementation(async () => {
      throw new ClickHouseError('Unknown table.', 404, undefined, 60)
    })
    expect(
      aiCallHistorySchema.parse(
        JSON.parse((await route(AiCallPath.History, HttpMethod.Get, true, new AiCallQueue(), db.store)).text),
      ),
    ).toEqual({ calls: [], next: null })
  })
})

/**
 * The call log on a real ClickHouse.
 * - Set IDB_TEST_CLICKHOUSE_URL to a throwaway server with the schema of \`scripts/stack.py migrate\`. Never use an install.
 */
const TEST_URL = process.env.IDB_TEST_CLICKHOUSE_URL
describe.skipIf(!TEST_URL)('the call log on ClickHouse', () => {
  const run = randomUUID().slice(0, 8)
  const project = `m1-${run}`
  let admin: ClickHouseClient

  beforeAll(async () => {
    const url = new URL(TEST_URL ?? '')
    admin = createClickHouseClient({
      url: `${url.protocol}//${url.host}/`,
      user: url.searchParams.get('user') || 'default',
      password: url.searchParams.get('password') ?? '',
    })
  })

  it('stores the row of the queue and reads it back with the history schema', async () => {
    const queue = new AiCallQueue()
    const { adapter } = fakeModel(answer)
    const subject = { kind: AiCallSubject.Session, id: `session-${run}`, project }
    await queue.run(request(admin, { subject, provider: 'invented', model: modelId }), (call) =>
      structured(adapter, call),
    )
    await expect(
      queue.run(request(admin, { subject: { ...subject, id: `session-${run}-2` } }), async () => {
        throw new Error('An invented failure.')
      }),
    ).rejects.toThrow('An invented failure.')
    const history = await readCallHistory(admin, { feature: '', status: '', project, before: '' })
    expect(history.next).toBeNull()
    expect(history.calls.map((call) => [call.subject_id, call.status, call.total_tokens, call.cost])).toEqual([
      [`session-${run}-2`, AiCallStatus.Failed, null, null],
      [`session-${run}`, AiCallStatus.Done, 5, null],
    ])
    const failed = await readCallHistory(admin, {
      feature: AiFeature.SessionNotes,
      status: AiCallStatus.Failed,
      project,
      before: '',
    })
    expect(failed.calls.map((call) => call.error)).toEqual(['The model call failed.'])
  })

  it(`pages the history by ${AI_CALL_PAGE} rows, newest first`, async () => {
    const pageProject = `${project}-pages`
    const base = Date.parse('2026-12-01T10:00:00.000Z')
    const rows = Array.from({ length: AI_CALL_PAGE + 5 }, (_, index) => {
      const at = new Date(base + Math.floor(index / 2) * 1000).toISOString()
      return {
        call_id: `call-${String(index).padStart(3, '0')}`,
        feature: AiFeature.SessionNotes,
        trigger: AiCallTrigger.Job,
        status: AiCallStatus.Done,
        provider: 'invented',
        model: modelId,
        subject_kind: AiCallSubject.Project,
        subject_id: pageProject,
        project: pageProject,
        account: '',
        queued_at: at,
        started_at: at,
        finished_at: at,
        prompt_tokens: null,
        completion_tokens: null,
        total_tokens: null,
        cost: null,
        error_code: '',
        error: '',
      }
    })
    await admin.insert(AiTable.Calls, rows)
    const first = await readCallHistory(admin, { feature: '', status: '', project: pageProject, before: '' })
    expect(first.calls).toHaveLength(AI_CALL_PAGE)
    expect(first.next).not.toBeNull()
    const second = await readCallHistory(admin, {
      feature: '',
      status: '',
      project: pageProject,
      before: first.next ?? '',
    })
    expect(second.next).toBeNull()
    const ids = [...first.calls, ...second.calls].map((call) => call.call_id)
    expect(ids).toEqual(rows.map((row) => row.call_id).reverse())
  })
})
