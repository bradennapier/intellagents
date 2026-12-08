/** Streams Ask replies and saves the branch that the user can reopen. @packageDocumentation */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  chat,
  chatParamsFromRequestBody,
  combineStrategies,
  EventType,
  maxIterations,
  StreamProcessor,
  toServerSentEventsResponse,
  untilFinishReason,
  type RunAgentResumeItem,
  type StreamChunk,
  type UIMessage,
} from '@tanstack/ai'
import { z } from 'zod'
import { AiCallSubject, AiCallTrigger } from '../shared/ai-calls'
import { chatRequestSchema } from '../shared/contract'
import { pendingThreadInterrupts } from '../shared/history'
import { AiFeature } from '../shared/providers'
import {
  askStreamHeaders,
  closeUnfinished,
  openStream,
  recoverThread,
  replySaveFailure,
  reserveRun,
  sendStream,
} from './chat-streams'
import { accountId, viewerAccount } from './account'
import { type AiCall, aiCalls } from './ai-calls'
import { DASHBOARD_WRITE_TOOLS } from '../shared/dashboard'
import { accountName } from './dashboards-rest'
import { digest } from './connector-store'
import { openConnectorTools } from './connector-tools'
import { RequestError } from './errors'
import type { resolveModel } from './models'
import { addContextBlock, systemPrompt, threadScopeLine } from './prompt'
import type { AiStore } from './store'
import { createTools } from './tools'

const streamFailure = 'The answer could not finish. Try again.'
const invalidMessages = 'The chat messages are not valid. Reload the thread and try again.'
const wireUser = z.object({
  role: z.literal('user'),
  id: z.string().min(1),
  content: z.union([z.string(), z.array(z.object({ type: z.literal('text'), text: z.string() }))]),
})
const decisionSchema = z.union([z.boolean(), z.strictObject({ approved: z.boolean() })])
type WireParams = Awaited<ReturnType<typeof chatParamsFromRequestBody>>

/** Only the latest user text comes from the browser. Tool calls, arguments, and results always come from stored assistant messages. */
function selectedBranch(wire: WireParams['messages'], stored: UIMessage[]): UIMessage[] {
  const seen = new Set<string>()
  for (const message of wire) {
    if (!message.id || seen.has(message.id)) throw new RequestError('Each message needs a distinct, non-empty id.')
    seen.add(message.id)
  }
  const last = wireUser.safeParse(wire.at(-1))
  if (!last.success) throw new RequestError(invalidMessages)
  const { id, content } = last.data
  const text = typeof content === 'string' ? content : content.map((part) => part.text).join('')
  if (!text.trim()) throw new RequestError('Enter a question before you send it.')
  const previous = stored.find((message) => message.id === id)
  if (previous && previous.role !== 'user') throw new RequestError(invalidMessages)
  seen.delete(id)
  const end = stored.findLastIndex((message) => seen.has(message.id))
  const selected = stored.slice(0, end + 1)
  // The wire omits activity rows. Other missing rows mean the browser has a different branch.
  if (
    selected.some((message) => message.role !== 'activity' && !seen.has(message.id)) ||
    wire.slice(0, -1).some((message) => message.role === 'user' && !selected.some((row) => row.id === message.id))
  ) {
    throw new RequestError('The saved conversation changed. Reload the thread and try again.', 409)
  }
  if (pendingThreadInterrupts(selected))
    throw new RequestError('Approve or deny the pending tool calls before you send another question.')
  return [
    ...selected,
    { id, role: 'user', parts: [{ type: 'text', content: text }], createdAt: previous?.createdAt ?? new Date() },
  ]
}

function approvalBatch(params: WireParams, stored: UIMessage[]): RunAgentResumeItem[] {
  const pending = pendingThreadInterrupts(stored)
  const expected = new Set(pending?.pending.map((interrupt) => interrupt.id))
  const stale = 'This approval is no longer pending. Reload the thread to see its current state.'
  if (
    !pending ||
    !params.parentRunId ||
    params.parentRunId !== pending.runId ||
    expected.size !== params.resume?.length
  )
    throw new RequestError(stale)
  return params.resume.map((entry) => {
    if (!expected.delete(entry.interruptId)) throw new RequestError(stale)
    if (entry.status === 'cancelled') return { interruptId: entry.interruptId, status: entry.status }
    const decision = decisionSchema.safeParse(entry.payload)
    if (!decision.success) throw new RequestError('An approval must accept or deny the original tool input.')
    return { interruptId: entry.interruptId, status: entry.status, payload: decision.data }
  })
}

