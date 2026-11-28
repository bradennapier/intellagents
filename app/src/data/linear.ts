/**
 * Loads ticket previews only when a reader requests them. Connection changes discard the browser cache.
 * @packageDocumentation
 */
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'
import { accountHeaders, useExplorerAccount } from './account'
import { LINEAR_ISSUE_PATH, linearIdentifierSchema, linearIssueResultSchema } from '../../shared/linear'

export const linearKeys = {
  all: ['linear-issue-preview'] as const,
  issue: (accountId: string | undefined, revision: number, identifier: string) =>
    [...linearKeys.all, accountId, revision, identifier] as const,
}
let connectionRevision = 0
const listeners = new Set<() => void>()
const clients = new Map<QueryClient, number>()
const CONNECTION_CHANGE_KEY = 'idb-linear-connection-change'

function discardPreviews(queryClients: Iterable<QueryClient>): void {
  connectionRevision += 1
  for (const client of queryClients) {
    void client.cancelQueries({ queryKey: linearKeys.all })
    client.removeQueries({ queryKey: linearKeys.all })
  }
  for (const listener of listeners) listener()
}

function onConnectionChange(event: StorageEvent): void {
  if (event.key === CONNECTION_CHANGE_KEY) discardPreviews(clients.keys())
}

/** Discards titles from the previous Linear connection before another account can supply previews. */
export function invalidateLinearPreviews(client: QueryClient): void {
  discardPreviews(new Set([client, ...clients.keys()]))
  try {
    // This signal contains no ticket data. Other tabs discard their own cached titles.
    window.localStorage.setItem(CONNECTION_CHANGE_KEY, crypto.randomUUID())
  } catch {
    // The current tab still discards previews if browser storage is unavailable.
  }
}

const subscribe = (client: QueryClient, listener: () => void) => {
  if (listeners.size === 0) window.addEventListener('storage', onConnectionChange)
  listeners.add(listener)
  clients.set(client, (clients.get(client) ?? 0) + 1)
  return () => {
    listeners.delete(listener)
    const count = (clients.get(client) ?? 1) - 1
    if (count === 0) clients.delete(client)
    else clients.set(client, count)
    if (listeners.size === 0) window.removeEventListener('storage', onConnectionChange)
  }
}

export function useLinearIssue(identifier: string, enabled: boolean) {
  const account = useExplorerAccount(enabled)
  const accountId = enabled && account.isSuccess && !account.isFetching ? account.data.id : undefined
  const client = useQueryClient()
  const onStoreChange = useCallback((listener: () => void) => subscribe(client, listener), [client])
  const revision = useSyncExternalStore(
    onStoreChange,
    () => connectionRevision,
    () => 0,
  )
  return useQuery({
    queryKey: linearKeys.issue(accountId, revision, identifier),
    queryFn: async ({ signal }) => {
      if (!accountId) throw new Error('Sign in to read ticket details.')
      const response = await fetch(`${LINEAR_ISSUE_PATH}${encodeURIComponent(identifier)}`, {
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', ...accountHeaders(accountId) },
      })
      const result = linearIssueResultSchema.safeParse(await response.json())
      if (!result.success) throw new Error('The ticket preview is not available. Open the ticket to read it.')
      return result.data
    },
    enabled: enabled && (!!accountId || account.isError),
    retry: false,
    staleTime: 60_000,
    gcTime: 0,
  })
}

const TICKET_ID = /^[A-Z]{2,10}-[1-9]\d{0,9}$/i
const REFERENCE_PREFIX = '#idb-linear-ticket/'

function linearTicketTarget(href: string | undefined): { identifier: string; workspace?: string } | undefined {
  if (!href) return undefined
  try {
    const url = new URL(href)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.hostname !== 'linear.app' ||
      url.username ||
      url.password ||
      url.port
    )
      return undefined
    const match = /^\/(?:([^/]+)\/)?issue\/([^/]+)(?:\/|$)/.exec(url.pathname)
    const parsed = linearIdentifierSchema.safeParse(match?.[2])
    return parsed.success
      ? { identifier: parsed.data, ...(match?.[1] ? { workspace: match[1].toLowerCase() } : {}) }
      : undefined
  } catch {
    return undefined
  }
}

/** Accepts Linear issue pages only. A similar host name or another service never becomes a Linear preview. */
export function linearTicketId(href: string | undefined): string | undefined {
  return linearTicketTarget(href)?.identifier
}

/** Two workspaces can give different tickets the same ID. Compare workspace slugs when both URLs specify one. */
export function differentLinearWorkspace(original: string | undefined, returned: string): boolean {
  const expected = linearTicketTarget(original)?.workspace
  const actual = linearTicketTarget(returned)?.workspace
  return Boolean(expected && actual && expected !== actual)
}

export function linearTicketReferenceId(href: string | undefined): string | undefined {
  if (!href?.startsWith(REFERENCE_PREFIX)) return undefined
  const identifier = href.slice(REFERENCE_PREFIX.length)
  return TICKET_ID.test(identifier) ? identifier.toUpperCase() : undefined
}

interface MarkdownNode {
  type: string
  value?: string
  url?: string
  children?: MarkdownNode[]
}

const SKIP_NODES = new Set([
  'link',
  'linkReference',
  'definition',
  'code',
  'inlineCode',
  'html',
  'image',
  'imageReference',
])

/** Converts plain ticket IDs into reference nodes. The renderer enables only configured Linear ticket prefixes. */
export function linearTicketReferences() {
  const walk = (node: MarkdownNode) => {
    if (!node.children || SKIP_NODES.has(node.type)) return
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text' || !child.value) {
        walk(child)
        return [child]
      }
      const matches = child.value.matchAll(/(?<![\p{L}\p{N}_/\-])([A-Z]{2,10}-[1-9]\d{0,9})(?![\p{L}\p{N}_\-])/giu)
      const pieces: MarkdownNode[] = []
      let start = 0
      for (const match of matches) {
        if (match.index > start) pieces.push({ type: 'text', value: child.value.slice(start, match.index) })
        pieces.push({
          type: 'link',
          url: `${REFERENCE_PREFIX}${match[0].toUpperCase()}`,
          children: [{ type: 'text', value: match[0] }],
        })
        start = match.index + match[0].length
      }
      if (!pieces.length) return [child]
      if (start < child.value.length) pieces.push({ type: 'text', value: child.value.slice(start) })
      return pieces
    })
  }
  return walk
}
