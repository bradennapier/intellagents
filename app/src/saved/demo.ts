import { z } from 'zod'
import { noteSchema, tagCountSchema } from '../../shared/contract'
import type { SavedApi, TagSession } from './api'
import notes from './fixtures/notes.json'
import tags from './fixtures/tags.json'

const tagSessionSchema = z.object({
  tag: z.string(),
  sessionId: z.string(),
  parts: z.number().int().nonnegative(),
  title: z.string(),
  taggedAt: z.string(),
})

/** Demo answers wait this long, so the loading states show for a moment as they do on the live page. */
const DEMO_DELAY_MS = 260
const later = <T>(value: T, delay = DEMO_DELAY_MS) =>
  new Promise<T>((resolve) => window.setTimeout(() => resolve(value), delay))

/**
 * In-memory {@link SavedApi} over the fixtures, for `/saved?demo=1`. It makes no network call.
 * - The fixtures pass the contract schemas at load, so a fixture that drifts from the contract fails loudly.
 */
export function createDemoSavedApi(): SavedApi {
  const noteList = z.array(noteSchema).parse(notes)
  const tagList = z.array(tagCountSchema).parse(tags.tags)
  const sessions: TagSession[] = z.array(tagSessionSchema).parse(tags.sessions)
  return {
    listNotes: () => later(noteList),
    listTags: () => later(tagList),
    listTagSessions: () => later(sessions),
  }
}
