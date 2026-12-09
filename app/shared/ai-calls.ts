/**
 * The AI call queue and the call log (spec ai-feature-followups M1): the values of `ai.calls` and the 3 owner routes.
 * <agent>Client and server code. The table is `stack/sql/102-ai-calls.sql`. The queue and the routes are `app/server/ai-calls.ts`. The page is `app/src/views/ai-calls/AiCallsPage.tsx`.</agent>
 * @packageDocumentation
 */
import { z } from 'zod'
import { AiFeature } from './providers'

/** How an AI call ended (`ai.calls.status`). */
export const AiCallStatus = {
  /** The model call finished and the work item ended with no error. */
  Done: 'done',
  /** The model call or the work item failed. `error` holds the reason. */
  Failed: 'failed',
  /** The time limit of the work item aborted the model call. */
  Timeout: 'timeout',
  /** An owner stopped the item, or Ask stopped its reply. A stopped item writes no result. */
  Stopped: 'stopped',
} as const
export type AiCallStatus = (typeof AiCallStatus)[keyof typeof AiCallStatus]

/** What started an AI call (`ai.calls.trigger`). */
export const AiCallTrigger = {
  /** A click on one item. The queue starts it before each waiting `batch` and `job` item. */
  User: 'user',
  /** A Settings batch. */
  Batch: 'batch',
  /** The 10-minute AI job (`runAiJobs`). */
  Job: 'job',
  /** A Test button. It never waits in the queue. */
  Test: 'test',
  /** An Ask reply. It never waits in the queue. */
  Ask: 'ask',
} as const
export type AiCallTrigger = (typeof AiCallTrigger)[keyof typeof AiCallTrigger]

/** The kind of thing that an AI call is about (`ai.calls.subject_kind`). */
export const AiCallSubject = {
  /** `subject_id` is a session ID. `project` is the project of the session. */
  Session: 'session',
  /** `subject_id` and `project` are the project name. */
  Project: 'project',
  /** `subject_id` is a hook key (`idb_hook_key`, `stack/sql/103-hook-keys.sql`). `project` is empty. */
  Hook: 'hook',
  /** `subject_id` is an Ask thread ID. `project` is empty. */
  Thread: 'thread',
  /** No subject. `subject_id` and `project` are empty. */
  None: 'none',
} as const
export type AiCallSubject = (typeof AiCallSubject)[keyof typeof AiCallSubject]

/** The kind of work of a queued item. The kind and the subject make the key: a second request with the key of a waiting or running item gets the result of that item. */
export const AiWorkKind = {
  /** The title of one session. The same call also writes the summary when the job wants both. */
  SessionTitle: 'session-title',
  /** The summary of one session, with no title. */
  SessionSummary: 'session-summary',
  /** The analysis of one hook key. Two copies of one hook share one item. */
  HookAnalysis: 'hook-analysis',
  /** The summary of one project. */
  ProjectSummary: 'project-summary',
} as const
export type AiWorkKind = (typeof AiWorkKind)[keyof typeof AiWorkKind]

/** The state of an item in the call queue. */
export const AiCallState = {
  /** The work runs. An Ask reply is always in this state. */
  Running: 'running',
  /** The item waits for one of the slots. */
  Waiting: 'waiting',
} as const
export type AiCallState = (typeof AiCallState)[keyof typeof AiCallState]

/** The routes of the AI calls page. Each route answers 403 ({@link AI_CALLS_OWNER_ONLY}) to an account that is not an owner. */
export const AiCallPath = {
  /** `GET`: the call log, newest first, {@link AI_CALL_PAGE} rows. Query: `feature`, `status`, `project` and the cursor `before`. */
  History: '/api/ai/calls',
  /** `GET`: the running and the waiting items. */
  Live: '/api/ai/calls/live',
  /** `POST` {@link AiCallStopRequest}: stops waiting and running items. */
  Stop: '/api/ai/calls/stop',
} as const
export type AiCallPath = (typeof AiCallPath)[keyof typeof AiCallPath]

