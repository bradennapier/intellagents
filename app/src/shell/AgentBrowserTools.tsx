import { useEffect } from 'react'
import { useExplorerAccount } from '../data/account'

/** Load the browser agent integration only when the browser offers it and a person is signed in. */
export function AgentBrowserTools() {
  const supported = typeof document !== 'undefined' && 'modelContext' in document && window.isSecureContext
  const account = useExplorerAccount(supported)
  const accountId = account.isSuccess ? account.data.id : undefined
  useEffect(() => {
    if (!supported || !accountId) return
    const registration = new AbortController()
    void import('../data/webmcp')
      .then(({ registerBrowserQueries }) => {
        if (!registration.signal.aborted) return registerBrowserQueries(accountId, registration.signal)
      })
      .catch(() => {
        if (registration.signal.aborted) return
        registration.abort()
        console.warn('The browser could not register the query and export tools.')
      })
    return () => registration.abort()
  }, [supported, accountId])
  return null
}
