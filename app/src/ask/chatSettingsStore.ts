import { apiPath } from '../data/api-path'
/** @packageDocumentation Keep live settings on the server and demo settings in this browser. */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_CHAT_PREFERENCES,
  SETTINGS_PATH,
  preferencesSchema,
  savedSettingsSchema,
  type ChatPreferences,
  type SavedSettings,
} from '../../shared/chat-settings'
import { accountHeaders, requestJson } from '../data/account'

const demoKey = 'idb.ask.demo.preferences.v1'
const legacyKey = 'idb.ask.preferences.v1'

function localPreferences(key: string) {
  const data = window.localStorage.getItem(key)
  return data === null ? null : preferencesSchema.parse(JSON.parse(data))
}

function readDemo() {
  try {
    return { preferences: localPreferences(demoKey) ?? DEFAULT_CHAT_PREFERENCES, error: null }
  } catch {
    return { preferences: DEFAULT_CHAT_PREFERENCES, error: 'Ask could not read the demo settings in this browser.' }
  }
}

export function useChatPreferences(accountId: string | undefined) {
  const demo = accountId === undefined
  const client = useQueryClient()
  const queryKey = ['ask-settings', accountId] as const
  const query = useQuery({
    queryKey,
    enabled: !demo,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => {
      if (!accountId) throw new Error('Sign in to load Ask settings.')
      return requestJson(apiPath(SETTINGS_PATH), savedSettingsSchema, { headers: accountHeaders(accountId), signal })
    },
  })
  const [local, setLocal] = useState(() => (demo ? readDemo() : { preferences: DEFAULT_CHAT_PREFERENCES, error: null }))
  const [storageError, setError] = useState<string | null>(local.error)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const [legacy] = useState(() => {
    if (demo) return null
    try {
      return localPreferences(legacyKey)
    } catch {
      return null
    }
  })
  useEffect(() => {
    if (!demo) return
    function reload(event: StorageEvent) {
      if (event.key !== null && event.key !== demoKey) return
      const state = readDemo()
      setLocal(state)
      setError(state.error)
    }
    window.addEventListener('storage', reload)
    return () => window.removeEventListener('storage', reload)
  }, [demo])

  async function applySaved(saved: SavedSettings) {
    await client.cancelQueries({ queryKey, exact: true })
    client.setQueryData(queryKey, saved)
  }

  const revision = query.data?.revision ?? null
  async function updatePreferences(next: ChatPreferences, expected = revision): Promise<boolean> {
    if (pending.current) return false
    pending.current = true
    setSaving(true)
    setError(null)
    try {
      const preferences = preferencesSchema.parse(next)
      if (accountId !== undefined) {
        const saved = await requestJson(apiPath(SETTINGS_PATH), savedSettingsSchema, {
          method: 'PUT',
          headers: accountHeaders(accountId),
          body: JSON.stringify({ preferences, revision: expected }),
        })
        await applySaved(saved)
      } else {
        window.localStorage.setItem(demoKey, JSON.stringify(preferences))
        setLocal({ preferences, error: null })
      }
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ask could not save your settings.')
      if (!demo) void query.refetch()
      return false
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  return {
    preferences: demo ? local.preferences : (query.data?.preferences ?? DEFAULT_CHAT_PREFERENCES),
    ready: demo || query.data !== undefined,
    saving,
    revision,
    updatePreferences,
    storageError: storageError ?? query.error?.message ?? null,
    legacy: query.data?.revision === null ? legacy : null,
    retry: () => void query.refetch(),
  }
}
