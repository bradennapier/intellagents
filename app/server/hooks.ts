/**
 * The hook analysis routes (spec hook-inventory, spec ai-feature-followups M3): the install-wide script text setting, and one model analysis per hook key.
 * - Only signed-in accounts reach these paths: they are not machine routes, and PUT and POST must be same-origin (`explorer/lib/app.mjs`).
 * - Only an owner account can change the script text setting and start an analysis (spec owner-hook-script-text, {@link isInstallOwner}).
 * - No analysis runs without a click: no job and no page view starts one.
 * @packageDocumentation
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { chat, type AnyTextAdapter, type ChatMiddleware } from '@tanstack/ai'
import {
  type AnalyzeAllResponse,
  analyzeRequestSchema,
  type AnalyzeResponse,
  finishAnalysis,
  HOOK_ANALYZE_ALL_PATH,
  HOOK_ANALYZE_PATH,
  HOOK_PENDING_PATH,
  HOOK_SETTINGS_PATH,
  type HookAnalysis,
  HookAnalysisError,
  type HookAnalysisOutput,
  hookAnalysisOutputSchema,
  hookAnalysisRequest,
  HookAnalysisStatus,
  type HookFacts,
  HookSetting,
  hookSettingsSchema,
  PENDING_LIST_MAX,
  type PendingHook,
  runRuleOf,
  ScriptStatus,
} from '../shared/hook-analysis'
import { AiCallSubject, AiCallTrigger, AiWorkKind } from '../shared/ai-calls'
import { AiFeature } from '../shared/providers'
import { accountId, isInstallOwner } from './account'
import { type AiCall, type AiCallQueue, aiCalls, isStoppedCall } from './ai-calls'
import { QuerySettings, type ClickHouseClient, type QueryRow } from './clickhouse'
import { AiTable, HttpMethod, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'
import { arrayParam } from './session-delete'
import { nextTimestamp } from './store'

/** The time limit of one analysis work item. It aborts the model call, so the item frees its slot of the call queue. */
export const HOOK_MODEL_TIMEOUT_MS = 120_000
/** A failed analysis runs again on a view after this time, with no `force`. */
export const FAILED_RETRY_MS = 60 * 60 * 1000

/** The 403 message of the analyze routes for an account that is not an owner. */
export const HOOK_OWNER_ONLY = 'Only an owner can start a hook analysis.'
/** The 403 message of the pending route for an account that is not an owner. */
export const HOOK_PENDING_OWNER_ONLY = 'Only an owner can list the hooks with no analysis.'
/** The 403 message of an analyze request for a hook version with no active source that `reader` can see, for example a hook of a hidden project only. */
export const HOOK_NOT_VISIBLE = 'This hook has no active source that you can see.'

/**
 * The hook key of an `idb.hooks` row (`stack/sql/103-hook-keys.sql`). The matcher and the `if` rule are not in it.
 * <agent>`queries/hook_inventory.sql` uses the same call. Change both together.</agent>
 */
export const HOOK_KEY_SQL = `idb_hook_key(agent, event, command, JSONExtractRaw(handler, 'args'), script_status, script_sha256)`

/** The hook versions with an active source that `reader` can see. Read as `reader`, so the row filter of hidden projects applies. */
const VISIBLE_VERSIONS_SQL = 'SELECT version_id FROM idb.hook_sources FINAL WHERE active = 1'

/** The model of one analyze request: its catalog id and its adapter. */
export interface HookModel {
  id: string
  adapter: AnyTextAdapter
  /** The provider ID of the model, for the `ai.calls` row. */
  provider?: string | undefined
}

/** What the analysis needs from the server. Tests replace each part. */
export interface HookAnalysisDeps {
  /** Reads `ai.*` as `reader`. */
  reader: ClickHouseClient
  /** Reads `idb.*` (the telemetry database) as `reader`. */
  telemetry: ClickHouseClient
  /** Writes `ai.*` as `agent`. */
  agent: ClickHouseClient
  /**
   * Called once per request, before any database read. It uses the model of the AI feature "Hook analysis".
   * - It throws 409 when that feature has no model, and the Ask errors (503 not connected, 502, 400).
   */
  model: () => Promise<HookModel>
  /** One structured model call. Default: {@link runHookModel}. */
  runModel?: (
    adapter: AnyTextAdapter,
    facts: HookFacts,
    hookKey: string,
    signal: AbortController,
    middleware?: ChatMiddleware[],
  ) => Promise<HookAnalysisOutput>
  log: Pick<Console, 'warn'>
  now?: () => number
  /** The call queue. Default: {@link aiCalls}. */
  calls?: AiCallQueue | undefined
}

