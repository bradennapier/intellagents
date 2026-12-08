import type { ParamValue } from '../../data/catalog'
import { dataKeys, type QueryResult, queryClient, runSavedQuery } from '../../data/client'

/** The session-scoped saved queries of the reader. Each takes `node` or `session` and declares no global filter. */
export const SessionQuery = {
  Tree: 'session_tree',
  /** The agents of one Workflow run (`node` = the run id, or one of its agents): the workflow view, and a page that reads an agent the tree does not list. */
  WorkflowRuns: 'workflow_runs',
  /** The call that started a node, in its parent (`node`, `call`): the lineage line's "Started by" link and card. */
  SpawnCall: 'spawn_call',
  /** The prompt and response of each tree node, for the tree drawer's quick-look cards. The drawer loads it the first time it opens. */
  Previews: 'session_previews',
  /** Tool calls, errors, fresh tokens and cache reads of each tree node in time buckets (`session`, `step`): the tree drawer's range summary, overview strip and error marks. */
  TreeActivity: 'session_tree_activity',
  /** Every recorded step of a node (each reasoning step and tool call): the run trace's "Every step" view (`RunTrace.tsx` `RunSteps`). */
  RunTrace: 'session_run_trace',
  Transcript: 'session_transcript',
  Requests: 'session_requests',
  Timeline: 'session_timeline',
  Anatomy: 'session_anatomy',
  Search: 'session_search',
  Locate: 'part_locate',
  PartText: 'part_text',
  /** 1 when `session` belongs to a hidden project: the page then says why the session has no rows. */
  Hidden: 'session_hidden',
} as const
export type SessionQuery = (typeof SessionQuery)[keyof typeof SessionQuery]

/**
 * Runs a session-scoped query through the shared QueryClient, so a page loaded once comes from the cache.
 * <agent>These queries declare no filter params, so no projection is needed: the params go to `/api/query` as they are. Never pass a global filter here: the server refuses undeclared params.</agent>
 */
export function fetchSessionQuery(
  name: SessionQuery,
  params: Readonly<Record<string, ParamValue>>,
  page = 0,
): Promise<QueryResult> {
  return queryClient.query({
    queryKey: dataKeys.query(name, params, page),
    queryFn: ({ signal }) => runSavedQuery(name, params, page, signal),
  })
}
