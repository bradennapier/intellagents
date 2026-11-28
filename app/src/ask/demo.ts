import { stream, type ConnectConnectionAdapter } from '@tanstack/ai-react'
import { EventType, type StreamChunk, type UIMessage } from '@tanstack/ai/client'
import { readStoredMessage } from '../../shared/history'
import { z } from 'zod'
import { executeSqlOutputSchema, modelInfoSchema, SqlKind, ToolName, type StoredMessage } from '../../shared/contract'
import { scopedThreadSchema, ThreadOwnership, ThreadScope, type ScopedThread } from '../../shared/threads'
import type { AskApi } from './api'
import demoThread from './fixtures/demo-thread.json'
import models from './fixtures/models.json'
import threads from './fixtures/threads.json'

/** Thread id of `fixtures/demo-thread.json`. The other fixture threads have no messages. */
export const DEMO_THREAD_ID = 'demo-ask'

export interface DemoApi extends AskApi {
  connection: ConnectConnectionAdapter
}

/**
 * In-memory {@link AskApi} over the fixtures, for the dock on a page with `?demo=1`.
 * - Renames, archives and deletes change only this tab's copy. Nothing reaches the server.
 * - The fixtures pass the contract schemas at load, so a fixture that drifts from the contract fails loudly.
 */
export function createDemoApi(): DemoApi {
  let list: ScopedThread[] = z.array(scopedThreadSchema).parse(threads)
  const modelList = z.array(modelInfoSchema).parse(models)
  const messages = new Map<string, StoredMessage[]>([
    [
      DEMO_THREAD_ID,
      demoThread.map(readStoredMessage).map((message, seq) => ({ messageId: message.id, seq, message })),
    ],
  ])
  const touch = (threadId: string, patch: Partial<ScopedThread>) => {
    list = list.map((thread) =>
      thread.threadId === threadId ? { ...thread, ...patch, updatedAt: new Date().toISOString() } : thread,
    )
  }
  return {
    connection: createDemoConnection((threadId, transcript) => {
      messages.set(
        threadId,
        transcript.map((message, seq) => ({ messageId: message.id, seq, message })),
      )
      touch(threadId, {})
    }),
    listThreads: async () => list.map((thread) => ({ ...thread })),
    createThread: async (input) => {
      const now = new Date().toISOString()
      const thread: ScopedThread = {
        threadId: input.threadId ?? `demo-${crypto.randomUUID()}`,
        title: input.title ?? '',
        model: input.model ?? modelList[0]?.id ?? '',
        archived: false,
        createdAt: now,
        updatedAt: now,
        scope: ThreadScope.Private,
        ownership: ThreadOwnership.Mine,
      }
      list = [thread, ...list]
      return thread
    },
    updateThread: async (threadId, patch) => {
      const next: Partial<ScopedThread> = {}
      if (patch.title !== undefined) next.title = patch.title
      if (patch.archived !== undefined) next.archived = patch.archived
      if (patch.scope !== undefined) next.scope = patch.scope
      touch(threadId, next)
    },
    deleteThread: async (threadId) => {
      list = list.filter((thread) => thread.threadId !== threadId)
    },
    listMessages: async (threadId) => messages.get(threadId) ?? [],
    listModels: async () => modelList,
  }
}

const DEMO_REPLY =
  'Demo mode: no model call was made and nothing was stored. Open the page without `?demo=1` to ask the agent.'

const contextSchema = z.object({
  filters: z.object({ project: z.string().optional() }).optional(),
  context: z.object({ route: z.string().optional() }).optional(),
})

function sentLine(fields: unknown) {
  const { filters, context } = contextSchema.parse(fields)
  const parts = [
    filters ? `filters (project: ${filters.project || 'all'})` : '',
    context ? `page ${context.route ?? ''}`.trim() : '',
  ].filter(Boolean)
  return parts.length ? `The request carried: ${parts.join(' and ')}.` : 'The request carried no filters and no page.'
}

/** Demo uses the same stream events as the server. All changes stay in this tab. */
function createDemoConnection(save: (threadId: string, messages: UIMessage[]) => void) {
  return stream(async function* (source, _fields, signal, input): AsyncGenerator<StreamChunk> {
    const messages = source.map(readStoredMessage)
    const { threadId, runId } = input
    const messageId = crypto.randomUUID()
    yield { type: EventType.RUN_STARTED, threadId, runId }
    for (const decision of input.resume ?? []) {
      for (const message of messages) {
        for (const part of message.parts) {
          if (
            part.type !== 'tool-call' ||
            part.approval?.id !== decision.interruptId ||
            part.name !== ToolName.ExecuteSql
          )
            continue
          const approved =
            decision.payload === true || z.object({ approved: z.literal(true) }).safeParse(decision.payload).success
          const output = executeSqlOutputSchema.parse({
            sql: z.object({ sql: z.string() }).parse(part.input).sql,
            kind: SqlKind.Destructive,
            ok: false,
            message: approved ? 'Demo mode: approved, but nothing ran.' : 'Rejected. The statement did not run.',
          })
          part.state = 'complete'
          part.approval.approved = approved
          part.output = output
          message.parts.push({
            type: 'tool-result',
            toolCallId: part.id,
            state: 'complete',
            content: JSON.stringify(output),
          })
          delete message.metadata?.askResume
          yield {
            type: EventType.TOOL_CALL_RESULT,
            messageId: message.id,
            toolCallId: part.id,
            role: 'tool',
            content: JSON.stringify(output),
          }
        }
      }
    }
    const content = `${DEMO_REPLY}\n\n${sentLine(input.forwardedProps)}`
    yield { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' }
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: content }
    yield { type: EventType.TEXT_MESSAGE_END, messageId }
    signal?.throwIfAborted()
    save(threadId, [...messages, { id: messageId, role: 'assistant', parts: [{ type: 'text', content }] }])
    yield { type: EventType.RUN_FINISHED, threadId, runId }
  })
}