/**
 * One analysis call: no tools, so one model request with the output schema.
 * - `promptCache: 'none'`: a one-time call must not pay the cache-write premium.
 * - `debug: false`: with no `debug` option, TanStack AI logs each error to the console itself, and the adapters put up to
 *   200 characters of model text in that error.
 */
export async function runHookModel(
  adapter: AnyTextAdapter,
  facts: HookFacts,
  hookKey: string,
  abortController: AbortController,
  middleware: ChatMiddleware[] = [],
): Promise<HookAnalysisOutput> {
  const request = hookAnalysisRequest(facts)
  return chat({
    adapter,
    threadId: `hook-analysis-${hookKey}`,
    systemPrompts: request.systemPrompts,
    messages: request.messages,
    outputSchema: hookAnalysisOutputSchema,
    promptCache: 'none',
    debug: false,
    abortController,
    middleware,
  })
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const count = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0)
const maybe = (value: unknown): number | null => (value === null || value === undefined ? null : count(value))

function storedAnalysis(row: QueryRow): HookAnalysis {
  return {
    status: row.status === HookAnalysisStatus.Failed ? HookAnalysisStatus.Failed : HookAnalysisStatus.Done,
    model: text(row.model),
    sent_script: count(row.sent_script) === 1,
    executes: text(row.executes),
    effect: text(row.effect),
    purpose: text(row.purpose),
    unexpected: count(row.unexpected) === 1,
    unexpected_reason: text(row.unexpected_reason),
    unused: count(row.unused) === 1,
    unused_reason: text(row.unused_reason),
    error: text(row.error),
    updated_at: text(row.updated_at),
  }
}

export async function readSendScriptText(reader: ClickHouseClient): Promise<boolean> {
  const result = await reader.query(
    `SELECT enabled FROM ${AiTable.HookSettings} FINAL WHERE setting = {setting:String}`,
    { params: { setting: HookSetting.SendScriptText }, settings: QuerySettings.State },
  )
  return count(result.rows[0]?.enabled) === 1
}

async function readStored(reader: ClickHouseClient, ids: string[]): Promise<Map<string, HookAnalysis>> {
  const result = await reader.query(
    `SELECT * FROM ${AiTable.HookAnalyses} FINAL WHERE deleted = 0 AND has(JSONExtract({ids:String}, 'Array(String)'), version_id)`,
    { params: { ids: JSON.stringify(ids) }, settings: QuerySettings.State },
  )
  return new Map(result.rows.map((row) => [text(row.version_id), storedAnalysis(row)]))
}

/** Each version of the keys of `ids`, with its key. So the map also holds the requested versions that `idb.hooks` has. */
async function readKeyVersions(telemetry: ClickHouseClient, ids: string[]): Promise<Map<string, string>> {
  const result = await telemetry.query(
    `SELECT version_id, ${HOOK_KEY_SQL} AS hook_key FROM idb.hooks FINAL
     WHERE ${HOOK_KEY_SQL} IN (SELECT ${HOOK_KEY_SQL} FROM idb.hooks FINAL WHERE version_id IN {ids:Array(String)})`,
    { params: { ids: arrayParam(ids) }, settings: QuerySettings.State },
  )
  return new Map(result.rows.map((row) => [text(row.version_id), text(row.hook_key)]))
}

/** The requested versions with an active source that `reader` can see. */
async function visibleVersions(telemetry: ClickHouseClient, ids: string[]): Promise<Set<string>> {
  const result = await telemetry.query(
    `SELECT DISTINCT version_id FROM idb.hook_sources FINAL WHERE active = 1 AND version_id IN {ids:Array(String)}`,
    { params: { ids: arrayParam(ids) }, settings: QuerySettings.State },
  )
  return new Set(result.rows.map((row) => text(row.version_id)))
}

/**
 * Each hook key with an active source that `reader` can see and no `done` analysis, in event and command order.
 * - Read as `reader`: a hook that only hidden projects use is not in the list.
 * - `versionId` and the source fields come from one visible source of the key: the first by kind and path.
 */