export async function handleChat(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  store: AiStore,
  /** `provider` is the `provider` field of the request: absent for a client of the time before providers. */
  getModel: (id: string, provider?: string) => ReturnType<typeof resolveModel>,
  log: Console,
): Promise<void> {
  const params = await chatParamsFromRequestBody(body).catch(() => {
    throw new RequestError(invalidMessages)
  })
  if (!params.runId.trim()) throw new RequestError('Each reply needs a run id.')
  const request = chatRequestSchema.parse({
    ...params.forwardedProps,
    threadId: params.threadId,
    messages: params.messages,
  })
  const { threadId, settings } = request
  const owner = viewerAccount(req) ?? (settings.connectors.length ? accountId(req) : undefined)
  const dashboardBinding = owner && digest(owner)
  const headerRunId = req.headers['x-run-id']
  if (headerRunId !== undefined && headerRunId !== params.runId)
    throw new RequestError('The request has two different run ids.')
  const thread = await store.visibleThread(threadId, owner)
  const { abort, release } = await reserveRun(threadId, params.runId)
  let remote: Awaited<ReturnType<typeof openConnectorTools>> | undefined
  let started = false
  let sendResponse!: (response: Response) => void
  let refuse!: (error: unknown) => void
  const ready = new Promise<Response>((resolve, reject) => {
    sendResponse = resolve
    refuse = reject
  })

  /**
   * The work of the tracked AI call of this reply ({@link aiCalls}): from the tools until the reply journal closes.
   * - A model that does not resolve fails before the call starts, so a refused request writes no `ai.calls` row.
   * - It gives the response to {@link handleChat} through `ready`. Then it waits for the producer, which can outlive the HTTP connection.
   */
  async function reply(
    call: AiCall,
    stored: UIMessage[],
    resume: RunAgentResumeItem[] | undefined,
    messages: UIMessage[],
    { adapter, info }: Awaited<ReturnType<typeof getModel>>,
  ): Promise<void> {
    const { tools, middleware, systemPrompts } = createTools(store, {
      ...request,
      owner,
      ownerName: owner ? accountName(req) : undefined,
    })
    remote = await openConnectorTools(req, settings.connectors, settings.toolAccess, abort.signal)
    tools.push(...remote.tools)
    if (resume) {
      const waiting = pendingThreadInterrupts(stored)
      if (
        waiting?.pending.some((interrupt) => String(interrupt.metadata?.toolName).startsWith('connector_')) &&
        stored.at(-1)?.metadata?.askConnectorBinding !== remote.binding
      ) {
        throw new RequestError('Use the same account and selected services to finish this approval.', 409)
      }
      if (
        waiting?.pending.some((interrupt) => DASHBOARD_WRITE_TOOLS.has(String(interrupt.metadata?.toolName))) &&
        (!dashboardBinding || stored.at(-1)?.metadata?.askDashboardBinding !== dashboardBinding)
      ) {
        throw new RequestError('Use the account that started this dashboard to finish the approval.', 409)
      }
      if (
        waiting?.pending.some(
          (interrupt) => !tools.some((tool) => tool.needsApproval && tool.name === interrupt.metadata?.toolName),
        )
      ) {
        throw new RequestError('Use the same tool access and approval settings to finish the pending calls.')
      }
    }
    // Save before side effects. A process failure after execution must not make an approval available a second time.
    abort.signal.throwIfAborted()
    let closeReply!: () => void
    const replyClosed = new Promise<void>((resolve) => (closeReply = resolve))
    const journal = await openStream(store, threadId, params.runId, info.id, messages, async () => {
      try {
        await release()
      } finally {
        closeReply()
      }
    })
    await store.persistMessages(threadId, info.id, closeUnfinished(messages))
    const processor = new StreamProcessor({ initialMessages: messages })
    processor.prepareAssistantMessage()
    middleware.push({
      name: 'ask-page-context',
      onConfig: (_ctx, config) => ({
        providerMessages: addContextBlock(config.providerMessages ?? config.messages, request.filters, request.context),
      }),
    })
    middleware.push(call.middleware)
    const result = chat({
      adapter,
      threadId,
      runId: params.runId,
      messages,
      tools,
      ...(resume && { parentRunId: params.parentRunId, resume }),
      systemPrompts: [systemPrompt, threadScopeLine(thread.scope), ...systemPrompts],
      middleware,
      ...(settings.reasoningEffort !== 'default' && { reasoning: settings.reasoningEffort }),
      ...(settings.maxOutputTokens !== undefined && {
        modelOptions:
          info.provider === 'anthropic'
            ? { max_tokens: settings.maxOutputTokens }
            : { max_completion_tokens: settings.maxOutputTokens },
      }),
      agentLoopStrategy: combineStrategies([maxIterations(settings.maxSteps), untilFinishReason(['length'])]),
      abortController: abort,
    })

    async function* saveReply(): AsyncGenerator<StreamChunk> {
      let terminal: StreamChunk | undefined
      try {
        for await (const chunk of result) {
          if (terminal) yield terminal
          terminal = undefined
          if (chunk.type === EventType.RUN_ERROR) {
            call.fail(chunk)
            log.error('Ask model request failed.', chunk.code ?? 'unknown')
            terminal = { type: EventType.RUN_ERROR, message: streamFailure }
            break
          }
          processor.processChunk(chunk)
          if (chunk.type === EventType.RUN_FINISHED) terminal = chunk
          else yield chunk
        }
      } catch (error) {
        call.fail(error)
        log.error('Ask stream failed.')
        terminal = { type: EventType.RUN_ERROR, message: streamFailure }
      } finally {
        await remote?.close()
        processor.finalizeStream()
        let complete = processor.getMessages()
        if (terminal?.type === EventType.RUN_FINISHED && terminal.outcome?.type === 'interrupt') {
          const askResume = { runId: params.runId, pending: terminal.outcome.interrupts }
          const askDashboardBinding = terminal.outcome.interrupts.some((interrupt) =>
            DASHBOARD_WRITE_TOOLS.has(String(interrupt.metadata?.toolName)),
          )
            ? dashboardBinding
            : undefined
          complete = complete.map((message, i) =>
            i === complete.length - 1
              ? {
                  ...message,
                  metadata: {
                    ...message.metadata,
                    askResume,
                    ...(remote?.binding && { askConnectorBinding: remote.binding }),
                    ...(askDashboardBinding && { askDashboardBinding }),
                  },
                }
              : message,
          )
        } else {
          complete = closeUnfinished(complete)
        }
        const end = terminal ?? {
          type: EventType.RUN_ERROR,
          message: abort.signal.aborted ? 'The reply was stopped.' : streamFailure,
        }
        complete = complete.map((message, i) =>
          i === complete.length - 1
            ? { ...message, metadata: { ...message.metadata, askDelivery: { runId: params.runId, terminal: end } } }
            : message,
        )
        try {
          await journal.saveFinalMessages(complete, end)
        } catch {
          log.error('Ask could not save the reply.')
          terminal = { type: EventType.RUN_ERROR, message: replySaveFailure }
        }
      }
      if (terminal) yield terminal
    }

    started = true
    sendResponse(
      toServerSentEventsResponse(saveReply(), {
        durability: { adapter: journal, batch: 128, batchWaitMs: 180 },
        abortController: abort,
        headers: askStreamHeaders,
      }),
    )
    await replyClosed
  }

  try {
    await recoverThread(store, threadId)
    const stored = (await store.listMessages(threadId)).map((row) => row.message)
    const resume = params.resume?.length ? approvalBatch(params, stored) : undefined
    const messages = resume ? stored : selectedBranch(params.messages, stored)
    const model = await getModel(request.model, request.provider)
    aiCalls
      .track(
        {
          feature: AiFeature.Ask,
          trigger: AiCallTrigger.Ask,
          subject: { kind: AiCallSubject.Thread, id: threadId },
          account: owner,
          provider: model.info.providerId,
          model: model.info.id,
          abortController: abort,
          agent: store.clients.agent,
          log,
        },
        (call) => reply(call, stored, resume, messages, model),
      )
      .catch(refuse)
    await sendStream(res, await ready)
  } finally {
    // The durable producer owns its lock after the response starts. It can outlive the HTTP connection.
    if (!started) {
      await remote?.close()
      await release()
    }
  }
}
