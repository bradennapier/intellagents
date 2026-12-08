/**
 * The hook analysis routes (spec hook-inventory): the install-wide script text setting, and one model analysis per hook version.
 * - Only signed-in accounts reach these paths: they are not machine routes, and PUT and POST must be same-origin (`explorer/lib/app.mjs`).
 * - Only an owner account can change the script text setting, and only an analysis that an owner starts gets the script text
 *   (spec owner-hook-script-text, {@link isInstallOwner}).
 * @packageDocumentation
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { chat, type AnyTextAdapter } from '@tanstack/ai'
import {
  analyzeRequestSchema,
  type AnalyzeResponse,
  finishAnalysis,
  HOOK_ANALYZE_PATH,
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
  runRuleOf,
  ScriptStatus,
} from '../shared/hook-analysis'
import { accountId, isInstallOwner } from './account'
import { QuerySettings, type ClickHouseClient, type QueryRow } from './clickhouse'
import { AiTable, HttpMethod, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'
import { nextTimestamp } from './store'

/** A model call that runs longer is aborted, so it frees its slot. */
export const HOOK_MODEL_TIMEOUT_MS = 120_000
/** Model calls that run at the same time in this server process, for every request together. */
export const HOOK_CALLS_AT_ONCE = 2
/** A failed analysis runs again on a view after this time, with no `force`. */
export const FAILED_RETRY_MS = 60 * 60 * 1000

/** The model of one analyze request: its catalog id and its adapter. */
export interface HookModel {
  id: string
  adapter: AnyTextAdapter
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
    versionId: string,
    signal: AbortController,
  ) => Promise<HookAnalysisOutput>
  log: Pick<Console, 'warn'>
  now?: () => number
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
  versionId: string,
  abortController: AbortController,
): Promise<HookAnalysisOutput> {
  const request = hookAnalysisRequest(facts)
  return chat({
    adapter,
    threadId: `hook-analysis-${versionId}`,
    systemPrompts: request.systemPrompts,
    messages: request.messages,
    outputSchema: hookAnalysisOutputSchema,
    promptCache: 'none',
    debug: false,
    abortController,
  })
}

let active = 0
const queue: (() => void)[] = []
/** Versions with an analysis in progress. A second request for the same version waits for the first. */
const running = new Map<string, Promise<AnalyzeResponse['results'][number]>>()

async function inSlot<T>(work: () => Promise<T>): Promise<T> {
  while (active >= HOOK_CALLS_AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve))
  active += 1
  try {
    return await work()
  } finally {
    active -= 1
    queue.shift()?.()
  }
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

/**
 * The facts of one hook version, or null when `idb.hooks` has no such version.
 * - The script text goes in only when `sendScriptText` is on and the status is stored.
 * - Runs: every host, the same agent and event, and the command or one of its expanded forms. No output text.
 */
