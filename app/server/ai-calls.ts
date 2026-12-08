/**
 * The AI call queue and the call log (spec ai-feature-followups M1).
 * - {@link AiCallQueue.run}: the work item waits for one of {@link AI_CALLS_AT_ONCE} slots. `user` items go before `batch` and `job` items.
 * - {@link AiCallQueue.track}: Ask and the Test button. The work runs at once and uses no slot.
 * - Each item writes one `ai.calls` row as `agent` when it ends. An item with no model call and no error writes no row.
 * <agent>
 * - One queue for each server process: {@link aiCalls}. The explorer loads one server bundle, so Ask, the AI jobs, the hook routes and the summary route share it. Tests give their own queue (`calls` in the deps).
 * - A work item never calls the queue again: it would wait for its own slot.
 * - `ai.calls.error` holds app text only ({@link callError}). An adapter message can hold model text.
 * - A stopped item must write no result: the work calls `throwIfStopped()` before each write.
 * </agent>
 * @packageDocumentation
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { type ChatMiddleware, RUN_CANCEL_REASON, type UsageInfo } from '@tanstack/ai'
import {
  AI_CALL_PAGE,
  AI_CALL_STOPPED,
  AI_CALLS_OWNER_ONLY,
  AiCallPath,
  type AiCallHistory,
  type AiCallHistoryQuery,
  aiCallHistoryQuerySchema,
  type AiCallLive,
  aiCallRowSchema,
  AiCallState,
  AiCallStatus,
  aiCallStopRequestSchema,
  type AiCallStopRequest,
  AiCallSubject,
  AiCallTrigger,
  type AiWorkKind,
} from '../shared/ai-calls'
import type { AiFeature } from '../shared/providers'
import { accountId, isInstallOwner } from './account'
import { type ClickHouseClient, ClickHouseError, QuerySettings, type QueryRow } from './clickhouse'
import { AiTable, HttpMethod, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'
import { arrayParam } from './session-delete'
import type { AiStore } from './store'

/** Work items that run at the same time in this server process. Ask and Test items do not count. */
export const AI_CALLS_AT_ONCE = 2

/** The `error` text of a reply that does not parse or does not fit the output schema. */
export const FORMAT_ERROR = 'The reply did not match the required format.'

/** The structured output codes of `@tanstack/ai` (`activities/chat/index.js`). */
export const FORMAT_CODES = new Set([
  'structured-output-parse-failed',
  'structured-output-validation-failed',
  'structured-output-missing-result',
])

/** The 32-bit limit of the token columns. */
const UINT32_MAX = 4_294_967_295

/** One request for a work item. */
export interface AiCallRequest {
  feature: AiFeature
  trigger: AiCallTrigger
  /** The `project` of a session subject is the project of the session. A project subject uses its `id` when `project` is not set. */
  subject: { kind: AiCallSubject; id: string; project?: string | undefined }
  /** The kind of work. With the subject, it makes the key of {@link AiCallQueue.run}. A request with no kind gets no key. */
  kind?: AiWorkKind | undefined
  account?: string | undefined
  provider?: string | undefined
  model?: string | undefined
  /** The batch of the item. {@link AiCallQueue.stop} can stop a whole batch. */
  batchId?: string | undefined
  /** The time limit. The timer starts when the item starts to run, not when it joins the queue. */
  timeoutMs?: number | undefined
  /** Writes the `ai.calls` row: the `agent` user. */
  agent: Pick<ClickHouseClient, 'insert'>
  /** The controller of the item. Ask gives the controller of its run (`reserveRun`). Else the queue makes one. */
  abortController?: AbortController | undefined
  /** Gets the failure of a row write. Default: the log of the queue. */
  log?: Pick<Console, 'warn'> | undefined
}

/** What the work of an item gets from the queue. */
export interface AiCall {
  readonly id: string
  /** Give it to `chat()`. A stop and the time limit abort it. */
  readonly abortController: AbortController
  /** Give it to `chat()`. It adds up the usage of each model request and records the end of the call. */
  readonly middleware: ChatMiddleware
  /** True after a stop. */
  readonly stopped: boolean
  /** True after the time limit aborted the item. */
  readonly timedOut: boolean
  /** Sets the provider and the model of the row when the work finds them. */
  setModel(provider: string, model: string): void
  /** Records a failure that the work handles itself, so that the row gets `failed`. The first failure stays. */
  fail(error: unknown): void
  /** Throws {@link AiCallStopped} after a stop. Call it before each write of a result. */
  throwIfStopped(): void
}

