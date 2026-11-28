/** @packageDocumentation Share account connection status between Settings and Ask. */
import { apiPath } from './api-path'
import { useQuery } from '@tanstack/react-query'
import { connectorListSchema } from '../../shared/connectors'
import { accountHeaders, requestJson, type ExplorerAccount } from './account'

export const CONNECTIONS_PATH = apiPath('/api/ai/connectors')

export function useAccountConnections(account: ExplorerAccount | undefined) {
  return useQuery({
    queryKey: ['account-connections', account?.id],
    enabled: !!account,
    queryFn: ({ signal }) => {
      if (!account) throw new Error('Sign in to see your connections.')
      return requestJson(CONNECTIONS_PATH, connectorListSchema, { signal, headers: accountHeaders(account.id) })
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  })
}
