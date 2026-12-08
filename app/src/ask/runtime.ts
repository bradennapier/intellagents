/**
 * TanStack AI owns each chat. The thread list and message cards read its state through assistant-ui.
 * @packageDocumentation
 */
import {
  type AppendMessage,
  type ThreadMessageLike,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  useRemoteThreadListRuntime,
} from '@assistant-ui/react'
import { readInterruptBinding } from '@tanstack/ai/client'
import type { BoundInterrupts } from '@tanstack/ai-client'
import {
  clientTools,
  fetchServerSentEvents,
  type ConnectConnectionAdapter,
  type UIMessage,
  useChat,
} from '@tanstack/ai-react'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  executeSqlDefinition,
  removePanelDefinition,
  saveNoteDefinition,
  savePanelDefinition,
  tagItemsDefinition,
} from '../../shared/ask-tools'
import type { ChatSettings } from '../../shared/chat-settings'
import type { ChatContext, ChatFilters } from '../../shared/contract'
import type { ModelChoice } from '../../shared/providers'
import { connectorForTool } from '../../shared/connectors'
import {
  changeSharedDashboardDefinition,
  createDashboardDefinition,
  deleteDashboardDefinition,
  restoreDashboardDefinition,
  updateDashboardDefinition,
} from '../../shared/dashboard'
import { pendingThreadInterrupts } from '../../shared/history'
import { useProductionChatDiagnostics } from '../devtools/chat-diagnostics'
import { createThreadListAdapter } from './adapters'
import { AskRoute, type AskApi } from './api'
import type { DemoApi } from './demo'
import { AskAction, AskFailure, createErrorKeeper, describeAskError, type AskProblem } from './errors'
import { useOnline } from './online'
import { toolErrorMessage } from './tools/tool-error'

/**
 * The tools whose approval the client can answer.
 * <agent>A server tool with `needsApproval` MUST be in this list. The client binds an approval only to a tool here: for another tool the answer throws, and the thread accepts no new question (`panel-cards.test.ts` checks the list).</agent>
 */
export const approvalTools = clientTools(
  executeSqlDefinition.client(),
  tagItemsDefinition.client(),
  saveNoteDefinition.client(),
  savePanelDefinition.client(),
  removePanelDefinition.client(),
  createDashboardDefinition.client(),
  updateDashboardDefinition.client(),
  deleteDashboardDefinition.client(),
  restoreDashboardDefinition.client(),
  changeSharedDashboardDefinition.client(),
)

interface AskContext {
  filters?: ChatFilters | undefined
  context?: ChatContext | undefined
}

interface AskRuntimeOptions {
  api: AskApi
  accountId?: string | undefined
  model: ModelChoice | undefined
  settings: ChatSettings
  threadId: string | undefined
  onThreadIdChange: (threadId: string | undefined) => void
  getChatContext: () => AskContext
  /** Remounts the Ask runtime: the thread loads again from the server and a running reply is rejoined ({@link AskAction.Reconnect}). */
  onReconnect: () => void
}

/**
 * How long the chat connection keeps trying to reach a running reply after its event stream stops, before it reports a lost connection.
 * - TanStack AI's default gives up after 5 tries with no new event, about 8 seconds. A server restart or a short network loss takes longer.
 * - 2 minutes with waits from 0.5 to 8 seconds. Each try that brings new events starts the count again.
 */
export const RECONNECT = { budgetMs: 120_000, initialDelayMs: 500, maxDelayMs: 8_000 } as const

type AskFields = AskContext & { model: string; provider?: string; settings: ChatSettings }

/** Take the page, filters and preferences before the first send waits for thread creation. */
export function createAskConnection(
  transport: ConnectConnectionAdapter,
  initialize: () => Promise<{ remoteId: string }>,
  capture: () => AskFields,
): ConnectConnectionAdapter {
  return {
    ...transport,
    async *connect(messages, _data, signal, context) {
      const fields = capture()
      const { remoteId } = await initialize()
      signal?.throwIfAborted()
      yield* transport.connect(messages, fields, signal, { ...context, threadId: remoteId, clientTools: [] })
    },
  }
}

function readResult(content: unknown): unknown {
  if (typeof content !== 'string') return content
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}

type DisplayPart = Exclude<ThreadMessageLike['content'], string>[number]