export async function readPending(telemetry: ClickHouseClient): Promise<PendingHook[]> {
  const first = (column: string) =>
    `argMin(s.${column}, tuple(s.source_kind, s.source_path, s.version_id)) AS ${column}`
  const result = await telemetry.query(
    `WITH keyed AS (SELECT version_id, ${HOOK_KEY_SQL} AS hook_key FROM idb.hooks FINAL)
     SELECT k.hook_key AS hook_key, ${['version_id', 'agent', 'event', 'command', 'script_path', 'source_kind', 'source_label'].map(first).join(', ')}
     FROM (SELECT * FROM idb.hook_sources FINAL WHERE active = 1) AS s
     INNER JOIN keyed AS k ON k.version_id = s.version_id
     WHERE k.hook_key NOT IN (
       SELECT hook_key FROM keyed WHERE version_id IN
         (SELECT version_id FROM ${AiTable.HookAnalyses} FINAL WHERE deleted = 0 AND status = {done:String}))
     GROUP BY k.hook_key
     ORDER BY event, command, hook_key`,
    { params: { done: HookAnalysisStatus.Done }, settings: QuerySettings.Analytics },
  )
  return result.rows.map((row) => ({
    hookKey: text(row.hook_key),
    versionId: text(row.version_id),
    agent: text(row.agent),
    event: text(row.event),
    command: text(row.command),
    scriptPath: text(row.script_path),
    sourceKind: text(row.source_kind),
    sourceLabel: text(row.source_label),
  }))
}

/**
 * The facts of one hook key for the model, or null when `idb.hooks` has no `versionId`.
 * - Only the versions of the key with an active source that `reader` can see add trigger rules and sources. A version of a hidden project only, or with no active source, adds nothing.
 * - The handler comes from `versionId` (the version that the owner chose), with no `if` rule.
 * - The script text goes in only when `sendScriptText` is on and the status is stored.
 * - Runs: every host, the same agent and event, and the command or one of its expanded forms. No output text.
 */
export async function readFacts(
  telemetry: ClickHouseClient,
  hookKey: string,
  versionId: string,
  sendScriptText: boolean,
): Promise<HookFacts | null> {
  const hook = (
    await telemetry.query(
      `SELECT agent, event, handler, command, script_status, script_bytes, script_text FROM idb.hooks FINAL
       WHERE version_id = {version:String} LIMIT 1`,
      { params: { version: versionId }, settings: QuerySettings.State },
    )
  ).rows[0]
  if (!hook) return null
  const triggers = (
    await telemetry.query(
      `SELECT DISTINCT matcher, JSONExtractString(handler, 'if') AS if_rule FROM idb.hooks FINAL
       WHERE ${HOOK_KEY_SQL} = {key:String} AND version_id IN (${VISIBLE_VERSIONS_SQL})
       ORDER BY matcher, if_rule LIMIT 50`,
      { params: { key: hookKey }, settings: QuerySettings.State },
    )
  ).rows
  const sources = (
    await telemetry.query(
      `SELECT DISTINCT source_kind, source_label, source_path, folder, script_path, expanded_command FROM idb.hook_sources FINAL
       WHERE active = 1 AND version_id IN (SELECT version_id FROM idb.hooks FINAL WHERE ${HOOK_KEY_SQL} = {key:String})
       ORDER BY source_kind, folder, source_path LIMIT 50`,
      { params: { key: hookKey }, settings: QuerySettings.State },
    )
  ).rows
  const agent = text(hook.agent)
  const event = text(hook.event)
  const commands = [
    ...new Set([text(hook.command), ...sources.map((source) => text(source.expanded_command))].filter(Boolean)),
  ]
  const runParams = { agent, event, commands: JSON.stringify(commands) }
  const runs =
    (
      await telemetry.query(
        `SELECT count() AS recorded, countIf(is_error = 1) AS failures,
           arraySort(groupUniqArrayIf(assumeNotNull(exit_code), isNotNull(exit_code))) AS exit_codes,
           avgOrNull(duration_ms) AS avg_ms, maxOrNull(duration_ms) AS max_ms,
           if(count() = 0, '', toString(min(ts))) AS first_at, if(count() = 0, '', toString(max(ts))) AS last_at
         FROM (SELECT * FROM idb.hook_runs FINAL WHERE harness = {agent:String} AND event = {event:String}
               AND has(JSONExtract({commands:String}, 'Array(String)'), command) LIMIT 1 BY part_uid)`,
        { params: runParams, settings: QuerySettings.Analytics },
      )
    ).rows[0] ?? {}
  const commandless =
    (
      await telemetry.query(
        `SELECT count() AS runs FROM (SELECT part_uid FROM idb.hook_runs FINAL
         WHERE harness = {agent:String} AND event = {event:String} AND command = '' LIMIT 1 BY part_uid)`,
        { params: { agent, event }, settings: QuerySettings.Analytics },
      )
    ).rows[0] ?? {}
  const status = text(hook.script_status)
  const scriptTextSent = sendScriptText && status === ScriptStatus.Stored
  let handler: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(text(hook.handler))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      handler = Object.fromEntries(Object.entries(parsed).filter(([name]) => name !== 'if'))
  } catch {
    /* A handler that does not parse goes to the model as an empty object. */
  }
  return {
    agent,
    event,
    triggers: triggers.map((row) => ({ matcher: text(row.matcher), if: text(row.if_rule) })),
    handler,
    scriptTextSent,
    sources: sources.map((source) => ({
      kind: text(source.source_kind),
      label: text(source.source_label),
      path: text(source.source_path),
      folder: text(source.folder),
    })),
    script: {
      path: text(sources.find((source) => text(source.script_path))?.script_path),
      status,
      bytes: count(hook.script_bytes),
      ...(scriptTextSent && { text: text(hook.script_text) }),
    },
    runs: {
      recorded: count(runs.recorded),
      failures: count(runs.failures),
      exitCodes: Array.isArray(runs.exit_codes) ? runs.exit_codes.map(count) : [],
      avgMs: maybe(runs.avg_ms),
      maxMs: maybe(runs.max_ms),
      firstAt: text(runs.first_at) || null,
      lastAt: text(runs.last_at) || null,
      commandlessForEvent: count(commandless.runs),
    },
    runRule: runRuleOf(agent),
  }
}

