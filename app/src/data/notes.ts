import { z } from 'zod'
import { type Note, NoteKind, noteSchema } from '../../shared/contract'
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
