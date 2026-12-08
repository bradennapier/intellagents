/**
 * The AI job settings of each project, and the project summary (spec settings-onboarding M5).
 * <agent>Client and server code. The columns are in `stack/sql/101-ai-jobs.sql`. The job runner is `app/server/ai-jobs.ts`.</agent>
 * @packageDocumentation
 */
import { z } from 'zod'
import type { NoteKind } from './contract'
import { type ModelChoice, modelChoiceSchema } from './providers'

/** The session title job of a project (`ai.projects.ai_titles`). */
export const TitleMode = {
  /** The value of the `*` row. The `*` row itself never stores it ({@link AI_JOB_DEFAULTS}). */
  Inherit: 'inherit',
  Off: 'off',
  /** Titles only the sessions with no title from any source: Ask, T3 Code, Claude Desktop, Antigravity or another. */
  Missing: 'missing',
  /** Also titles the sessions with a title. The AI title then shows first (`idb.session_meta_preferred`). */
  All: 'all',
} as const
export type TitleMode = (typeof TitleMode)[keyof typeof TitleMode]

/**
 * The session summary switch (`ai_summaries`) and the hook analysis switch (`hook_analysis`) of a project.
 * - Since spec ai-feature-followups M4, no job reads `ai_summaries`: session summaries run on request. The value stays in the store.
 * - Since spec ai-feature-followups M3, no job reads `hook_analysis`: hook analysis runs on request. The value stays in the store.
 */
export const JobSwitch = {
  /** The value of the `*` row. */
  Inherit: 'inherit',
  Off: 'off',
  On: 'on',
} as const
export type JobSwitch = (typeof JobSwitch)[keyof typeof JobSwitch]

/** The stored AI job settings of one `ai.projects` row. */
export const projectAiSchema = z.object({
  ai_titles: z.enum(TitleMode),
  ai_summaries: z.enum(JobSwitch),
  /** The model of the titles and summaries of this project. `null`: the model of the AI feature "Session titles and summaries". */
  ai_model: modelChoiceSchema.nullable(),
  /**
   * The old hook analysis switch. The store keeps the value, and no code reads it: an owner starts each hook analysis (spec ai-feature-followups M3).
   */
  hook_analysis: z.enum(JobSwitch),
})
export type ProjectAi = z.infer<typeof projectAiSchema>

/** The settings of a project with no row, or with no AI settings: each value follows the `*` row. */
export const INHERIT_AI: ProjectAi = {
  ai_titles: TitleMode.Inherit,
  ai_summaries: JobSwitch.Inherit,
  ai_model: null,
  hook_analysis: JobSwitch.Inherit,
}

/**
 * The defaults of the app. They apply when the `*` row stores `inherit`: a row from before `101-ai-jobs.sql`, or one that the owner never saved.
 */
export const AI_JOB_DEFAULTS: ProjectAi = {
  ai_titles: TitleMode.Missing,
  ai_summaries: JobSwitch.Off,
  ai_model: null,
  hook_analysis: JobSwitch.Off,
}

/** The error text of a `*` save with `inherit` or a model. */
export const DEFAULTS_AI_RULE =
  'The defaults cannot inherit, and they cannot hold a model. Set the model of each AI feature in Settings, AI features.'

/**
 * `PUT /api/ai/projects/<project>/ai` body. Each field is optional: the server keeps the stored value of a field that the body does not have.
 * - The `*` row refuses `inherit` and a model ({@link DEFAULTS_AI_RULE}).
 */
export const projectAiInputSchema = projectAiSchema.partial()
export type ProjectAiInput = z.infer<typeof projectAiInputSchema>

/** The {@link projectAiInputSchema} rule of the `*` row. */
export const defaultsAiInputSchema = projectAiInputSchema.refine(
  (input) =>
    input.ai_titles !== TitleMode.Inherit &&
    input.ai_summaries !== JobSwitch.Inherit &&
    input.hook_analysis !== JobSwitch.Inherit &&
    !input.ai_model,
  DEFAULTS_AI_RULE,
)

/** The `*` row with {@link AI_JOB_DEFAULTS} in place of each `inherit`, and no model. */
export function resolvedDefaults(star: ProjectAi | undefined): ProjectAi {
  const row = star ?? INHERIT_AI
  return {
    ai_titles: row.ai_titles === TitleMode.Inherit ? AI_JOB_DEFAULTS.ai_titles : row.ai_titles,
    ai_summaries: row.ai_summaries === JobSwitch.Inherit ? AI_JOB_DEFAULTS.ai_summaries : row.ai_summaries,
    ai_model: null,
    hook_analysis: row.hook_analysis === JobSwitch.Inherit ? AI_JOB_DEFAULTS.hook_analysis : row.hook_analysis,
  }
}

/** The settings in effect for one project: its own values, else the resolved `*` row ({@link resolvedDefaults}). */
export function effectiveAi(own: ProjectAi | undefined, defaults: ProjectAi): ProjectAi {
  const row = own ?? INHERIT_AI
  return {
    ai_titles: row.ai_titles === TitleMode.Inherit ? defaults.ai_titles : row.ai_titles,
    ai_summaries: row.ai_summaries === JobSwitch.Inherit ? defaults.ai_summaries : row.ai_summaries,
    ai_model: row.ai_model,
    hook_analysis: row.hook_analysis === JobSwitch.Inherit ? defaults.hook_analysis : row.hook_analysis,
  }
}