/** The rows of one history page. */
export const AI_CALL_PAGE = 100

/** The 403 text of the AI call routes. The page shows it to an account that is not an owner. */
export const AI_CALLS_OWNER_ONLY = 'Only an owner can see AI calls.'

/** The 409 text that the caller of a stopped item gets. */
export const AI_CALL_STOPPED = 'An owner stopped this AI call.'

/** The name of each AI feature on the AI calls page. */
export const AI_FEATURE_LABEL: Readonly<Record<AiFeature, string>> = {
  [AiFeature.Ask]: 'Ask',
  [AiFeature.SessionNotes]: 'Session titles and summaries',
  [AiFeature.HookAnalysis]: 'Hook analysis',
  [AiFeature.ProjectSummaries]: 'Project summaries',
}

const count = z.coerce.number().nullable()

/** One `ai.calls` row. Times are ISO text in UTC: the server reads with `date_time_output_format: iso` (`app/server/clickhouse.ts`). */
export const aiCallRowSchema = z.object({
  call_id: z.string(),
  feature: z.string(),
  trigger: z.string(),
  status: z.string(),
  provider: z.string(),
  model: z.string(),
  subject_kind: z.string(),
  subject_id: z.string(),
  project: z.string(),
  account: z.string(),
  queued_at: z.string(),
  started_at: z.string(),
  finished_at: z.string(),
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count,
  cost: count,
  error_code: z.string(),
  error: z.string(),
})
export type AiCallRow = z.infer<typeof aiCallRowSchema>

/** The answer of `GET` {@link AiCallPath.History}. `next`: the `before` value of the next page, or `null` on the last page. */
export const aiCallHistorySchema = z.object({ calls: z.array(aiCallRowSchema), next: z.string().nullable() })
export type AiCallHistory = z.infer<typeof aiCallHistorySchema>

/** The query of `GET` {@link AiCallPath.History}. An empty value applies no filter. */
export const aiCallHistoryQuerySchema = z.object({
  feature: z.enum(AiFeature).or(z.literal('')).default(''),
  status: z.enum(AiCallStatus).or(z.literal('')).default(''),
  project: z.string().max(500).default(''),
  /** The `next` value of the page before. */
  before: z.string().max(200).default(''),
})
export type AiCallHistoryQuery = z.infer<typeof aiCallHistoryQuerySchema>

/** One item of the call queue. Times are ISO text. */
export const aiCallLiveSchema = z.object({
  call_id: z.string(),
  state: z.enum(AiCallState),
  /** The place in the queue, from 1. `null` for a running item. */
  position: z.number().int().nullable(),
  feature: z.enum(AiFeature),
  trigger: z.enum(AiCallTrigger),
  subject_kind: z.enum(AiCallSubject),
  subject_id: z.string(),
  project: z.string(),
  provider: z.string(),
  model: z.string(),
  batch_id: z.string(),
  queued_at: z.string(),
  /** `null` for a waiting item. */
  started_at: z.string().nullable(),
})
export type AiCallLive = z.infer<typeof aiCallLiveSchema>

/** The answer of `GET` {@link AiCallPath.Live}: the running items, then the waiting items in queue order. */
export const aiCallLiveListSchema = z.object({ calls: z.array(aiCallLiveSchema) })
export type AiCallLiveList = z.infer<typeof aiCallLiveListSchema>

/** The body of `POST` {@link AiCallPath.Stop}. With no `callIds` and no `batchId`, the server stops every waiting and running item. */
export const aiCallStopRequestSchema = z.strictObject({
  callIds: z.array(z.string().min(1).max(100)).max(1000).optional(),
  batchId: z.string().min(1).max(100).optional(),
})
export type AiCallStopRequest = z.infer<typeof aiCallStopRequestSchema>

/** The answer of `POST` {@link AiCallPath.Stop}: the number of items that the server stopped. */
export const aiCallStopResultSchema = z.object({ stopped: z.number().int() })
export type AiCallStopResult = z.infer<typeof aiCallStopResultSchema>