/** Each result shares a card with its call. Keep text and thinking in their original order. */
export function toDisplayMessage(message: UIMessage): ThreadMessageLike {
  const content: DisplayPart[] = []
  const results = new Map(
    message.parts.flatMap((part) => (part.type === 'tool-result' ? [[part.toolCallId, part] as const] : [])),
  )
  for (const part of message.parts) {
    if (part.type === 'text' || part.type === 'thinking') {
      content.push({ type: part.type === 'text' ? 'text' : 'reasoning', text: part.content })
    } else if (part.type === 'tool-call') {
      const result = results.get(part.id)
      const output = result ? readResult(result.content) : part.output
      const failed = part.state === 'error' || result?.state === 'error'
      // TanStack can put a generic message in result.error when the content carries a structured cause.
      const value = failed
        ? (toolErrorMessage(output) ?? toolErrorMessage(part.output) ?? result?.error ?? output)
        : output
      const approval = part.approval
      const approved = result?.outcome === 'denied' ? false : approval?.approved
      content.push({
        type: 'tool-call',
        toolName: part.name,
        toolCallId: part.id,
        argsText: part.arguments,
        result: value,
        isError: failed,
        artifact: {
          state: part.state,
          ...(result?.createdAt && { resultRecordedAt: new Date(result.createdAt).toISOString() }),
        },
        ...(approval ? { approval: { id: approval.id, ...(approved !== undefined && { approved }) } } : {}),
      })
    }
  }
  return {
    id: message.id,
    role: message.role === 'activity' ? 'assistant' : message.role,
    createdAt: message.createdAt,
    content,
  }
}

/** A connector tool has a server-side definition. Its approval reaches this client as a generic interrupt. */
export function respondToAskApproval(interrupts: BoundInterrupts<typeof approvalTools>, id: string, approved: boolean) {
  const interrupt = interrupts.find((item) => item.id === id)
  if (interrupt?.canResolve) {
    if (interrupt.kind === 'tool-approval') return interrupt.resolveInterrupt(approved)
    if (interrupt.kind === 'generic' && interrupt.metadata) {
      const binding = readInterruptBinding({ id, reason: interrupt.reason, metadata: interrupt.metadata })
      if (binding?.kind === 'tool-approval' && connectorForTool(binding.toolName)) {
        return interrupt.resolveInterrupt({ approved })
      }
    }
  }
  throw new Error('This approval is unavailable. Open the thread again.')
}

/**
 * Recovery for the current thread, read by the thread view through `state.thread.extras`.
 * - `problem` is the plain failure with its action ({@link describeAskError}). `recover` runs that action.
 * - `offline` is true while the browser has no network: a running reply keeps going on the server.
 * - `reconnecting` is true after Ask cut a silent reply stream, until the next byte arrives (`errors.ts` `watchHeartbeat`). TanStack AI reconnects by itself in that time.
 */
export class AskExtras {
  constructor(
    readonly approvals: ReadonlyMap<string, string>,
    readonly problem: AskProblem | undefined,
    readonly recover: () => void,
    readonly offline: boolean,
    readonly reconnecting: boolean = false,
  ) {}

  /** The plain failure text, for callers that show only text. */
  get failure(): string | undefined {
    return this.problem?.message
  }
}

/**
 * The action that recovers from a failure.
 * - A failed approval submission retries the same decision.
 * - A thread that did not load, a lost connection and a changed thread load the thread again from the server ({@link AskAction.Reconnect}).
 * - Any other failure sends the last question again.
 */
export function recoveryOf(
  problem: AskProblem | undefined,
  state: { hasInterrupts: boolean; hasMessages: boolean },
): 'interrupts' | AskAction | undefined {
  if (!problem) return undefined
  if (state.hasInterrupts) return 'interrupts'
  if (problem.action === AskAction.Reconnect || !state.hasMessages) return AskAction.Reconnect
  return AskAction.Retry
}

type ThreadOptions = {
  api: AskApi
  accountId?: string | undefined
  draftId: (localId: string) => string
  getFields: () => AskFields
  getModel: () => ModelChoice | undefined
  reconnect: () => void
}

const isDemoApi = (api: AskApi): api is DemoApi => 'connection' in api