/** The model of the titles and session summaries of a project: its own model, else the feature model. `null`: the title job skips the project, and a summary request gets 409. */
export const notesModel = (own: ProjectAi | undefined, feature: ModelChoice | null): ModelChoice | null =>
  own?.ai_model ?? feature

/**
 * The start of the `ai.notes` ID of each job note: the titles of the title job, and the session summaries of the job before spec ai-feature-followups M4 and of "Write summary".
 * - The notes list of Saved and of the command palette leaves these notes out (`app/server/store.ts` `listNotes`). Session titles and summaries still show them.
 */
export const JOB_NOTE_PREFIX = 'job-'

/** The fixed `ai.notes` ID of a job note: one for each session and kind. The title job never repeats an attempt. "Write summary" replaces the summary row. */
export const attemptNoteId = (kind: typeof NoteKind.Title | typeof NoteKind.Summary, sessionId: string): string =>
  `${JOB_NOTE_PREFIX}${kind}-${sessionId}`

/** The newest project summary (`ai.project_summaries`). */
export const projectSummarySchema = z.object({
  summary: z.string(),
  model: z.string(),
  created_at: z.string(),
})
export type ProjectSummary = z.infer<typeof projectSummarySchema>

/** The paths of one project. The "no project" row uses `(none)`, as `PUT /api/ai/projects/<project>` does. */
export const ProjectJobPath = {
  /** `PUT`: the AI job settings ({@link projectAiInputSchema}). The answer is the project item. */
  Ai: 'ai',
  /** `POST`: writes one project summary. The answer is the {@link ProjectSummary}. */
  Summary: 'summary',
} as const
export type ProjectJobPath = (typeof ProjectJobPath)[keyof typeof ProjectJobPath]

/** `GET`: {@link ProjectSummaryStatus}. Owner only. Spec ai-feature-followups M5. */
export const PROJECT_SUMMARIES_STATUS_PATH = '/api/ai/projects/summaries/status'
/** `POST` {@link ProjectSummaryBatchRequest}: starts one batch work item for each project. Owner only. The answer is a {@link ProjectSummaryBatch}. */
export const PROJECT_SUMMARIES_PATH = '/api/ai/projects/summaries'

/** The 403 text of the project summary routes for an account that is not an owner. */
export const PROJECT_SUMMARIES_OWNER_ONLY = 'Only an owner can summarize projects.'

/** Why a project needs a summary. */
export const SummaryNeed = {
  /** The project has sessions and no summary. */
  Missing: 'missing',
  /** The newest session line is newer than the newest summary. */
  Stale: 'stale',
} as const
export type SummaryNeed = (typeof SummaryNeed)[keyof typeof SummaryNeed]

/** The projects that need a summary, newest activity first. A hidden project is not in the list. */
export const projectSummaryStatusSchema = z.object({
  projects: z.array(
    z.object({
      project: z.string(),
      alias: z.string(),
      need: z.enum(SummaryNeed),
      sessions: z.number(),
    }),
  ),
})
export type ProjectSummaryStatus = z.infer<typeof projectSummaryStatusSchema>

export const projectSummaryBatchRequestSchema = z.strictObject({
  projects: z.array(z.string().max(500)).min(1).max(500),
})
export type ProjectSummaryBatchRequest = z.infer<typeof projectSummaryBatchRequestSchema>

/** The answer of the batch route. `count` is the number of work items. It can be less than the request: the server skips a project that needs no summary. */
export const projectSummaryBatchSchema = z.object({ batchId: z.string(), count: z.number().int() })
export type ProjectSummaryBatch = z.infer<typeof projectSummaryBatchSchema>

/** `GET`: {@link FeaturesAvailable} of the signed-in account. Query: `project`. */
export const FEATURES_AVAILABLE_PATH = '/api/ai/features/available'

/** The AI features that the signed-in account can start on the page of one project. It holds no model name. */
export const featuresAvailableSchema = z.object({
  /** True for an owner when the project has a session summary model: its own model, else the feature model ({@link notesModel}). */
  sessionSummary: z.boolean(),
})
export type FeaturesAvailable = z.infer<typeof featuresAvailableSchema>

/** `POST`: writes the summary of one session and answers the note. Owner only. */
export const sessionSummaryPath = (sessionId: string): `/api/ai/sessions/${string}/summary` =>
  `/api/ai/sessions/${encodeURIComponent(sessionId)}/summary`

/** The 404 text of a session summary request for a session with no prompt and no answer that `reader` can see. */
export const NO_SESSION_TEXT = 'This session has no text to summarize.'
/** The 409 text of a session summary request when the project and the AI feature "Session titles and summaries" have no model. */
export const SESSION_SUMMARY_MODEL_NOT_SET =
  'Session summaries have no model. An owner can choose one in Settings, AI features.'
/** The 403 text of a session summary request from an account that is not an owner. */
export const SESSION_SUMMARY_OWNER_ONLY = 'Only an owner can write a session summary.'

/** The text of the 409 answer of "Write summary" for a project with no ingested session. */
export const NO_SESSIONS_FOR_SUMMARY = 'This project has no ingested sessions, so it has no summary.'
/** The text of the 409 answer of "Write summary" when the AI feature "Project summaries" has no model. */
export const SUMMARY_MODEL_NOT_SET =
  'Project summaries have no model. An owner can choose one in Settings, AI features.'