/** The input of {@link startHookAnalyses}. */
export interface AnalyzeInput {
  versionIds: string[]
  force?: boolean | undefined
  /**
   * True when an owner account starts the analysis ({@link isInstallOwner}). Only then the script text setting counts.
   * - The server sets it after the strict parse of the request body, so a client cannot send it.
   */
  startedByOwner?: boolean | undefined
  /** What started the analysis. Default: `user`. */
  trigger?: AiCallTrigger | undefined
  /** The batch of {@link HOOK_ANALYZE_ALL_PATH}. A stop can end all its items. */
  batchId?: string | undefined
  /** The account of the request, for the `ai.calls` row. */
  account?: string | undefined
}

type KeyResult = Omit<AnalyzeResponse['results'][number], 'versionId'>

/**
 * Reads what the analysis needs, puts one work item for each hook key in the call queue, and returns `done`: the stored or new analysis of each requested version.
 * - Each version maps to its key ({@link HOOK_KEY_SQL}). The analysis of a key is its newest row of any version. 2 versions of one key make 1 item.
 * - Reuses a `done` row unless `force`. Reuses a `failed` row younger than {@link FAILED_RETRY_MS} unless `force` or a `batch` trigger.
 * - The new row goes to the requested version of the key.
 * - A model error writes a `failed` row with a fixed text ({@link HookAnalysisError}) and logs only the key and `error.code`.
 * - A stopped item writes no row, so the old analysis stays. `done` then rejects with `AiCallStopped` after every item ended.
 * - The items join the queue before this function returns, so `GET /api/ai/calls/live` shows them at once.
 */
