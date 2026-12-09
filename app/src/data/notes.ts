import { z } from 'zod'
import {
  FEATURES_AVAILABLE_PATH,
  type FeaturesAvailable,
  featuresAvailableSchema,
  sessionSummaryPath,
} from '../../shared/ai-jobs'
import { type Note, NoteKind, noteSchema } from '../../shared/contract'
import { requestJson } from './account'
import { apiPath } from './api-path'
import { fetchJson } from './client'
import { parseTime } from './format'

/** `GET /api/ai/notes` (`app/server/rest.ts`), newest first. A 503 means the Ask module is not deployed. */
export const NOTES_ROUTE = apiPath('/api/ai/notes')

/**
 * Query keys of the notes.
 * <agent>The dock's `save_note` card (`ask/tools/ConfirmCards.tsx`) invalidates {@link noteKeys.all} when a save returns, so the session summary shows without a reload.</agent>
 */
export const noteKeys = {
  all: ['ai-notes'] as const,
  session: (sessionId: string) => ['ai-notes', sessionId] as const,
}

/** The query key of {@link fetchFeaturesAvailable}. */
export const featuresAvailableKey = (project: string) => ['ai-features-available', project] as const

/** The AI features that this account can start for one project. A 503 means the Ask module is not deployed. */
export const fetchFeaturesAvailable = (project: string, signal: AbortSignal): Promise<FeaturesAvailable> =>
  fetchJson(`${apiPath(FEATURES_AVAILABLE_PATH)}?project=${encodeURIComponent(project)}`, featuresAvailableSchema, {
    signal,
  })

/**
 * Writes the summary of one session and answers the new note. Owner only.
 * - `requestJson` keeps the message of a 502, so the block shows the model failure and not a gateway text.
 */
export const writeSessionSummary = (sessionId: string): Promise<Note> =>
  requestJson(apiPath(sessionSummaryPath(sessionId)), noteSchema, { method: 'POST', body: '{}' })

/** Drops each note that does not fit {@link noteSchema}, so one bad row never hides the others. */
const notesSchema = z.array(z.unknown()).transform((items) =>
  items.flatMap((item) => {
    const parsed = noteSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  }),
)

export const fetchSessionNotes = (sessionId: string, signal: AbortSignal): Promise<Note[]> =>
  fetchJson(`${NOTES_ROUTE}?session_id=${encodeURIComponent(sessionId)}`, notesSchema, { signal })

/** The newest note of kind `summary`, else null. It does not trust the server order. */
export function newestSummary(notes: readonly Note[]): Note | null {
  let newest: Note | null = null
  for (const note of notes) {
    if (note.kind !== NoteKind.Summary) continue
    if (!newest || parseTime(note.createdAt) > parseTime(newest.createdAt)) newest = note
  }
  return newest
}