/** The error of a stopped item: HTTP 409 with {@link AI_CALL_STOPPED}. */
export class AiCallStopped extends RequestError {
  constructor() {
    super(AI_CALL_STOPPED, HttpStatus.Conflict)
  }
}

export const isStoppedCall = (error: unknown): error is AiCallStopped => error instanceof AiCallStopped

function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const code = 'code' in error && error.code !== undefined && error.code !== null && error.code !== '' ? error.code : ''
  if (code !== '') return String(code).slice(0, 80)
  return 'status' in error && typeof error.status === 'number' ? String(error.status) : ''
}

/**
 * The `error_code` and the `error` text of a failure. The text never holds the message of an adapter error, because it can hold model text.
 * - A {@link RequestError} keeps its message: it is text of this app.
 */
export function callError(error: unknown): { code: string; text: string } {
  if (error instanceof RequestError) return { code: String(error.status), text: error.message }
  const code = codeOf(error)
  if (FORMAT_CODES.has(code)) return { code, text: FORMAT_ERROR }
  if (code === 'max_tokens') return { code, text: 'The reply reached the output token limit.' }
  if (/^\d{3}$/.test(code)) return { code, text: `The provider answered with HTTP status ${code}.` }
  if (code) return { code, text: `The model call failed with the error code ${code}.` }
  return { code: '', text: 'The model call failed.' }
}

const iso = (ms: number): string => new Date(ms).toISOString()
const tokens = (value: number): number => Math.min(UINT32_MAX, Math.max(0, Math.round(value)))

/** One waiting, running or finished item. */
class CallItem implements AiCall {
  stopped = false
  timedOut = false
  state: AiCallState = AiCallState.Waiting
  startedAt: number | undefined
  provider: string
  model: string
  readonly abortController: AbortController
  readonly middleware: ChatMiddleware
  /** Starts the work. The queue sets it for a waiting item. */
  begin: (() => void) | undefined
  /** Rejects the caller of a waiting item that a stop removes. */
  reject: ((error: unknown) => void) | undefined
  private usage = { prompt: 0, completion: 0, total: 0, cost: 0, reported: false, costReported: false }
  private modelCalled = false
  private finished = false
  private aborted = false
  private failure: { error: unknown } | undefined

  constructor(
    readonly id: string,
    readonly request: AiCallRequest,
    readonly key: string | undefined,
    readonly queuedAt: number,
  ) {
    this.provider = request.provider ?? ''
    this.model = request.model ?? ''
    this.abortController = request.abortController ?? new AbortController()
    this.middleware = {
      name: 'ai-call-recorder',
      onStart: () => {
        this.modelCalled = true
      },
      onUsage: (_ctx, usage) => this.addUsage(usage),
      onFinish: (_ctx, info) => {
        this.modelCalled = true
        this.finished = true
        if (!this.usage.reported && info.usage) this.addUsage(info.usage)
      },
      onAbort: () => {
        this.modelCalled = true
        this.aborted = true
      },
      onError: (_ctx, info) => {
        this.modelCalled = true
        this.fail(info.error)
      },
    }
  }

  setModel(provider: string, model: string): void {
    this.provider = provider
    this.model = model
  }

  fail(error: unknown): void {
    this.failure ??= { error }
  }

  throwIfStopped(): void {
    if (this.stopped) throw new AiCallStopped()
  }

  stop(): void {
    this.stopped = true
    this.abortController.abort(RUN_CANCEL_REASON)
  }

  timeOut(): void {
    if (this.stopped) return
    this.timedOut = true
    this.abortController.abort(new DOMException('The AI call ran longer than its time limit.', 'TimeoutError'))
  }

  private addUsage(usage: UsageInfo): void {
    this.modelCalled = true
    this.usage.reported = true
    this.usage.prompt += usage.promptTokens ?? 0
    this.usage.completion += usage.completionTokens ?? 0
    this.usage.total += usage.totalTokens ?? 0
    if (typeof usage.cost === 'number') {
      this.usage.cost += usage.cost
      this.usage.costReported = true
    }
  }