export async function startHookAnalyses(
  input: AnalyzeInput,
  deps: HookAnalysisDeps,
  model?: HookModel,
): Promise<{ done: Promise<AnalyzeResponse> }> {
  const chosenModel = model ?? (await deps.model())
  const now = deps.now ?? Date.now
  const keyOf = await readKeyVersions(deps.telemetry, input.versionIds)
  const stored = await readStored(deps.reader, [...keyOf.keys()])
  const newest = new Map<string, HookAnalysis>()
  for (const [versionId, analysis] of stored) {
    const key = keyOf.get(versionId) ?? ''
    const old = newest.get(key)
    if (!old || Date.parse(analysis.updated_at) > Date.parse(old.updated_at)) newest.set(key, analysis)
  }
  const sendScriptText = input.startedByOwner === true && (await readSendScriptText(deps.reader))
  const runModel = deps.runModel ?? runHookModel
  const calls = deps.calls ?? aiCalls

  async function analyze(hookKey: string, versionId: string, call: AiCall): Promise<KeyResult> {
    const facts = await readFacts(deps.telemetry, hookKey, versionId, sendScriptText)
    if (!facts) return { status: HookAnalysisStatus.Missing }
    let outcome: { output: HookAnalysisOutput } | { error: (typeof HookAnalysisError)[keyof typeof HookAnalysisError] }
    try {
      outcome = {
        output: finishAnalysis(
          facts,
          await runModel(chosenModel.adapter, facts, hookKey, call.abortController, [call.middleware]),
        ),
      }
    } catch (error) {
      call.throwIfStopped()
      call.fail(error)
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code).slice(0, 80) : ''
      deps.log.warn('Hook analysis failed.', hookKey, code)
      outcome = { error: call.timedOut ? HookAnalysisError.Timeout : HookAnalysisError.Failed }
    }
    call.throwIfStopped()
    const updated = nextTimestamp(
      [stored.get(versionId)?.updated_at ?? '', newest.get(hookKey)?.updated_at ?? ''].filter(Boolean),
    )
    const empty = {
      executes: '',
      effect: '',
      purpose: '',
      unexpected: false,
      unexpected_reason: '',
      unused: false,
      unused_reason: '',
    }
    const analysis: HookAnalysis = {
      ...('output' in outcome && outcome.output ? outcome.output : empty),
      status: 'output' in outcome ? HookAnalysisStatus.Done : HookAnalysisStatus.Failed,
      model: chosenModel.id,
      sent_script: facts.scriptTextSent,
      error: 'error' in outcome ? outcome.error : '',
      updated_at: updated,
    }
    await deps.agent.insert(AiTable.HookAnalyses, [
      {
        version_id: versionId,
        ...analysis,
        sent_script: analysis.sent_script ? 1 : 0,
        unexpected: analysis.unexpected ? 1 : 0,
        unused: analysis.unused ? 1 : 0,
        deleted: 0,
        created_at: updated,
      },
    ])
    return { status: analysis.status, analysis }
  }

  function analyzeKey(hookKey: string, versionId: string): Promise<KeyResult> {
    const existing = newest.get(hookKey)
    if (existing && !input.force) {
      const fresh =
        existing.status === HookAnalysisStatus.Done ||
        (input.trigger !== AiCallTrigger.Batch && now() - Date.parse(existing.updated_at) < FAILED_RETRY_MS)
      if (fresh) return Promise.resolve({ status: existing.status, analysis: existing })
    }
    return calls.run(
      {
        feature: AiFeature.HookAnalysis,
        trigger: input.trigger ?? AiCallTrigger.User,
        kind: AiWorkKind.HookAnalysis,
        subject: { kind: AiCallSubject.Hook, id: hookKey },
        account: input.account,
        provider: chosenModel.provider,
        model: chosenModel.id,
        batchId: input.batchId,
        timeoutMs: HOOK_MODEL_TIMEOUT_MS,
        agent: deps.agent,
        log: deps.log,
      },
      (call) => analyze(hookKey, versionId, call),
    )
  }

  const byKey = new Map<string, Promise<KeyResult>>()
  const items = input.versionIds.map((versionId) => {
    const hookKey = keyOf.get(versionId)
    if (!hookKey) return Promise.resolve({ versionId, status: HookAnalysisStatus.Missing })
    let result = byKey.get(hookKey)
    if (!result) {
      result = analyzeKey(hookKey, versionId)
      byKey.set(hookKey, result)
    }
    return result.then((value) => ({ versionId, ...value }))
  })
  const done = Promise.allSettled(items).then((settled) => {
    const results: AnalyzeResponse['results'] = []
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason
      results.push(result.value)
    }
    return { results }
  })
  return { done }
}

/** Analyzes the requested versions and waits for the result ({@link startHookAnalyses}). */
export async function analyzeHookVersions(input: AnalyzeInput, deps: HookAnalysisDeps): Promise<AnalyzeResponse> {
  return (await startHookAnalyses(input, deps)).done
}

