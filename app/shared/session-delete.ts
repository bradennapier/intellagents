/**
 * @packageDocumentation
 * The session delete contract (spec settings-onboarding M6): the owner deletes a session, its descendants and the chosen copies.
 * <agent>
 * - Server: `app/server/session-delete.ts`. Client: `app/src/views/session/DeleteSession.tsx`.
 * - `GET {@link SESSION_DELETE_PATH}` gives {@link deleteAccessSchema}. `GET` and `POST {@link SESSION_DELETE_PATH}/<id>` are owner only.
 * </agent>
 */
import { z } from 'zod'

export const SESSION_DELETE_PATH = '/api/ai/session-delete'
/** The word that the owner types to confirm a delete, as `./intellagents` asks for its reset. */
export const DELETE_WORD = 'delete'
/** The most copies or Ask threads that one delete request can choose. */
export const MAX_CHOSEN = 500
/** The runs of the second pass once a minute. After them, a delete that is not done runs again once an hour (`app/server/session-delete.ts` `runSecondPasses`). */
export const SECOND_PASS_TRIES = 10

/** Why a session outside the delete set holds a copy of its lines. */
export const CopyKind = {
  /** A resumed Claude Code session: its file repeats the lines of the set with the same line `uuid`, or the two share one transcript file. */
  Resumed: 'resumed',
  /** A Codex fork: its file repeats the `session_meta` line of a session of the set, or names it in `forked_from_id`. */
  CodexFork: 'codex-fork',
  /** The source of a Codex fork in the set: a Codex file of the set repeats its `session_meta` line, or names it in `forked_from_id`. */
  CodexSource: 'codex-source',
} as const
export type CopyKind = (typeof CopyKind)[keyof typeof CopyKind]

export const deleteAccessSchema = z.object({
  canDelete: z.boolean(),
  /** Owner only: the deleted sessions whose rows stay in some tables, because their delete is not done there. Absent when there are none. */
  unfinished: z.object({ sessions: z.number(), tables: z.array(z.string()) }).optional(),
})
export type DeleteAccess = z.infer<typeof deleteAccessSchema>

const fileSchema = z.object({ host: z.string(), path: z.string() })
export type StoredFile = z.infer<typeof fileSchema>

export const deletePlanSchema = z.object({
  sessionId: z.string(),
  /** The opened session and its descendants: subagents, Workflow runs, delegated and continued sessions. */
  ids: z.array(z.string()),
  lines: z.number(),
  notes: z.number(),
  tags: z.number(),
  media: z.number(),
  /** The transcript files of the set on each computer. A delete never changes them. */
  files: z.array(fileSchema),
  copies: z.array(
    z.object({
      sessionId: z.string(),
      kind: z.enum(CopyKind),
      title: z.string(),
      /** The time of its first stored line, `''` when it has none. */
      started: z.string(),
      lines: z.number(),
      /** The copy and its descendants that are not in {@link deletePlanSchema} `ids`. */
      ids: z.array(z.string()),
    }),
  ),
  /** Ask threads whose messages name an ID of the set. `title` is `''` for a private thread of another account. */
  threads: z.array(z.object({ threadId: z.string(), title: z.string() })),
  /** The sessions that a session of the set continues (a Pi fork or clone, a T3 Code continuation). They stay, and they can hold the same text. */
  continuedFrom: z.array(z.string()),
  /** The nodes of the set and of the copies that also have a parent outside the set, with those parents. */
  parents: z.record(z.string(), z.array(z.string())),
})
export type DeletePlan = z.infer<typeof deletePlanSchema>

export const deleteRequestSchema = z.object({
  confirm: z.string(),
  copies: z.array(z.string()).max(MAX_CHOSEN),
  threads: z.array(z.string()).max(MAX_CHOSEN),
})
export type DeleteRequest = z.infer<typeof deleteRequestSchema>

export const deleteResultSchema = z.object({
  sessions: z.number(),
  threads: z.number(),
  files: z.array(fileSchema),
  /** Tables where this delete passed its time limit. ClickHouse goes on with it. */
  running: z.array(z.string()),
  /** Tables where this delete did not start, because an earlier delete of the route is not done there. The second pass starts it later. */
  skipped: z.array(z.string()),
  /** Tables whose delete failed. The second pass tries them again. */
  failed: z.array(z.string()),
})
export type DeleteResult = z.infer<typeof deleteResultSchema>

/**
 * The nodes that the delete removes, and that also belong to a session that stays: for example a Workflow run that a resumed copy also launched.
 * - `chosen`: the session IDs of the copies that the owner keeps on.
 */
export function sharedNodes(plan: DeletePlan, chosen: ReadonlySet<string>): { nodeId: string; stays: string[] }[] {
  const gone = new Set(plan.ids)
  for (const copy of plan.copies) if (chosen.has(copy.sessionId)) for (const id of copy.ids) gone.add(id)
  return Object.entries(plan.parents)
    .filter(([nodeId]) => gone.has(nodeId))
    .map(([nodeId, parents]) => ({ nodeId, stays: parents.filter((parent) => !gone.has(parent)) }))
    .filter((entry) => entry.stays.length > 0)
}
