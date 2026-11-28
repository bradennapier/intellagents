/** @packageDocumentation Open remote MCP tools for one chat run and close the transports when the run ends. */
import type { IncomingMessage } from 'node:http'
import type { AnyServerTool } from '@tanstack/ai'
import { createMCPClient, type MCPClient } from '@tanstack/ai-mcp'
import { ToolAccess, type ChatSettings } from '../shared/chat-settings'
import { CONNECTOR_NAMES, type ConnectorId } from '../shared/connectors'
import { endpoints } from './connector-oauth'
import { digest, type ConnectorStore } from './connector-store'
import { connectorFetch, connectorOwner, connectorStore } from './connectors'
import { RequestError } from './errors'

// New or unclassified operations need approval. Only these known lookups can run in read-only mode.
const readNames: Record<ConnectorId, ReadonlySet<string>> = {
  linear: new Set([
    'get_issue',
    'list_issues',
    'list_comments',
    'list_teams',
    'get_team',
    'list_projects',
    'get_project',
    'list_cycles',
    'list_users',
    'get_user',
    'get_document',
    'list_documents',
    'search_documentation',
    'list_issue_statuses',
    'list_issue_labels',
  ]),
  github: new Set([
    'get_me',
    'get_commit',
    'get_file_contents',
    'list_commits',
    'list_branches',
    'list_issues',
    'issue_read',
    'list_pull_requests',
    'pull_request_read',
    'search_issues',
    'search_pull_requests',
    'search_repositories',
    'search_code',
    'get_latest_release',
    'list_releases',
  ]),
  slack: new Set([
    'slack_search_messages',
    'slack_search_all',
    'slack_search_channels',
    'slack_search_users',
    'slack_read_channel',
    'slack_read_thread',
    'slack_get_user_info',
    'slack_list_user_channels',
  ]),
  cloudflare: new Set(['search']),
}
type Access = ChatSettings['toolAccess']
interface RunConnectors {
  tools: AnyServerTool[]
  binding: string
  close: () => Promise<void>
}

export async function openConnectorTools(
  req: IncomingMessage,
  ids: readonly ConnectorId[],
  access: Access,
  signal: AbortSignal,
  db?: ConnectorStore,
  fetcher = fetch,
): Promise<RunConnectors> {
  if (!ids.length || access === ToolAccess.None) return { tools: [], binding: '', close: async () => {} }
  const store = db ?? connectorStore()
  const owner = connectorOwner(req)
  const clients: MCPClient[] = []
  const tools: AnyServerTool[] = []
  const revisions: string[] = []
  const close = async () => {
    await Promise.allSettled(clients.splice(0).map((client) => client.close()))
  }
  try {
    for (const id of [...ids].sort()) {
      const name = CONNECTOR_NAMES[id]
      const revision = store.revision(owner, id)
      if (!revision) throw new RequestError(`Connect ${name} for your account or remove it from Chat settings.`, 409)
      revisions.push(id, revision)
      const authenticated = connectorFetch(store, owner, id, revision, signal, fetcher)
      const readOnly = (tool: { name: string; annotations?: { readOnlyHint?: boolean | undefined } | undefined }) =>
        readNames[id].has(tool.name) && tool.annotations?.readOnlyHint !== false
      try {
        const client = await createMCPClient({
          name: 'intellagents',
          prefix: 'connector_' + id,
          transport: { type: 'http', url: endpoints[id], fetch: authenticated },
          requestOptions: { timeout: 30_000 },
          toolFilter: (tool) => access === ToolAccess.Full || readOnly(tool),
          needsApproval: (tool) => !readOnly(tool),
        })
        clients.push(client)
        tools.push(...(await client.tools({ lazy: true, signal })))
      } catch {
        throw new RequestError(
          `Could not load tools from ${name}. Check the connection in intellagents Settings and reconnect if needed.`,
          502,
        )
      }
    }
    return { tools, binding: digest(JSON.stringify([owner, ...revisions])), close }
  } catch (error) {
    await close()
    throw error
  }
}