/** A chat instance keeps its thread ID when the first message creates the database row. */
function useAskThread({ api, accountId, draftId, getFields, getModel, reconnect }: ThreadOptions) {
  const aui = useAui()
  const localId = useAuiState((state) => state.threadListItem.id)
  const chatId = aui.threadListItem.getState().remoteId ?? draftId(localId)
  const keeper = useMemo(() => createErrorKeeper(), [])
  const connection = useMemo<ConnectConnectionAdapter>(() => {
    const live = fetchServerSentEvents(AskRoute.Chat, {
      credentials: 'same-origin',
      ...(accountId && { headers: { 'X-Expected-Account': accountId } }),
      cancelUrl: AskRoute.Cancel,
      reconnect: RECONNECT,
      fetchClient: keeper.fetchClient,
    })
    const transport = isDemoApi(api) ? api.connection : live
    return {
      ...createAskConnection(transport, () => aui.threadListItem.initialize(), getFields),
      async hydrate(_threadId, options) {
        const remoteId = aui.threadListItem.getState().remoteId
        if (!remoteId) return { messages: [], activeRun: null, interrupts: null }
        if (!isDemoApi(api) && live.hydrate) return live.hydrate(remoteId, options)
        const messages = (await api.listMessages(remoteId)).map((row) => row.message)
        return { messages, activeRun: null, interrupts: pendingThreadInterrupts(messages) ?? null }
      },
    }
  }, [aui, api, accountId, chatId, getFields, keeper])
  const chat = useChat<typeof approvalTools>({
    threadId: chatId,
    connection,
    persistence: true,
    tools: approvalTools,
    devtools: { name: 'Ask' },
  })
  useProductionChatDiagnostics(chatId, chat)
  const visibleMessages = useMemo(() => chat.messages.filter((message) => message.role !== 'activity'), [chat.messages])
  const online = useOnline()
  const failed = chat.error ?? chat.interruptErrors[0] ?? chat.interrupts.flatMap((item) => item.errors)[0]
  const problem = useMemo(
    () => (failed ? describeAskError(failed, keeper.last()) : undefined),
    [failed, keeper, online],
  )
  const hasInterrupts = chat.interrupts.length > 0 || chat.interruptErrors.length > 0
  const recovery = recoveryOf(problem, { hasInterrupts, hasMessages: visibleMessages.length > 0 })
  const recover = useMemo(
    () => () => {
      keeper.clear()
      if (recovery === 'interrupts') chat.retryInterrupts()
      else if (recovery === AskAction.Reconnect) reconnect()
      else void chat.reload()
    },
    [recovery, keeper, chat.retryInterrupts, chat.reload, reconnect],
  )
  /** A lost connection recovers by itself when the network comes back. */
  const wasOnline = useRef(online)
  useEffect(() => {
    const cameBack = online && !wasOnline.current
    wasOnline.current = online
    if (cameBack && recovery === AskAction.Reconnect) recover()
  }, [online, recovery, recover])
  /** A lost connection also recovers when the reader shows the tab again: a hidden tab can lose its connection while the computer sleeps. */
  useEffect(() => {
    if (recovery !== AskAction.Reconnect || problem?.failure !== AskFailure.Connection) return
    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) recover()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [recovery, problem, recover])
  const reconnecting = useSyncExternalStore(keeper.subscribe, keeper.stalled)
  const extras = useMemo(
    () =>
      new AskExtras(
        new Map(chat.interrupts.map((item) => [item.id, item.status])),
        problem,
        recover,
        !online,
        reconnecting,
      ),
    [chat.interrupts, problem, recover, online, reconnecting],
  )

  const throughParent = (parentId: string | null) => {
    if (parentId === null) return []
    const index = chat.messages.findIndex((message) => message.id === parentId)
    if (index < 0) throw new Error('The original message is missing. Open the thread again.')
    return chat.messages.slice(0, index + 1)
  }
  const send = (message: AppendMessage) =>
    chat.sendMessage(message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'))
  return useExternalStoreRuntime({
    messages: visibleMessages,
    convertMessage: toDisplayMessage,
    isLoading: chat.isHydrating,
    isRunning: chat.isLoading,
    isSendDisabled:
      chat.isHydrating || !!chat.interrupts.length || !getModel() || (!!problem && !visibleMessages.length),
    extras,
    setMessages: chat.setMessages,
    onNew: send,
    onEdit: async (message) => {
      chat.setMessages(throughParent(message.parentId))
      await send(message)
    },
    onReload: async (parentId) => {
      chat.setMessages(throughParent(parentId))
      await chat.reload()
    },
    onCancel: async () => chat.stop(),
    onRespondToToolApproval: ({ approvalId, approved }) => respondToAskApproval(chat.interrupts, approvalId, approved),
  })
}

export function useAskRuntime({
  api,
  accountId,
  model,
  settings,
  threadId,
  onThreadIdChange,
  getChatContext,
  onReconnect,
}: AskRuntimeOptions) {
  const current = useRef({ model, settings, getChatContext, onReconnect })
  current.current = { model, settings, getChatContext, onReconnect }
  const options = useMemo(() => {
    const ids = new Map<string, string>()
    const draftId = (localId: string) => {
      const id = ids.get(localId) ?? crypto.randomUUID()
      ids.set(localId, id)
      return id
    }
    const getModel = () => current.current.model
    return {
      api,
      accountId,
      draftId,
      getModel,
      reconnect: () => current.current.onReconnect(),
      getFields: () => ({
        model: current.current.model?.model ?? '',
        ...(current.current.model && { provider: current.current.model.provider }),
        settings: current.current.settings,
        ...current.current.getChatContext(),
      }),
      adapter: createThreadListAdapter(api, getModel, draftId),
    }
  }, [api, accountId])
  return useRemoteThreadListRuntime({
    runtimeHook: () => useAskThread(options),
    adapter: options.adapter,
    threadId,
    onThreadIdChange,
  })
}