export async function readFacts(
  telemetry: ClickHouseClient,
  versionId: string,
  sendScriptText: boolean,
): Promise<HookFacts | null> {
  const params = { version: versionId }
  const hook = (
    await telemetry.query(
      `SELECT agent, event, matcher, handler, command, script_status, script_bytes, script_text FROM idb.hooks FINAL
       WHERE version_id = {version:String} LIMIT 1`,
      { params, settings: QuerySettings.State },
    )
  ).rows[0]
  if (!hook) return null
  const sources = (
    await telemetry.query(
      `SELECT source_kind, source_label, source_path, folder, script_path, expanded_command FROM idb.hook_sources FINAL
       WHERE version_id = {version:String} AND active = 1 ORDER BY source_kind, folder, source_path LIMIT 50`,
      { params, settings: QuerySettings.State },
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
        { params: runParams, settings: QuerySettings.State },
      )
    ).rows[0] ?? {}
  const commandless =
    (
      await telemetry.query(
        `SELECT count() AS runs FROM (SELECT part_uid FROM idb.hook_runs FINAL
         WHERE harness = {agent:String} AND event = {event:String} AND command = '' LIMIT 1 BY part_uid)`,
        { params: { agent, event }, settings: QuerySettings.State },
      )
    ).rows[0] ?? {}
  const status = text(hook.script_status)
  const scriptTextSent = sendScriptText && status === ScriptStatus.Stored
  let handler: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(text(hook.handler))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      handler = Object.fromEntries(Object.entries(parsed))
  } catch {
    /* A handler that does not parse goes to the model as an empty object. */
  }
  return {
    agent,
    event,
    matcher: text(hook.matcher),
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

/**
 * Analyzes each requested version that needs it, and returns the stored or new analysis of each.
 * - Skips a `done` version unless `force`. Runs a `failed` version again with `force`, or when it is older than {@link FAILED_RETRY_MS}.
 * - A model error writes a `failed` row with a fixed text ({@link HookAnalysisError}) and logs only the version id and `error.code`.
 * - Reads the script text setting only when `input.startedByOwner` is true. Missing or false: no script text, whatever the setting says.
 */
export async function analyzeHookVersions(
  input: {
    versionIds: string[]
    force?: boolean | undefined
    /**
     * True when an owner account starts the analysis ({@link isInstallOwner}).
     * - The server sets it after the strict parse of the request body, so a client cannot send it.
     */
    startedByOwner?: boolean | undefined
  },
  deps: HookAnalysisDeps,
): Promise<AnalyzeResponse> {
  const model = await deps.model()
  const now = deps.now ?? Date.now
  const stored = await readStored(deps.reader, input.versionIds)
  const sendScriptText = input.startedByOwner === true && (await readSendScriptText(deps.reader))
  const runModel = deps.runModel ?? runHookModel

  async function analyze(versionId: string): Promise<AnalyzeResponse['results'][number]> {
    const facts = await readFacts(deps.telemetry, versionId, sendScriptText)
    if (!facts) return { versionId, status: HookAnalysisStatus.Missing }
    const outcome = await inSlot(async () => {
      const abort = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        abort.abort()
      }, HOOK_MODEL_TIMEOUT_MS)
      try {
        return { output: finishAnalysis(facts, await runModel(model.adapter, facts, versionId, abort)) }
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code).slice(0, 80) : ''
        deps.log.warn('Hook analysis failed.', versionId, code)
        return { error: timedOut ? HookAnalysisError.Timeout : HookAnalysisError.Failed }
      } finally {
        clearTimeout(timer)
      }
    })
    const updated = nextTimestamp([stored.get(versionId)?.updated_at ?? ''].filter(Boolean))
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
      model: model.id,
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
    return { versionId, status: analysis.status, analysis }
  }

  const results = await Promise.all(
    input.versionIds.map(async (versionId) => {
      const existing = stored.get(versionId)
      if (existing && !input.force) {
        if (existing.status === HookAnalysisStatus.Done)
          return { versionId, status: existing.status, analysis: existing }
        if (now() - Date.parse(existing.updated_at) < FAILED_RETRY_MS)
          return { versionId, status: existing.status, analysis: existing }
      }
      const pending = running.get(versionId)
      if (pending) return pending
      const work = analyze(versionId).finally(() => running.delete(versionId))
      running.set(versionId, work)
      return work
    }),
  )
  return { results }
}

/**
 * Routes `GET` and `PUT` {@link HOOK_SETTINGS_PATH} and `POST` {@link HOOK_ANALYZE_PATH}. Returns false for another path.
 * - `PUT` and `POST` need a signed-in account (`accountId`), like every write of this module.
 * - `PUT` also needs an owner account ({@link isInstallOwner}). Another account gets 403 and nothing is written.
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
    accountId(req)
    if (!isInstallOwner(req))
      throw new RequestError('Only an owner account can change this setting.', HttpStatus.Forbidden)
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
    accountId(req)
    const input = { ...analyzeRequestSchema.parse(ctx.body), startedByOwner: isInstallOwner(req) }
    jsonResponse(res, await analyzeHookVersions(input, { ...deps, log: ctx.log }))
    return true
  }
  return false
}
