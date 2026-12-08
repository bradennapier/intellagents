/**
 * The AI job routes of one project (spec settings-onboarding M5, `app/server/ai-jobs.ts`).
 * <agent>Both routes answer 403 to an account that is not an owner. `requestJson` keeps the message of a 502, so "Write summary" shows the model failure and not a gateway text.</agent>
 * @packageDocumentation
 */
import type { QueryClient } from '@tanstack/react-query'
import { type AiCallHistory, type AiCallHistoryQuery, AiCallStatus } from '../../shared/ai-calls'
import {
  type ProjectAiInput,
  ProjectJobPath,
  PROJECT_SUMMARIES_PATH,
  PROJECT_SUMMARIES_STATUS_PATH,
  type ProjectSummary,
  projectSummaryBatchSchema,
  type ProjectSummaryBatch,
  projectSummarySchema,
  projectSummaryStatusSchema,
  type ProjectSummaryStatus,
} from '../../shared/ai-jobs'
import { type ProjectItem, projectItemSchema, ProjectKey, type ProjectList } from '../../shared/contract'
import { AiFeature } from '../../shared/providers'
import { requestJson } from './account'
import { fetchCallHistory } from './ai-calls'
import { apiPath } from './api-path'
import { projectKeys, projectPath } from './project-links'

/** Stores the AI job settings of one project (`*` = the defaults). Answers the item in the list shape. */
export const saveProjectAi = (project: string, input: ProjectAiInput): Promise<ProjectItem> =>
  requestJson(`${projectPath(project)}/${ProjectJobPath.Ai}`, projectItemSchema, {
    method: 'PUT',
    body: JSON.stringify(input),
  })

/** Writes one project summary with the model of the AI feature "Project summaries". */
export const writeProjectSummary = (project: string): Promise<ProjectSummary> =>
  requestJson(`${projectPath(project)}/${ProjectJobPath.Summary}`, projectSummarySchema, {
    method: 'POST',
    body: '{}',
  })

/** The query key of the projects that need a summary (Settings card "Project summaries"). */
export const summaryStatusKey = ['project-summaries', 'status'] as const

/** The projects that need a summary. Owner only: another account gets 403. */
export const fetchSummaryStatus = (signal?: AbortSignal): Promise<ProjectSummaryStatus> =>
  requestJson(apiPath(PROJECT_SUMMARIES_STATUS_PATH), projectSummaryStatusSchema, signal ? { signal } : {})

/** Starts one batch work item for each project. The answer comes at once. */
export const startSummaryBatch = (projects: string[]): Promise<ProjectSummaryBatch> =>
  requestJson(apiPath(PROJECT_SUMMARIES_PATH), projectSummaryBatchSchema, {
    method: 'POST',
    body: JSON.stringify({ projects }),
  })

/** The most call log pages that {@link countMissedSummaries} reads: 1000 rows, for a batch of at most 500 items. */
const MISSED_PAGES = 10

/**
 * Counts the items of an ended batch that wrote no summary: their call log row is not `done`.
 * - Reads the newest call log pages of "Project summaries" until it finds the row of each item.
 * - Reads once more after `wait` when a row is missing, then counts the rows that it found.
 * <agent>The live list drops an item before the queue writes its row (`AiCallQueue.execute`), so a read just after the batch can miss the last rows. Do not count from the "need a summary" list: a project with an active session goes back on it as soon as a new session line arrives.</agent>
 */
export async function countMissedSummaries(
  calls: ReadonlySet<string>,
  read: (query: AiCallHistoryQuery) => Promise<AiCallHistory> = (query) => fetchCallHistory(query),
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 1_000)),
): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    const found = new Map<string, string>()
    let before = ''
    for (let page = 0; page < MISSED_PAGES && found.size < calls.size; page += 1) {
      const history = await read({ feature: AiFeature.ProjectSummaries, status: '', project: '', before })
      for (const row of history.calls) if (calls.has(row.call_id)) found.set(row.call_id, row.status)
      if (!history.next) break
      before = history.next
    }
    if (found.size === calls.size || attempt > 0)
      return [...found.values()].filter((status) => status !== AiCallStatus.Done).length
    await wait()
  }
}

/** Puts a saved AI setting or a new summary into the cached project list, then marks the list stale. */
export function updateProjectCache(
  client: QueryClient,
  project: string,
  change: Pick<ProjectItem, 'ai'> | Pick<ProjectItem, 'summary'>,
): void {
  client.setQueryData<ProjectList>(projectKeys.all, (list) => {
    if (!list) return list
    if (project === ProjectKey.Defaults) return 'ai' in change ? { ...list, ai_defaults: change.ai } : list
    return {
      ...list,
      projects: list.projects.map((item) => (item.project === project ? { ...item, ...change } : item)),
    }
  })
  void client.invalidateQueries({ queryKey: projectKeys.all })
}
