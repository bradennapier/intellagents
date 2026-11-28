/** @packageDocumentation Load the verified account before reading personal data. */
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { passkeyPreferenceKey } from '../../shared/passkeys'

const accountSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  signInMethod: z.string().optional(),
  mayConnectGoogle: z.boolean().optional(),
})
export type ExplorerAccount = z.infer<typeof accountSchema>

export async function requestJson<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(init?.body && { 'Content-Type': 'application/json' }),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const result = z.object({ error: z.string() }).safeParse(await response.json().catch(() => null))
    throw new Error(result.success ? result.data.error : `The request failed (HTTP ${response.status}).`)
  }
  return schema.parse(await response.json())
}

export function useExplorerAccount(enabled = true) {
  return useQuery({
    queryKey: ['explorer-account'],
    queryFn: async ({ signal }) => {
      const account = await requestJson('/api/account', accountSchema, { signal })
      if (account.signInMethod && account.signInMethod !== 'passkey') {
        try {
          localStorage.removeItem(passkeyPreferenceKey)
        } catch {
          /* Storage is optional for sign-in. */
        }
      }
      return account
    },
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    gcTime: 0,
  })
}

export const accountHeaders = (id: string) => ({ 'X-Expected-Account': id })
