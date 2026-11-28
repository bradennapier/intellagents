/** @packageDocumentation Select saved account connections for new Ask messages. */
import { Link } from '@tanstack/react-router'
import { CONNECTOR_NAMES, type ConnectorId } from '../../shared/connectors'
import { ToolAccess, type ChatSettings } from '../../shared/chat-settings'
import type { ExplorerAccount } from '../data/account'
import { useAccountConnections } from '../data/connections'
import { setDockOpen } from '../shell/agent-context'

interface Props {
  account: ExplorerAccount | undefined
  selected: readonly ConnectorId[]
  toolAccess: ChatSettings['toolAccess']
  demo: boolean
  onSelect: (ids: ConnectorId[]) => void
  onManage: () => void
}

export function ConnectorSettings({ account, demo, selected, toolAccess, onSelect, onManage }: Props) {
  const connections = useAccountConnections(demo ? undefined : account)
  const services = connections.data?.filter((item) => item.status === 'connected').map((item) => item.id) ?? []
  return (
    <fieldset>
      <legend>Services for chat</legend>
      {demo ? (
        <p>Demo replies use sample data.</p>
      ) : (
        <>
          <p>Select the services Ask can use for your next message in any thread.</p>
          {connections.isError && (
            <p role="alert">
              Your connections could not load.{' '}
              <button type="button" onClick={() => void connections.refetch()}>
                Try again
              </button>
            </p>
          )}
          {[...new Set([...services, ...selected])].map((id) => (
            <label key={id} className="ask-setting-row">
              Use {CONNECTOR_NAMES[id]} in chat
              <input
                type="checkbox"
                checked={selected.includes(id)}
                disabled={!selected.includes(id) && toolAccess === ToolAccess.None}
                onChange={(event) =>
                  onSelect(event.target.checked ? [...selected, id] : selected.filter((value) => value !== id))
                }
              />
            </label>
          ))}
          <Link
            to="/settings"
            onClick={() => {
              onManage()
              setDockOpen(false)
            }}
          >
            Manage connected services in Settings
          </Link>
        </>
      )}
    </fieldset>
  )
}