function ownerOnly(req: IncomingMessage, message: string): string {
  const account = accountId(req)
  if (!isInstallOwner(req)) throw new RequestError(message, HttpStatus.Forbidden)
  return account
}

/**
 * Routes the hook analysis paths. Returns false for another path.
 * - `GET` {@link HOOK_SETTINGS_PATH}: every account. `PUT`: an owner account only.
 * - `POST` {@link HOOK_ANALYZE_PATH}: an owner account only. It answers 403 ({@link HOOK_NOT_VISIBLE}) when a version has no active source that `reader` can see.
 * - `GET` {@link HOOK_PENDING_PATH} and `POST` {@link HOOK_ANALYZE_ALL_PATH}: an owner account only. The batch answers at once with its `batchId`.
 * - Another account gets 403 and nothing is written. Every account can still read the stored analyses (`queries/hook_inventory.sql`).
 */
export async function handleHooks(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown; log: Console },
  deps: Omit<HookAnalysisDeps, 'log'>,
): Promise<boolean> {
  if (ctx.pathname === HOOK_SETTINGS_PATH) {
    if (ctx.method === HttpMethod.Get) {
      jsonResponse(res, { sendScriptText: await readSendScriptText(deps.reader), canChange: isInstallOwner(req) })
      return true
    }
    if (ctx.method !== HttpMethod.Put)
      throw new RequestError('Use GET or PUT for the hook analysis settings.', HttpStatus.MethodNotAllowed)
    ownerOnly(req, 'Only an owner account can change this setting.')
    const { sendScriptText } = hookSettingsSchema.parse(ctx.body)
    await deps.agent.insert(AiTable.HookSettings, [
      { setting: HookSetting.SendScriptText, enabled: sendScriptText ? 1 : 0, updated_at: nextTimestamp() },
    ])
    jsonResponse(res, { sendScriptText })
    return true
  }
  if (ctx.pathname === HOOK_ANALYZE_PATH) {
    if (ctx.method !== HttpMethod.Post)
      throw new RequestError('Use POST to analyze hooks.', HttpStatus.MethodNotAllowed)
    const account = ownerOnly(req, HOOK_OWNER_ONLY)
    const request = analyzeRequestSchema.parse(ctx.body)
    const visible = await visibleVersions(deps.telemetry, request.versionIds)
    if (request.versionIds.some((id) => !visible.has(id)))
      throw new RequestError(HOOK_NOT_VISIBLE, HttpStatus.Forbidden)
    const input = { ...request, startedByOwner: true, trigger: AiCallTrigger.User, account }
    jsonResponse(res, await analyzeHookVersions(input, { ...deps, log: ctx.log }))
    return true
  }
  if (ctx.pathname === HOOK_PENDING_PATH) {
    if (ctx.method !== HttpMethod.Get)
      throw new RequestError('Use GET for the hooks with no analysis.', HttpStatus.MethodNotAllowed)
    ownerOnly(req, HOOK_PENDING_OWNER_ONLY)
    const pending = await readPending(deps.telemetry)
    jsonResponse(res, { total: pending.length, hooks: pending.slice(0, PENDING_LIST_MAX) })
    return true
  }
  if (ctx.pathname === HOOK_ANALYZE_ALL_PATH) {
    if (ctx.method !== HttpMethod.Post)
      throw new RequestError('Use POST to analyze all hooks.', HttpStatus.MethodNotAllowed)
    const account = ownerOnly(req, HOOK_OWNER_ONLY)
    const model = await deps.model()
    const pending = await readPending(deps.telemetry)
    const batchId = randomUUID()
    if (pending.length) {
      const input = {
        versionIds: pending.map((hook) => hook.versionId),
        startedByOwner: true,
        trigger: AiCallTrigger.Batch,
        batchId,
        account,
      }
      const { done } = await startHookAnalyses(input, { ...deps, log: ctx.log }, model)
      done.catch((error: unknown) => {
        if (!isStoppedCall(error))
          ctx.log.warn('The hook analysis batch failed.', error instanceof Error ? error.name : '')
      })
    }
    jsonResponse(res, { batchId, count: pending.length } satisfies AnalyzeAllResponse)
    return true
  }
  return false
}
