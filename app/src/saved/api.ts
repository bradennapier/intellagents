import { z } from 'zod'
import { noteSchema, resultColumnSchema, tagCountSchema, type Note, type TagCount } from '../../shared/contract'
import { AskHttpError } from '../ask/api'
import { apiPath } from '../data/api-path'

/**
 * Routes that the Saved page reads. Every route needs the verified Explorer session.
 *
 * <agent>
 * - The `/api/ai/*` routes are in `app/server/rest.ts`. They have no DELETE for notes or tags yet, so the page shows no delete button.
 * - {@link SavedRoute.Sql} is the explorer's ad-hoc read route (`explorer/lib/app.mjs`, `runAdHoc`). It runs as the ClickHouse user `reader` with `readonly=2`, so a panel query cannot write.
 * </agent>
 */
export const SavedRoute = {
  Notes: '/api/ai/notes',
  Tags: '/api/ai/tags',
  Sql: '/api/sql',
} as const

/** Sessions that one tag marks, with the session title from `idb.session_meta_preferred` when it has one. */
export interface TagSession {
  tag: string
  sessionId: string
  /** Tagged parts in the session. 0 means the tag marks the whole session only. */
  parts: number
  /** Empty when the session has no title in `idb.session_meta`. */
  title: string
  /** Time of the newest tag link, as ClickHouse returns it (UTC). */
  taggedAt: string
}

/**
 * What the Saved page reads. {@link createHttpSavedApi} talks to the server; `demo.ts` serves fixtures with the same shapes.
 * The page never writes: the server has no delete route for these items yet.
 */
export interface SavedApi {
  /** Newest first. */
  listNotes(): Promise<Note[]>
  /** Ordered by tag name. */
  listTags(): Promise<TagCount[]>
  /** Every tag's sessions in one read, newest link first inside each tag. */
  listTagSessions(): Promise<TagSession[]>
}

/**
 * One read for all tag sessions, so the page never puts a tag value into SQL text.
 * - `/api/sql` takes no query parameters, and the explorer caps the result at 10,000 rows.
 *
 * <agent>Replace this with a `/api/ai/tags/:tag/sessions` route when the server adds one.</agent>
 */
export const TAG_SESSIONS_SQL = `SELECT l.tag AS tag, l.session_id AS session_id, toUInt32(countIf(l.part_uid != '')) AS parts,
  max(l.updated_at) AS tagged_at, any(m.meta_title) AS title
FROM ai.tag_links AS l FINAL
LEFT JOIN idb.session_meta_preferred AS m ON m.session_id = l.session_id
WHERE l.deleted = 0
GROUP BY tag, session_id
ORDER BY tag, tagged_at DESC`

const sqlResultSchema = z.object({
  columns: z.array(resultColumnSchema),
  rows: z.array(z.record(z.string(), z.unknown())),
  truncated: z.boolean(),
  elapsedMs: z.number().nonnegative(),
})

const tagSessionRowSchema = z.object({
  tag: z.string(),
  session_id: z.string(),
  parts: z.coerce.number().int().nonnegative(),
  tagged_at: z.string(),
  title: z.string().nullable(),
})

const errorBodySchema = z.object({ error: z.string() })

async function request<T>(path: `/api/${string}`, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(apiPath(path), {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let message = text.trim()
    try {
      message = errorBodySchema.parse(JSON.parse(text)).error
    } catch {
      /* The body is plain text. */
    }
    throw new AskHttpError(response.status, message || `${init?.method ?? 'GET'} ${path} answered ${response.status}.`)
  }
  return schema.parse(await response.json())
}

const runSql = (sql: string) =>
  request(SavedRoute.Sql, sqlResultSchema, { method: 'POST', body: JSON.stringify({ sql }) })

export function createHttpSavedApi(): SavedApi {
  return {
    listNotes: () => request(SavedRoute.Notes, z.array(noteSchema)),
    listTags: () => request(SavedRoute.Tags, z.array(tagCountSchema)),
    listTagSessions: async () => {
      const result = await runSql(TAG_SESSIONS_SQL)
      return result.rows.map((raw) => {
        const row = tagSessionRowSchema.parse(raw)
        return {
          tag: row.tag,
          sessionId: row.session_id,
          parts: row.parts,
          title: row.title ?? '',
          taggedAt: row.tagged_at,
        }
      })
    },
  }
}

/** Text for a failed read. A 503 from `/api/ai/*` means the Ask module is not deployed. */
export function describeError(reason: unknown): string {
  if (reason instanceof AskHttpError && reason.status === 503) return 'Ask is not deployed on this server yet.'
  return reason instanceof Error ? reason.message : String(reason)
}
