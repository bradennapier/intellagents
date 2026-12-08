/** @packageDocumentation Manage the signed-in account and the services it can access. */
import { useState } from 'react'
import {
  CableIcon,
  CircleArrowUpIcon,
  FileTextIcon,
  FingerprintIcon,
  FolderGit2Icon,
  KeyRoundIcon,
  LogOutIcon,
  UserRoundIcon,
  WebhookIcon,
  type LucideIcon,
} from 'lucide-react'
import './settings.css'
import { signInMethodName } from '../../../shared/sign-in-method'
import { useEndSession } from '../../shell/BrowserSession'
import { useExplorerAccount } from '../../data/account'
import { Card } from '../../shell/Card'
import { OpenSetupButton } from '../../shell/SetupGate'
import { ViewHeader } from '../../shell/View'
import { UnfinishedDeletes } from '../session/DeleteSession'
import { AccountPasskeys } from './AccountPasskeys'
import { AccountConnections } from './AccountConnections'
import { AgentTokens } from './AgentTokens'
import { AiSettingsCards } from './AiSettings'
import { HookAnalysisSettings } from './HookAnalysisSettings'
import { ProjectSummariesSettings } from './ProjectSummariesSettings'
import { ProjectVisibility } from './ProjectVisibility'
import { UpdateSettings, useShowUpdates } from './UpdateSettings'

function SignOutButton() {
  const endSession = useEndSession()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function signOut() {
    setPending(true)
    setError('')
    try {
      const options = { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' } as const
      const response = await fetch('/auth/logout', { ...options, method: 'POST' })
      if (!response.ok && response.type !== 'opaqueredirect') throw new Error()
      const account = await fetch('/api/account', { ...options, headers: { Accept: 'application/json' } })
      if (account.status !== 401) throw new Error()
      endSession()
    } catch {
      setError('intellagents could not confirm sign-out. Try again.')
      setPending(false)
    }
  }
  return (
    <>
      <button type="button" className="text-button" disabled={pending} onClick={() => void signOut()}>
        <LogOutIcon aria-hidden="true" />
        {pending ? 'Signing out…' : 'Sign out'}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  )
}

function SectionTitle({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <h2 className="settings-title">
      <Icon aria-hidden="true" />
      {children}
    </h2>
  )
}

export function SettingsPage() {
  const account = useExplorerAccount()
  const showUpdates = useShowUpdates()
  return (
    <div className="view account-settings">
      <ViewHeader
        title="Settings"
        filters={false}
        intro={
          showUpdates
            ? 'Your account, your passkeys, your agent tokens, the services that Ask can use, the projects, the hook analysis and the updates of this install.'
            : 'Your account, your passkeys, your agent tokens, the services that Ask can use, the projects and the hook analysis of this install.'
        }
      />
      <UnfinishedDeletes />
      {account.isSuccess ? (
        <div className={showUpdates ? 'settings-grid settings-grid-updates' : 'settings-grid'}>
          <Card
            className="settings-identity"
            title={<SectionTitle icon={UserRoundIcon}>Account</SectionTitle>}
            actions={<SignOutButton />}
          >
            <dl className="account-details">
              <div>
                <dt>Signed in as</dt>
                <dd>{account.data.username}</dd>
              </div>
              {account.data.signInMethod && (
                <div>
                  <dt>Sign-in method</dt>
                  <dd>{signInMethodName(account.data.signInMethod)}</dd>
                </div>
              )}
            </dl>
            {account.data.mayConnectGoogle && (
              <div className="toolbar">
                <a className="text-button" href="/auth/google?connect=1">
                  Connect Google One Tap
                </a>
              </div>
            )}
          </Card>
          <Card className="settings-keys" title={<SectionTitle icon={FingerprintIcon}>Passkeys</SectionTitle>}>
            <AccountPasskeys key={account.data.id} accountId={account.data.id} />
          </Card>
          <Card className="settings-tokens" title={<SectionTitle icon={KeyRoundIcon}>Agent tokens</SectionTitle>}>
            <AgentTokens key={account.data.id} accountId={account.data.id} />
          </Card>
          <Card className="settings-services" title={<SectionTitle icon={CableIcon}>Connected services</SectionTitle>}>
            <AccountConnections key={account.data.id} account={account.data} />
          </Card>
          <Card
            className="settings-projects"
            title={<SectionTitle icon={FolderGit2Icon}>Projects</SectionTitle>}
            actions={<OpenSetupButton accountId={account.data.id} />}
          >
            <ProjectVisibility />
          </Card>
          <AiSettingsCards accountId={account.data.id} />
          <Card
            className="settings-summaries"
            title={<SectionTitle icon={FileTextIcon}>Project summaries</SectionTitle>}
          >
            <ProjectSummariesSettings />
          </Card>
          <Card className="settings-hooks" title={<SectionTitle icon={WebhookIcon}>Hook analysis</SectionTitle>}>
            <HookAnalysisSettings accountId={account.data.id} />
          </Card>
          {showUpdates ? (
            <Card className="settings-updates" title={<SectionTitle icon={CircleArrowUpIcon}>Updates</SectionTitle>}>
              <UpdateSettings />
            </Card>
          ) : null}
        </div>
      ) : account.isError ? (
        <p role="alert">
          Your account could not load. <a href="/auth/login?return=/settings">Sign in to intellagents</a>
        </p>
      ) : (
        <p role="status">Checking your account…</p>
      )}
    </div>
  )
}
