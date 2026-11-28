/** @packageDocumentation Enroll and manage this account's passkeys for the current host. */
import { useQuery } from '@tanstack/react-query'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { keepLastPasskey, passkeyRoutes } from '../../../shared/passkeys'
import { accountHeaders } from '../../data/account'
import { scopedTransition } from '../../shell/motion'
import './passkeys.css'

const passkeyList = z.array(
  z.object({
    id: z.string(),
    name: z.string().nullish(),
    createdAt: z.iso.datetime().nullish(),
    canRemove: z.boolean(),
  }),
)
class PasskeyRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

async function request(path: string, accountId: string, body: unknown = {}) {
  const result = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...accountHeaders(accountId) },
    body: JSON.stringify(body),
  })
  if (!result.ok) {
    const details = z.object({ error: z.string() }).safeParse(await result.json().catch(() => null))
    throw new PasskeyRequestError(
      result.status,
      details.success ? details.data.error : 'The passkey request failed. Try again.',
    )
  }
  return result
}

type Passkey = z.infer<typeof passkeyList>[number]
type EditMode = 'rename' | 'remove'

function PasskeyRow({
  item,
  open,
  busy,
  onOpen,
  onClose,
  onSave,
}: {
  item: Passkey
  open: boolean
  busy: boolean
  onOpen: () => void
  onClose: () => void
  onSave: (mode: EditMode, name: string) => void
}) {
  const panelId = useId()
  const [mode, setMode] = useState<EditMode>('rename')
  const [name, setName] = useState('')
  const nameField = useRef<HTMLInputElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const label = item.name || 'Passkey'

  useLayoutEffect(() => {
    if (open) (mode === 'rename' ? nameField.current : cancelButton.current)?.focus({ preventScroll: true })
  }, [open, mode])

  function edit(next: EditMode, trigger: HTMLButtonElement) {
    if (open && mode === next) {
      onClose()
      return
    }
    opener.current = trigger
    setMode(next)
    setName(label)
    onOpen()
  }

  return (
    <li>
      <div className="passkey-heading">
        <div>
          <strong>{label}</strong>
          {item.createdAt && (
            <small>
              Added{' '}
              <time dateTime={item.createdAt}>
                {new Date(item.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
              </time>
            </small>
          )}
          {!item.canRemove && <small id={'keep-key-' + item.id}>{keepLastPasskey}</small>}
        </div>
        <span className="passkey-actions toolbar">
          <button
            className="text-button"
            id={'manage-key-' + item.id}
            aria-label={`Rename ${label}`}
            aria-controls={panelId}
            aria-expanded={open && mode === 'rename'}
            type="button"
            disabled={busy}
            onClick={(e) => edit('rename', e.currentTarget)}
          >
            Rename
          </button>
          <button
            className="text-button"
            id={'remove-key-' + item.id}
            aria-label={`Remove ${label}`}
            aria-controls={panelId}
            aria-expanded={open && mode === 'remove'}
            aria-describedby={item.canRemove ? undefined : 'keep-key-' + item.id}
            type="button"
            disabled={busy || !item.canRemove}
            onClick={(e) => edit('remove', e.currentTarget)}
          >
            Remove
          </button>
        </span>
      </div>
      <div className="passkey-editor" id={panelId} inert={!open}>
        <div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (open && !busy) onSave(mode, name)
            }}
          >
            {mode === 'remove' ? (
              <p>Remove this passkey from intellagents?</p>
            ) : (
              <label>
                Passkey name
                <input ref={nameField} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <div className="passkey-actions toolbar">
              <button
                className="text-button"
                type="button"
                ref={cancelButton}
                disabled={busy}
                onClick={() => {
                  onClose()
                  opener.current?.focus({ preventScroll: true })
                }}
              >
                Cancel
              </button>
              <button
                className="text-button"
                type="submit"
                disabled={busy || (mode === 'remove' ? !item.canRemove : !name.trim())}
              >
                {mode === 'remove' ? 'Remove passkey' : 'Save name'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </li>
  )
}

export function AccountPasskeys({ accountId }: { accountId: string }) {
  const list = useQuery({
    queryKey: ['passkeys', accountId],
    retry: false,
    gcTime: 0,
    queryFn: async () => passkeyList.parse(await (await request(passkeyRoutes.list, accountId)).json()),
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const [notice, setNotice] = useState('')
  const [editingId, setEditingId] = useState<string>()
  const status = useRef<HTMLParagraphElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const supportsPasskeys =
    window.isSecureContext &&
    !!window.PublicKeyCredential?.parseCreationOptionsFromJSON &&
    !!window.PublicKeyCredential.prototype.toJSON

  async function change(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    setError(undefined)
    setNotice('')
    try {
      await action()
      setEditingId(undefined)
      await list.refetch()
      scopedTransition(status.current, () => setNotice(message))
      add.current?.focus()
    } catch (cause) {
      if (cause instanceof PasskeyRequestError && cause.status === 409) {
        setEditingId(undefined)
        await list.refetch()
        add.current?.focus()
      }
      setError(
        cause instanceof DOMException
          ? new Error('Your device did not finish adding the passkey. Try again.')
          : cause instanceof Error
            ? cause
            : new Error('The passkey request failed. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function register() {
    const options = await (await request(passkeyRoutes.register, accountId)).json()
    const credential = await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
    })
    if (!(credential instanceof PublicKeyCredential)) throw new Error('Your device did not create a passkey.')
    await request(passkeyRoutes.save, accountId, { response: credential.toJSON() })
  }

  const problem = error || list.error
  const needsSignIn = problem instanceof PasskeyRequestError && [401, 403].includes(problem.status)
  return (
    <div className="account-passkeys">
      <p>A passkey lets you sign in with your screen lock or security key.</p>
      <p>
        If you started with Google, you can still sign in with Google. If you started with email setup, add a backup
        passkey on another device or security key.
      </p>
      {problem && (
        <p role="alert">
          {problem.message} {needsSignIn && <a href="/auth/login?return=/settings">Sign in again</a>}
        </p>
      )}
      {list.isError && !needsSignIn && (
        <div className="toolbar">
          <button className="text-button" type="button" onClick={() => void list.refetch()}>
            Check passkeys again
          </button>
        </div>
      )}
      {list.isPending && <p role="status">Checking passkeys…</p>}
      {list.isSuccess && !needsSignIn && (
        <>
          {list.data.length > 0 && (
            <ul aria-label="Your passkeys">
              {list.data.map((item) => (
                <PasskeyRow
                  key={item.id}
                  item={item}
                  open={editingId === item.id}
                  busy={busy}
                  onOpen={() => setEditingId(item.id)}
                  onClose={() => setEditingId(undefined)}
                  onSave={(mode, name) =>
                    void change(
                      () =>
                        mode === 'remove'
                          ? request(passkeyRoutes.remove, accountId, { id: item.id })
                          : request(passkeyRoutes.rename, accountId, { id: item.id, name }),
                      mode === 'remove' ? 'Passkey removed.' : 'Passkey renamed.',
                    )
                  }
                />
              ))}
            </ul>
          )}
          {supportsPasskeys ? (
            <div className="toolbar">
              <button
                ref={add}
                type="button"
                className="view-button"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) void change(register, 'Passkey added. You can now use it to sign in.')
                }}
              >
                Add a passkey
              </button>
            </div>
          ) : (
            <p>This browser cannot add a passkey. Open Settings in a browser that supports passkeys.</p>
          )}
        </>
      )}
      <p ref={status} role="status" className="passkey-status">
        {busy ? 'Completing your request…' : notice}
      </p>
    </div>
  )
}
