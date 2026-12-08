/**
 * The AI job routes of one project (spec settings-onboarding M5, `app/server/ai-jobs.ts`).
 * <agent>Both routes answer 403 to an account that is not an owner. `requestJson` keeps the message of a 502, so "Write summary" shows the model failure and not a gateway text.</agent>
 * @packageDocumentation
 */
import type { QueryClient } from '@tanstack/react-query'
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
import { requestJson } from './account'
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