  /**
   * The status of the row, or `null` for no row: no model call and no error.
   * - Order: a stop, the time limit, a stop of the Ask run itself, a failure, a finished call, another abort.
   * - A timer that fires after the model call finished does not change a clean result.
   */
  outcome(thrown: { error: unknown } | undefined): { status: AiCallStatus; error?: unknown } | null {
    if (this.stopped) return { status: AiCallStatus.Stopped }
    const clean = this.finished && !this.failure && !thrown
    if (this.timedOut && !clean) return { status: AiCallStatus.Timeout }
    const signal = this.abortController.signal
    if (signal.aborted && signal.reason === RUN_CANCEL_REASON && !clean) return { status: AiCallStatus.Stopped }
    const failure = this.failure ?? thrown
    if (failure) return { status: AiCallStatus.Failed, error: failure.error }
    if (this.finished) return { status: AiCallStatus.Done }
    if (this.aborted || signal.aborted) return { status: AiCallStatus.Failed, error: signal.reason }
    if (this.modelCalled) return { status: AiCallStatus.Done }
    return null
  }

  row(outcome: { status: AiCallStatus; error?: unknown }, finishedAt: number): QueryRow {
    const { subject } = this.request
    const failure =
      outcome.status === AiCallStatus.Failed
        ? callError(outcome.error)
        : outcome.status === AiCallStatus.Timeout
          ? {
              code: 'timeout',
              text: `The AI call ran longer than its time limit (${Math.round((this.request.timeoutMs ?? 0) / 1000)} s).`,
            }
          : { code: '', text: '' }
    const reported = this.usage.reported
    return {
      call_id: this.id,
      feature: this.request.feature,
      trigger: this.request.trigger,
      status: outcome.status,
      provider: this.provider,
      model: this.model,
      subject_kind: subject.kind,
      subject_id: subject.id,
      project: projectOf(subject),
      account: this.request.account ?? '',
      queued_at: iso(this.queuedAt),
      started_at: iso(this.startedAt ?? finishedAt),
      finished_at: iso(finishedAt),
      prompt_tokens: reported ? tokens(this.usage.prompt) : null,
      completion_tokens: reported ? tokens(this.usage.completion) : null,
      total_tokens: reported ? tokens(this.usage.total) : null,
      cost: this.usage.costReported ? this.usage.cost : null,
      error_code: failure.code.slice(0, 80),
      error: failure.text.slice(0, 500),
    }
  }

  live(position: number | null): AiCallLive {
    const { subject } = this.request
    return {
      call_id: this.id,
      state: this.state,
      position,
      feature: this.request.feature,
      trigger: this.request.trigger,
      subject_kind: subject.kind,
      subject_id: subject.id,
      project: projectOf(subject),
      provider: this.provider,
      model: this.model,
      batch_id: this.request.batchId ?? '',
      queued_at: iso(this.queuedAt),
      started_at: this.startedAt === undefined ? null : iso(this.startedAt),
    }
  }
}

/** The `project` column of a subject (spec M1 item 1). */
function projectOf(subject: AiCallRequest['subject']): string {
  if (subject.kind === AiCallSubject.Session) return subject.project ?? ''
  if (subject.kind === AiCallSubject.Project) return subject.project ?? subject.id
  return ''
}

/** The call queue of one server process. Use {@link aiCalls}, except in tests. */
export class AiCallQueue {
  private readonly waitingUser: CallItem[] = []
  private readonly waitingLater: CallItem[] = []
  private readonly running = new Set<CallItem>()
  private readonly tracked = new Set<CallItem>()
  private readonly byKey = new Map<string, { item: CallItem; result: Promise<unknown> }>()
  private readonly limit: number
  private readonly now: () => number
  private readonly log: Pick<Console, 'warn'>

  constructor(options: { limit?: number; now?: () => number; log?: Pick<Console, 'warn'> } = {}) {
    this.limit = options.limit ?? AI_CALLS_AT_ONCE
    this.now = options.now ?? Date.now
    this.log = options.log ?? console
  }

  /**
   * Runs `work` when a slot is free, and gives its result.
   * - A request with the key of a waiting or running item gets the result of that item.
   * - A `user` request that joins a waiting `batch` or `job` item moves that item to the end of the `user` group, so a click does not wait behind a batch.
   * - A stop rejects with {@link AiCallStopped}.
   */
  run<T>(request: AiCallRequest, work: (call: AiCall) => Promise<T>): Promise<T> {
    const key = request.kind && JSON.stringify([request.kind, request.subject.kind, request.subject.id])
    const same = key ? this.byKey.get(key) : undefined
    if (same) {
      if (request.trigger === AiCallTrigger.User) this.promote(same.item)
      return same.result as Promise<T>
    }
    const item = new CallItem(randomUUID(), request, key, this.now())
    const result = new Promise<T>((resolve, reject) => {
      item.begin = () => void this.execute(item, work).then(resolve, reject)
      item.reject = reject
    })
    if (key) this.byKey.set(key, { item, result })
    ;(request.trigger === AiCallTrigger.User ? this.waitingUser : this.waitingLater).push(item)
    this.next()
    return result
  }

