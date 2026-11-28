import { ClientDevtoolsBridge } from '@tanstack/ai-client/devtools'
import { AiDevtoolsPanel } from '@tanstack/react-ai-devtools/production'
import { useLayoutEffect } from 'react'
import { setChatBridge } from './chat-diagnostics'

const aiPlugin = 'tanstack-ai-devtools'

/** Relay AI events inside this window. The default event bus sends chat data to other tabs through BroadcastChannel. */
function relayAiEvent(event: Event) {
  if (!(event instanceof CustomEvent)) return
  const detail: unknown = event.detail
  if (!detail || typeof detail !== 'object' || !('pluginId' in detail) || detail.pluginId !== aiPlugin) return
  if (!('type' in detail) || typeof detail.type !== 'string' || !detail.type.startsWith(aiPlugin + ':')) return
  window.dispatchEvent(new CustomEvent(detail.type, { detail }))
}

export default function AiPanel() {
  useLayoutEffect(() => {
    const connection = new AbortController()
    const options = { signal: connection.signal }
    window.addEventListener('tanstack-dispatch-event', relayAiEvent, options)
    if (import.meta.env.PROD) {
      setChatBridge(
        (threadId, getSnapshot) =>
          new ClientDevtoolsBridge({
            hookId: 'ask-' + threadId,
            clientId: 'ask-' + threadId,
            threadId,
            metadata: { framework: 'react', hookName: 'useChat', outputKind: 'chat', name: 'Ask' },
            getSnapshot,
          }),
      )
    }
    return () => {
      setChatBridge()
      connection.abort()
    }
  }, [])
  return <AiDevtoolsPanel />
}
