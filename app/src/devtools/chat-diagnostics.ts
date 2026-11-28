import type { ClientDevtoolsBridge } from '@tanstack/ai-client/devtools'
import type { UseChatReturn } from '@tanstack/ai-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'

type ChatState = Pick<
  UseChatReturn,
  'messages' | 'status' | 'isLoading' | 'isSubscribed' | 'connectionStatus' | 'sessionGenerating' | 'runId'
>
type BridgeFactory = (threadId: string, snapshot: () => object) => ClientDevtoolsBridge<object>

const subscribers = new Set<() => void>()
let createBridge: BridgeFactory | undefined

function subscribe(notify: () => void) {
  subscribers.add(notify)
  return () => subscribers.delete(notify)
}

export function setChatBridge(factory?: BridgeFactory) {
  createBridge = factory
  for (const notify of subscribers) notify()
}

const getFactory = () => createBridge

/** useChat supplies its own bridge in development. In production, share only the open thread while someone inspects it. */
export function useProductionChatDiagnostics(threadId: string, chat: ChatState) {
  const factory = useSyncExternalStore(subscribe, getFactory)
  const bridge = useRef<ClientDevtoolsBridge<object> | null>(null)
  const state = useRef<object>({})
  const { messages, status, isLoading, isSubscribed, connectionStatus, sessionGenerating, runId } = chat

  useEffect(() => {
    if (!factory) {
      state.current = {}
      return
    }
    state.current = {
      messages,
      status,
      isLoading,
      isSubscribed,
      connectionStatus,
      sessionGenerating,
      activeRunIds: runId ? [runId] : [],
    }
    bridge.current?.emitSnapshot()
  }, [factory, messages, status, isLoading, isSubscribed, connectionStatus, sessionGenerating, runId])

  useEffect(() => {
    if (!factory) return
    const active = factory(threadId, () => state.current)
    bridge.current = active
    active.emitRegistered()
    active.emitSnapshot()
    return () => {
      active.dispose()
      bridge.current = null
    }
  }, [factory, threadId])
}
