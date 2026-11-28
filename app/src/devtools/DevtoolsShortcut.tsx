import { useHotkey } from '@tanstack/react-hotkeys'
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import './devtools.css'

const Panels = lazy(() => import('./Panels'))

/** Keep all launch controls out of the document until the shortcut opens the native dialog. */
export function DevtoolsShortcut() {
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  useHotkey(
    'Control+Alt+Meta+[KeyD]',
    (event) => {
      if (event.repeat || event.isComposing) return
      if (!open) previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setOpen((value) => !value)
    },
    { capture: true, ignoreInputs: false, requireReset: true },
  )

  // The AI event client stops sending after five unanswered connection attempts.
  // Acknowledge it before Ask starts. The AI panel installs its listener only while open.
  useLayoutEffect(() => {
    const acknowledge = () => window.dispatchEvent(new CustomEvent('tanstack-connect-success'))
    window.addEventListener('tanstack-connect', acknowledge)
    return () => window.removeEventListener('tanstack-connect', acknowledge)
  }, [])

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    return () => {
      element.close()
      previousFocus.current?.focus({ preventScroll: true })
    }
  }, [open])

  if (!open) return null
  return (
    <dialog
      ref={dialog}
      className="idb-devtools"
      aria-labelledby="idb-devtools-title"
      onCancel={(event) => {
        event.preventDefault()
        setOpen(false)
      }}
    >
      <header>
        <h2 id="idb-devtools-title">TanStack Devtools</h2>
        <button type="button" autoFocus onClick={() => setOpen(false)}>
          Close
        </button>
      </header>
      <Suspense fallback={<p role="status">Loading developer tools…</p>}>
        <Panels onClose={() => setOpen(false)} />
      </Suspense>
    </dialog>
  )
}
