/**
 * The Test button of each AI feature (spec ai-feature-followups M2): `POST /api/ai/features/test`.
 * - Owner only. The body holds a model choice that is not saved yet.
 * - Each test is a tracked AI call ({@link AiCallQueue.track}) with trigger `test`. It never waits, and it writes one `ai.calls` row.
 * <agent>
 * - Ask tests the `chat()` path of Ask: a stream, one tool and the default chat settings. The other features test a structured reply, as they use it.
 * - Every failure is an answer with HTTP 200 and `ok: false`. Only a stop (409), a non-owner (403) and a wrong request (400) are HTTP errors.
 * - The answer text comes from {@link callError} and fixed texts here. It never holds the message of an adapter.
 * </agent>
 * @packageDocumentation
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  chat,
  combineStrategies,
  EventType,
  maxIterations,
  toolDefinition,
  untilFinishReason,
  type ChatMiddleware,
} from '@tanstack/ai'
import { z } from 'zod'
import { AiCallSubject, AiCallTrigger } from '../shared/ai-calls'
import { DEFAULT_CHAT_SETTINGS } from '../shared/chat-settings'
import {
  AiFeature,
  FEATURE_TEST_LIMIT_MS,
  featureTestRequestSchema,
  ProviderPath,
  type FeatureTestAnswer,
  type ModelChoice,
} from '../shared/providers'
import { accountId, isInstallOwner } from './account'
import { type AiCall, type AiCallQueue, aiCalls, callError, FORMAT_CODES } from './ai-calls'
import type { ClickHouseClient } from './clickhouse'
import { HttpMethod, HttpStatus } from './constants'
import { jsonResponse, RequestError } from './errors'
import { resolveModel, type ProviderConnection } from './models'

/** The longest reply that the answer holds. */
const REPLY_LIMIT = 80

const ASK_TEST_PROMPT = 'Call the tool test_tool once. After the tool answers, reply with the word OK.'
const STRUCTURED_TEST_PROMPT = 'Reply with the word OK in the reply field.'

/** The error codes that this module sets. {@link callError} shows them in the `ai.calls` row. */
const TestCode = {
  NoToolCall: 'test-no-tool-call',
  NoText: 'test-no-final-text',
} as const

const structuredSchema = z.object({ reply: z.string() })

const fail = (error: string, fix: string): FeatureTestAnswer => ({ ok: false, error, fix })

/** The answer for a model that does not resolve: the provider is gone, the model is not listed, or the list is not available. */
function resolveFailure(error: RequestError): FeatureTestAnswer {
  if (error.status === HttpStatus.BadGateway)
    return fail(error.message, 'Check the key and the base address of the provider.')
  if (error.status === HttpStatus.ServiceUnavailable) return fail(error.message, 'Add a provider in Settings.')
  if (error.status === HttpStatus.Conflict) return fail(error.message, 'Choose another model.')
  return fail('The provider does not list this model.', 'Choose a model from the list.')
}

/** The answer for a failed model call. The fix depends on the status or the error code. */
function callFailure(error: unknown): FeatureTestAnswer {
  const { code, text } = callError(error)
  if (code === TestCode.NoToolCall)
    return fail('The model did not call the test tool.', 'Choose a model that supports tools. Ask needs tools.')
  if (code === TestCode.NoText) return fail('The model gave no text after the tool call.', 'Choose another model.')
  if (FORMAT_CODES.has(code))
    return fail(text, 'Choose a model that can answer in a fixed format. The AI features need it.')
  if (code === '401' || code === '403') return fail(text, 'Check the key of the provider.')
  if (code === '404') return fail(text, 'Check the model ID and the base address of the provider.')
  if (code === '429') return fail(text, 'The provider limits requests. Try again later.')
  if (/^5\d\d$/.test(code)) return fail(text, 'The provider has a problem. Try again later.')
  if (/^\d{3}$/.test(code)) return fail(text, 'The provider refused the request. Choose another model.')
  if (!code) return fail(text, 'Check the base address of the provider, and check that the provider runs.')
  return fail(text, 'Check the provider and the model.')
}

/** Adds up the usage of each model request. */
function usageRecorder() {
  const total = {
    promptTokens: null as number | null,
    completionTokens: null as number | null,
    totalTokens: null as number | null,
  }
  const add = (current: number | null, value: number | undefined) =>
    value === undefined ? current : (current ?? 0) + value
  const middleware: ChatMiddleware = {
    name: 'feature-test-usage',
    onUsage: (_ctx, usage) => {
      total.promptTokens = add(total.promptTokens, usage.promptTokens)
      total.completionTokens = add(total.completionTokens, usage.completionTokens)
      total.totalTokens = add(total.totalTokens, usage.totalTokens)
    },
  }
  return { total, middleware }
}