  /** Runs `work` at once, with no slot and no key, and records it like a queued item. For Ask and the Test button. */
  track<T>(request: AiCallRequest, work: (call: AiCall) => Promise<T>): Promise<T> {
    const item = new CallItem(randomUUID(), request, undefined, this.now())
    this.tracked.add(item)
    return this.execute(item, work)
  }

  /**
   * Stops the items that match. Returns their number.
   * - With no `callIds` and no `batchId`: every waiting and running item.
   * - A waiting item leaves the queue and makes no model call. A running item aborts its controller.
   */
  stop(target: AiCallStopRequest = {}): number {
    const ids = target.callIds && new Set(target.callIds)
    const matches = (item: CallItem) =>
      !item.stopped && (!ids || ids.has(item.id)) && (!target.batchId || item.request.batchId === target.batchId)
    let stopped = 0
    for (const list of [this.waitingUser, this.waitingLater])
      for (const item of list.filter(matches)) {
        list.splice(list.indexOf(item), 1)
        item.stop()
        this.forget(item)
        stopped += 1
        void this.record(item, undefined).then(() => item.reject?.(new AiCallStopped()))
      }
    for (const item of [...this.running, ...this.tracked].filter(matches)) {
      item.stop()
      this.forget(item)
      stopped += 1
    }
    return stopped
  }

  /** The running items, oldest first, then the waiting items in queue order. A stopped item is not in the list. */
  live(): AiCallLive[] {
    const running = [...this.tracked, ...this.running]
      .filter((item) => !item.stopped)
      .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
      .map((item) => item.live(null))
    const waiting = [...this.waitingUser, ...this.waitingLater].map((item, index) => item.live(index + 1))
    return [...running, ...waiting]
  }

  private next(): void {
    while (this.running.size < this.limit) {
      const item = this.waitingUser.shift() ?? this.waitingLater.shift()
      if (!item) return
      this.running.add(item)
      item.begin?.()
    }
  }

  private promote(item: CallItem): void {
    const index = this.waitingLater.indexOf(item)
    if (index < 0) return
    this.waitingLater.splice(index, 1)
    this.waitingUser.push(item)
  }

  private forget(item: CallItem): void {
    if (item.key && this.byKey.get(item.key)?.item === item) this.byKey.delete(item.key)
  }

  private async execute<T>(item: CallItem, work: (call: AiCall) => Promise<T>): Promise<T> {
    item.state = AiCallState.Running
    item.startedAt = this.now()
    const timer = item.request.timeoutMs ? setTimeout(() => item.timeOut(), item.request.timeoutMs) : undefined
    let thrown: { error: unknown } | undefined
    let result: T | undefined
    try {
      result = await work(item)
    } catch (error) {
      thrown = { error }
    } finally {
      clearTimeout(timer)
    }
    this.running.delete(item)
    this.tracked.delete(item)
    this.forget(item)
    this.next()
    await this.record(item, thrown)
    if (item.stopped) throw new AiCallStopped()
    if (thrown) throw thrown.error
    return result as T
  }

  /** Inserts the row of an item that ended. A failed insert goes to the log and does not fail the item. */
  private async record(item: CallItem, thrown: { error: unknown } | undefined): Promise<void> {
    const outcome = item.outcome(thrown)
    if (!outcome) return
    try {
      await item.request.agent.insert(AiTable.Calls, [item.row(outcome, this.now())])
    } catch (error) {
      ;(item.request.log ?? this.log).warn('AI calls: the call row was not written.', item.id, codeOf(error))
    }
  }
}

/** The call queue of this server process. */
export const aiCalls = new AiCallQueue()

/** ClickHouse `UNKNOWN_TABLE`: `ai.calls` does not exist before `migrate` applies `102-ai-calls.sql`. */
const UNKNOWN_TABLE = 60

const HISTORY_SQL = `SELECT call_id, feature, trigger, status, provider, model, subject_kind, subject_id, project, account,
  queued_at, started_at, finished_at, prompt_tokens, completion_tokens, total_tokens, cost, error_code, error
FROM ${AiTable.Calls}
WHERE ({feature:String} = '' OR feature = {feature:String})
  AND ({status:String} = '' OR status = {status:String})
  AND ({project:String} = '' OR project = {project:String})
  AND ({beforeAt:String} = ''
    OR (started_at, call_id) < (parseDateTime64BestEffortOrZero({beforeAt:String}, 3, 'UTC'), {beforeId:String}))
ORDER BY started_at DESC, call_id DESC
LIMIT ${AI_CALL_PAGE + 1}`

