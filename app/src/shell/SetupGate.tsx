import { lazy, Suspense, useState } from 'react'
import { useExplorerAccount } from '../data/account'
import { useDiscovery, useSetupState } from '../data/discovery'

/** The dialog loads only when it opens: most sessions never show it. */
const SetupDialog = lazy(() => import('../views/setup/SetupDialog'))

/**
 * Opens the setup dialog when `GET /api/setup` answers `needsSetup` (spec settings-onboarding M4): an owner of a new install that did not
 * finish or skip the setup. The answer does not change in a session, so the dialog opens once per page load at most.
 */
export function SetupGate() {
  const account = useExplorerAccount()
  const setup = useSetupState(account.isSuccess)
  const [closed, setClosed] = useState(false)
  if (closed || !setup.data?.needsSetup || !account.data) return null
  return (
    <Suspense fallback={null}>
      <SetupDialog accountId={account.data.id} onClose={() => setClosed(true)} />
    </Suspense>
  )
}

/** "Open setup" in Settings: the same dialog. Only an owner account sees the button. */
export function OpenSetupButton({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false)
  const discovery = useDiscovery()
  if (!discovery.data?.canChange) return null
  return (
    <>
      <button type="button" className="text-button" onClick={() => setOpen(true)}>
        Open setup
      </button>
      {open ? (
        <Suspense fallback={null}>
          <SetupDialog accountId={accountId} onClose={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  )
}