/** The Ask path: a stream with one tool. It passes when the tool runs and the text after it arrives. */
async function testAsk(adapter: Parameters<typeof chat>[0]['adapter'], call: AiCall, middleware: ChatMiddleware) {
  let toolRan = false
  const testTool = toolDefinition({
    name: 'test_tool',
    description: 'A tool for a test. It does nothing.',
    inputSchema: z.object({}),
    outputSchema: z.object({ ok: z.boolean() }),
  }).server(() => {
    toolRan = true
    return { ok: true }
  })
  const stream = chat({
    adapter,
    threadId: `feature-test-${randomUUID()}`,
    messages: [{ role: 'user', content: ASK_TEST_PROMPT }],
    tools: [testTool],
    agentLoopStrategy: combineStrategies([
      maxIterations(DEFAULT_CHAT_SETTINGS.maxSteps),
      untilFinishReason(['length']),
    ]),
    promptCache: 'none',
    debug: false,
    abortController: call.abortController,
    middleware: [call.middleware, middleware],
  })
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === EventType.RUN_ERROR)
      throw Object.assign(new Error('The model call failed.'), { code: chunk.code })
    if (chunk.type === EventType.TEXT_MESSAGE_CONTENT && toolRan) text += chunk.delta
  }
  call.abortController.signal.throwIfAborted()
  if (!toolRan) throw Object.assign(new Error('No tool call.'), { code: TestCode.NoToolCall })
  if (!text.trim()) throw Object.assign(new Error('No text.'), { code: TestCode.NoText })
  return text.trim()
}

/** The path of the other features: one request with the output schema `{reply: string}`. */
async function testStructured(
  adapter: Parameters<typeof chat>[0]['adapter'],
  call: AiCall,
  middleware: ChatMiddleware,
) {
  const output = await chat({
    adapter,
    threadId: `feature-test-${randomUUID()}`,
    messages: [{ role: 'user', content: STRUCTURED_TEST_PROMPT }],
    outputSchema: structuredSchema,
    promptCache: 'none',
    debug: false,
    abortController: call.abortController,
    middleware: [call.middleware, middleware],
  })
  return output.reply
}

/** Runs one test as a tracked AI call. A stop rejects with the 409 error of the queue. */
export async function runFeatureTest(
  request: { feature: AiFeature; choice: ModelChoice },
  deps: {
    connections: () => Promise<ProviderConnection[]>
    agent: Pick<ClickHouseClient, 'insert'>
    account?: string | undefined
    calls?: AiCallQueue | undefined
    /** The time limit. Default: {@link FEATURE_TEST_LIMIT_MS}. */
    limitMs?: number | undefined
    log?: Pick<Console, 'warn'> | undefined
  },
): Promise<FeatureTestAnswer> {
  const { feature, choice } = request
  const limitMs = deps.limitMs ?? FEATURE_TEST_LIMIT_MS
  return (deps.calls ?? aiCalls).track(
    {
      feature,
      trigger: AiCallTrigger.Test,
      subject: { kind: AiCallSubject.None, id: '' },
      account: deps.account,
      provider: choice.provider,
      model: choice.model,
      timeoutMs: limitMs,
      agent: deps.agent,
      log: deps.log,
    },
    async (call): Promise<FeatureTestAnswer> => {
      const started = Date.now()
      const usage = usageRecorder()
      try {
        const { info, adapter } = await resolveModel(choice, await deps.connections())
        call.setModel(info.providerId, info.id)
        call.throwIfStopped()
        const reply =
          feature === AiFeature.Ask
            ? await testAsk(adapter, call, usage.middleware)
            : await testStructured(adapter, call, usage.middleware)
        return {
          ok: true,
          reply: reply.slice(0, REPLY_LIMIT),
          durationMs: Date.now() - started,
          model: info.id,
          usage: usage.total,
        }
      } catch (error) {
        call.throwIfStopped()
        if (call.timedOut)
          return fail(`The model did not answer in ${limitMs / 1000} s.`, 'Try again, or choose a faster model.')
        call.fail(error)
        return error instanceof RequestError ? resolveFailure(error) : callFailure(error)
      }
    },
  )
}

/** Routes `POST` {@link ProviderPath.FeatureTest}. Returns false for another path. Another account than an owner gets 403. */
export async function handleFeatureTest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown },
  deps: Omit<Parameters<typeof runFeatureTest>[1], 'account'>,
): Promise<boolean> {
  if (ctx.pathname !== ProviderPath.FeatureTest) return false
  const account = accountId(req)
  if (!isInstallOwner(req)) throw new RequestError('Only an owner account can test AI features.', HttpStatus.Forbidden)
  if (ctx.method !== HttpMethod.Post)
    throw new RequestError('This method is not available for this route.', HttpStatus.MethodNotAllowed)
  jsonResponse(res, await runFeatureTest(featureTestRequestSchema.parse(ctx.body), { ...deps, account }))
  return true
}