/**
 * One page of the call log, newest first. Read as `reader`, so the row filters remove the rows of hidden projects and hidden sessions.
 * - The cursor is `<started_at>|<call_id>` of the last row.
 */
export async function readCallHistory(reader: ClickHouseClient, query: AiCallHistoryQuery): Promise<AiCallHistory> {
  const split = query.before.indexOf('|')
  const params = {
    feature: query.feature,
    status: query.status,
    project: query.project,
    beforeAt: split > 0 ? query.before.slice(0, split) : '',
    beforeId: split > 0 ? query.before.slice(split + 1) : '',
  }
  let rows: QueryRow[]
  try {
    rows = (await reader.query(HISTORY_SQL, { params, settings: QuerySettings.State })).rows
  } catch (error) {
    if (error instanceof ClickHouseError && error.code === UNKNOWN_TABLE) return { calls: [], next: null }
    throw error
  }
  const calls = rows.slice(0, AI_CALL_PAGE).map((row) => aiCallRowSchema.parse(row))
  const last = calls.at(-1)
  return { calls, next: rows.length > AI_CALL_PAGE && last ? `${last.started_at}|${last.call_id}` : null }
}

/**
 * The items of {@link AiCallQueue.live} that `reader` may see: the rule of the `ai.calls` row filter.
 * - A session subject of a hidden session, or of a hidden project, is not in the list. A project subject of a hidden project is not in the list.
 */
export async function visibleLiveCalls(
  items: AiCallLive[],
  reader: ClickHouseClient,
  telemetry: ClickHouseClient,
): Promise<AiCallLive[]> {
  if (!items.length) return items
  const hiddenProjects = new Set(
    (
      await reader.query(`SELECT project FROM ${AiTable.Projects} FINAL WHERE hidden = 1 AND deleted = 0`, {
        settings: QuerySettings.State,
      })
    ).rows.map((row) => String(row.project)),
  )
  const sessions = items.filter((item) => item.subject_kind === AiCallSubject.Session).map((item) => item.subject_id)
  const hiddenSessions = new Set(
    sessions.length && hiddenProjects.size
      ? (
          await telemetry.query('SELECT session_id FROM idb.hidden_sessions WHERE session_id IN {ids:Array(String)}', {
            params: { ids: arrayParam(sessions) },
            settings: QuerySettings.State,
          })
        ).rows.map((row) => String(row.session_id))
      : [],
  )
  return items.filter(
    (item) =>
      !(item.project && hiddenProjects.has(item.project)) &&
      !(item.subject_kind === AiCallSubject.Session && hiddenSessions.has(item.subject_id)),
  )
}

/**
 * Routes `GET` {@link AiCallPath.History}, `GET` {@link AiCallPath.Live} and `POST` {@link AiCallPath.Stop}. Returns false for another path.
 * - Each route needs an owner account. Another account gets 403 with {@link AI_CALLS_OWNER_ONLY}.
 * - The explorer checks that each `POST` is same-origin (`explorer/lib/app.mjs`).
 */
export async function handleAiCalls(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown },
  store: Pick<AiStore, 'clients' | 'telemetryReader'>,
  queue: AiCallQueue = aiCalls,
): Promise<boolean> {
  if (ctx.pathname !== AiCallPath.History && ctx.pathname !== AiCallPath.Live && ctx.pathname !== AiCallPath.Stop)
    return false
  accountId(req)
  if (!isInstallOwner(req)) throw new RequestError(AI_CALLS_OWNER_ONLY, HttpStatus.Forbidden)
  if (ctx.pathname === AiCallPath.Stop) {
    if (ctx.method !== HttpMethod.Post)
      throw new RequestError('Use POST to stop AI calls.', HttpStatus.MethodNotAllowed)
    jsonResponse(res, { stopped: queue.stop(aiCallStopRequestSchema.parse(ctx.body ?? {})) })
    return true
  }
  if (ctx.method !== HttpMethod.Get) throw new RequestError('Use GET for AI calls.', HttpStatus.MethodNotAllowed)
  if (ctx.pathname === AiCallPath.Live) {
    jsonResponse(res, {
      calls: await visibleLiveCalls(queue.live(), store.clients.reader, store.telemetryReader),
    })
    return true
  }
  const search = new URL(req.url ?? ctx.pathname, 'http://localhost').searchParams
  jsonResponse(
    res,
    await readCallHistory(store.clients.reader, aiCallHistoryQuerySchema.parse(Object.fromEntries(search))),
  )
  return true
}
