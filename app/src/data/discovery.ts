import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ProjectSettingsInput } from '../../shared/contract'
import { type DiscoveryAnswer, discoveryAnswerSchema, DiscoveryPath, setupAnswerSchema } from '../../shared/discovery'
import { fetchJson } from './client'
import { projectKeys, saveProject } from './project-links'

/** Query keys of `GET /api/ai/discovery` and `GET /api/setup` (`app/server/discovery.ts`). */
export const discoveryKeys = { list: ['ai-discovery'] as const, setup: ['setup-state'] as const }

/** The time between reads of the list while a computer scans, so the list grows in front of the owner. */
const SCAN_REFRESH_MS = 3_000

/** True while the discovery scan of a computer runs. */
export const scanning = (answer: DiscoveryAnswer | undefined): boolean =>
  answer?.scans.some((scan) => scan.done_at === '') ?? false

/** The discovery list. It reads again each {@link SCAN_REFRESH_MS} while a computer scans. */
export function useDiscovery() {
  return useQuery({
    queryKey: discoveryKeys.list,
    queryFn: ({ signal }) => fetchJson(DiscoveryPath.List, discoveryAnswerSchema, { signal }),
    refetchInterval: (query) => (scanning(query.state.data) ? SCAN_REFRESH_MS : false),
    retry: false,
  })
}

/** `needsSetup` of this account. It never changes in a session, except by {@link finishSetup}. */
export function useSetupState(enabled: boolean) {
  return useQuery({
    queryKey: discoveryKeys.setup,
    queryFn: ({ signal }) => fetchJson(DiscoveryPath.Setup, setupAnswerSchema, { signal }),
    enabled,
    staleTime: Infinity,
    retry: false,
  })
}

/** Stores `setup_done_at`: the dialog does not open again by itself. */
export const finishSetup = () =>
  fetchJson(DiscoveryPath.Setup, setupAnswerSchema, { method: 'PUT', body: JSON.stringify({ done: true }) })

/**
 * Saves the ingest choice, the alias or the hidden state of one project, then updates the discovery list and the project list.
 * - The hidden state changes the rows of every query, so a change of it marks every cached query stale (as `ProjectVisibility.tsx` of M3 did).
 */
export function useProjectChange() {
  const client = useQueryClient()
  return async (project: string, input: Pick<ProjectSettingsInput, 'alias' | 'hidden' | 'ingest'>) => {
    const item = await saveProject(project, input)
    client.setQueryData<DiscoveryAnswer>(discoveryKeys.list, (answer) =>
      answer
        ? {
            ...answer,
            projects: answer.projects.map((entry) =>
              entry.project === project
                ? {
                    ...entry,
                    alias: item.alias ?? '',
                    hidden: item.hidden ?? false,
                    ingest: item.ingest ?? entry.ingest,
                  }
                : entry,
            ),
          }
        : answer,
    )
    if (input.hidden !== undefined) void client.invalidateQueries()
    else {
      void client.invalidateQueries({ queryKey: projectKeys.all })
      void client.invalidateQueries({ queryKey: discoveryKeys.list })
    }
    return item
  }
}
