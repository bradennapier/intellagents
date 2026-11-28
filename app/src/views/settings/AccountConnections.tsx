/**
 * Connects services for the verified account.
 * @packageDocumentation
 */
import { ExternalLinkIcon, RefreshCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { CONNECTOR_NAMES, ConnectorId, connectResultSchema, type ConnectorStatus } from '../../../shared/connectors'
import { savedSettingsSchema } from '../../../shared/chat-settings'
import { accountHeaders, requestJson, type ExplorerAccount } from '../../data/account'
import './connections.css'
import { invalidateLinearPreviews } from '../../data/linear'
import { CONNECTIONS_PATH, useAccountConnections } from '../../data/connections'

const statusLabels = {
  connected: 'Connected',
  disconnected: 'Disconnected',
  'setup-required': 'Server setup required',
} as const satisfies Record<ConnectorStatus['status'], string>

type Action = { type: 'connect' | 'disconnect' | 'import'; id: ConnectorId }
type SignIn = { id: ConnectorId; url: string }

export function AccountConnections({ account }: { account: ExplorerAccount }) {
  const queryClient = useQueryClient()
  const { data: items, isFetching: loading, error: loadError, refetch } = useAccountConnections(account)
  const [action, setAction] = useState<Action>()
  const [signIn, setSignIn] = useState<SignIn>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pendingId = signIn?.id

  useEffect(() => {
    const refresh = () => {
      void refetch()
      invalidateLinearPreviews(queryClient)
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refetch, queryClient])

  useEffect(() => {
    if (!pendingId || !items?.some((item) => item.id === pendingId && item.status === 'connected')) return
    setSignIn(undefined)
    setNotice(`${CONNECTOR_NAMES[pendingId]} connected. You can now select it in Ask settings.`)
  }, [pendingId, items])

  async function changeConnection(next: Action) {
    if (next.id === ConnectorId.Linear) invalidateLinearPreviews(queryClient)
    setAction(next)
    setSignIn(undefined)
    setError('')
    setNotice('')
    const name = CONNECTOR_NAMES[next.id]
    try {
      if (next.type === 'connect') {
        const { authorizationUrl } = await requestJson(`${CONNECTIONS_PATH}/${next.id}/connect`, connectResultSchema, {
          headers: accountHeaders(account.id),
          method: 'POST',
          body: '{}',
        })
        setSignIn({ id: next.id, url: authorizationUrl })
      } else if (next.type === 'import') {
        await requestJson(`${CONNECTIONS_PATH}/${next.id}/import`, z.object({ ok: z.literal(true) }), {
          headers: accountHeaders(account.id),
          method: 'POST',
          body: JSON.stringify({ consent: true }),
        })
        setNotice(`${name} moved to your account. You can now select it in Ask settings.`)
        await refetch()
      } else {
        const result = await requestJson(
          `${CONNECTIONS_PATH}/${next.id}`,
          z.object({ ok: z.literal(true), settings: savedSettingsSchema }),
          { headers: accountHeaders(account.id), method: 'DELETE' },
        )
        const key = ['ask-settings', account.id]
        await queryClient.cancelQueries({ queryKey: key, exact: true })
        queryClient.setQueryData(key, result.settings)
        setNotice(`${name} disconnected from your intelligents account.`)
        await refetch()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `intelligents could not update the connection to ${name}.`)
    } finally {
      setAction(undefined)
    }
  }

  return (
    <div className="account-connections">
      <p>Choose which services Ask can use in Ask settings. Linear also supplies ticket previews.</p>
      <ul aria-busy={loading} role="list">
        {items?.map((item) => {
          const name = CONNECTOR_NAMES[item.id]
          const ready = signIn?.id === item.id && item.status === 'disconnected'
          const callback = new URL(item.redirectUri)
          const differentHost = callback.origin !== window.location.origin
          const signInUnavailable = differentHost || !window.isSecureContext
          return (
            <li key={item.id} className="service-card">
              <header className="service-head">
                <strong>{name}</strong>
                <span className="connection-state" data-state={item.status}>
                  {statusLabels[item.status]}
                </span>
              </header>
              <div className="service-body">
                <details className="disclose connection-info">
                  <summary>Requested permissions</summary>
                  <code>{item.requestedScope}</code>
                </details>
                {item.canImport && (
                  <p>
                    This browser holds an earlier {name} connection. Move it to {account.username} to use it across
                    browsers.
                  </p>
                )}
                {item.detail && <p>{item.detail}</p>}
                {differentHost && (
                  <p>
                    This service uses a fixed callback address.{' '}
                    <a href={new URL('/settings', callback.origin).href}>
                      Manage {name} at {callback.host}
                    </a>
                  </p>
                )}
                {item.status === 'disconnected' && !differentHost && !window.isSecureContext && (
                  <p>Open Settings with HTTPS to start a secure sign-in.</p>
                )}
                {item.detail && (
                  <p>
                    Register this callback address with {name}.<code>{item.redirectUri}</code>
                  </p>
                )}
              </div>
              <footer className="service-foot toolbar">
                {item.status === 'connected' ? (
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Disconnect ${name}`}
                    disabled={!!action}
                    onClick={() => void changeConnection({ type: 'disconnect', id: item.id })}
                  >
                    {action?.id === item.id ? 'Disconnecting…' : 'Disconnect'}
                  </button>
                ) : (
                  item.status === 'disconnected' && (
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`${ready ? 'Restart sign-in for' : 'Connect'} ${name}`}
                      disabled={!!action || signInUnavailable}
                      onClick={() => void changeConnection({ type: 'connect', id: item.id })}
                    >
                      {action?.id === item.id ? 'Starting…' : ready ? 'Restart sign-in' : 'Connect'}
                    </button>
                  )
                )}
                {item.canImport && (
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Move the ${name} connection to my account`}
                    disabled={!!action}
                    onClick={() => void changeConnection({ type: 'import', id: item.id })}
                  >
                    Move to my account
                  </button>
                )}
                {ready && (
                  <a className="text-button" href={signIn.url} target="_blank" rel="noopener noreferrer">
                    Continue to {name}
                    <span className="visually-hidden"> in a new tab</span> <ExternalLinkIcon aria-hidden />
                  </a>
                )}
              </footer>
            </li>
          )
        })}
      </ul>
      {(error || loadError) && <p role="alert">{error || loadError?.message}</p>}
      <p role="status">
        {loading
          ? 'Checking connections…'
          : signIn
            ? `Continue to ${CONNECTOR_NAMES[signIn.id]} to sign in. Return here when you finish.`
            : notice}
      </p>
      <div className="connections-foot">
        <details className="disclose connection-info">
          <summary>How connections work</summary>
          <p>
            intelligents encrypts your credentials. Your connections follow your account across browsers. People who can
            open a thread can read its saved results.
          </p>
          <p>
            Disconnect removes the service from your account and Ask settings. To revoke access at the provider, open
            its account settings.
          </p>
        </details>
        <div className="toolbar">
          <button
            type="button"
            className="text-button ask-connector-refresh"
            disabled={loading || !!action}
            onClick={() => void refetch()}
          >
            <RefreshCwIcon aria-hidden />
            Refresh connections
          </button>
        </div>
      </div>
    </div>
  )
}
