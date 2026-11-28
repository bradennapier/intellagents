/** @packageDocumentation Manage saved-query access for the current account. */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { accountHeaders, requestJson } from '../../data/account'
import { useShownValue } from '../trends/useShownValue'
import './agent-tokens.css'

const path = '/api/account/agent-tokens'
const itemSchema = z.object({ id: z.string(), name: z.string(), createdAt: z.number(), expiresAt: z.number() })
const listSchema = z.object({ items: z.array(itemSchema) })
const createdSchema = z.object({ item: itemSchema, token: z.string() })
type IssuedToken = z.infer<typeof createdSchema>

export function AgentTokens({ accountId }: { accountId: string }) {
  const inputId = useId()
  const nameField = useRef<HTMLInputElement>(null)
  const copyButton = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const headers = accountHeaders(accountId)
  const { data, error, refetch } = useQuery({
    queryKey: ['agent-tokens', accountId],
    queryFn: ({ signal }) => requestJson(path, listSchema, { headers, signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
  })
  const items = useShownValue(data?.items ?? null, list)
  const [name, setName] = useState('')
  const [issued, setIssued] = useState<IssuedToken>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (issued) copyButton.current?.focus()
  }, [issued])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || issued) return
    setFailure('')
    setNotice('')
    setBusy(true)
    try {
      const result = await requestJson(path, createdSchema, { method: 'POST', headers, body: JSON.stringify({ name }) })
      setIssued(result)
      setName('')
      await refetch()
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Could not create the token.')
    } finally {
      setBusy(false)
    }
  }

  function dismiss(message: string) {
    setIssued(undefined)
    setFailure('')
    setNotice(message)
    nameField.current?.focus()
  }

  async function copy() {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued.token)
      dismiss('Token copied. Paste it into your agent’s secret store.')
    } catch {
      setFailure('The browser could not copy the token. Use Show once to copy it manually.')
    }
  }

  function showOnce() {
    if (!issued) return
    // A browser prompt stays outside the page and its navigation snapshots.
    window.prompt('Copy this token into your agent’s secret store before you close this window.', issued.token)
    dismiss('The token is hidden. Create a replacement if you need another copy.')
  }

  async function revoke(item: z.infer<typeof itemSchema>) {
    if (busy || !window.confirm(`Revoke “${item.name}”? Agents that use this token will lose access.`)) return
    setFailure('')
    setNotice('')
    setBusy(true)
    try {
      await requestJson(`${path}/${item.id}`, z.object({ revoked: z.literal(true) }), { method: 'DELETE', headers })
      if (issued?.item.id === item.id) setIssued(undefined)
      setNotice(`Revoked “${item.name}”.`)
      nameField.current?.focus()
      await refetch()
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Could not revoke the token.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="agent-tokens">
      <p>
        Give an agent read access to shared telemetry through saved queries, including session transcripts. Tokens
        expire after 30 days.
      </p>
      <form aria-label="Create an agent token" method="post" onSubmit={(event) => void create(event)}>
        <label htmlFor={inputId}>Token name</label>
        <div className="agent-token-controls toolbar">
          <input
            ref={nameField}
            id={inputId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            pattern=".*\S.*"
            maxLength={80}
            autoComplete="off"
            placeholder="e.g. Weekly usage report"
          />
          <button className="view-button" type="submit" disabled={busy || !!issued}>
            Create token
          </button>
        </div>
      </form>
      {issued && (
        <div className="agent-token-delivery">
          <strong>{issued.item.name} is ready</strong>
          <p>Copy the token now. After you close this step, you can only revoke it.</p>
          <div className="agent-token-controls toolbar">
            <button className="view-button" type="button" ref={copyButton} onClick={() => void copy()}>
              Copy token
            </button>
            <button className="text-button" type="button" onClick={showOnce}>
              Show once
            </button>
            <button className="text-button" type="button" onClick={() => dismiss('Token hidden.')}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
      <p role="status">{notice}</p>
      <div className="agent-token-list" ref={list}>
        {error ? (
          <>
            <p role="alert">{error.message}</p>
            <div className="toolbar">
              <button className="text-button" type="button" onClick={() => void refetch()}>
                Retry
              </button>
            </div>
          </>
        ) : !items ? (
          <p role="status">Loading tokens…</p>
        ) : !items.length ? (
          <p>You have no agent tokens.</p>
        ) : (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.name}</strong>
                  <small>
                    {item.expiresAt <= Date.now() ? 'Expired ' : 'Expires '}
                    <time dateTime={new Date(item.expiresAt).toISOString()}>
                      {new Date(item.expiresAt).toLocaleString()}
                    </time>
                  </small>
                </div>
                <button
                  className="text-button"
                  type="button"
                  aria-label={`Revoke ${item.name}`}
                  disabled={busy}
                  onClick={() => void revoke(item)}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
