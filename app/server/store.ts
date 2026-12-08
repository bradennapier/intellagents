import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { UIMessage } from '@tanstack/ai'
import { JOB_NOTE_PREFIX } from '../shared/ai-jobs'
import { noteSchema, panelSchema, tagCountSchema, type ModelInfo } from '../shared/contract'
import { readStoredMessage } from '../shared/history'
import {
  scopedThreadSchema,
  ThreadOwnership,
  ThreadScope,
  type ScopedThread,
  type ThreadUpdate,
} from '../shared/threads'
import { QuerySettings, type ClickHouseClients, type QueryRow } from './clickhouse'
import { AiTable, HttpStatus } from './constants'
import { RequestError } from './errors'
import { requireChatModel } from './models'
import { withThreadState } from './stream-lock'

const dates = { created_at: z.string(), updated_at: z.string() }
const threadRowSchema = z.object({
  thread_id: z.string(),
  title: z.string(),
  model: z.string(),
  archived: z.number(),
  deleted: z.number(),
  /** The account that started the thread. `''` for a thread from before thread scopes or from a machine request. */
  owner: z.string().default(''),
  /**
   * Who sees the thread ({@link ThreadScope}). A missing value is the column default, shared. An unknown value counts as private, so it never shows to another account.
   * <agent>Every re-insert of a parsed row (`updateThread`, `deleteThread`, `persistMessages`) keeps `owner` and `scope` through this schema. A key that this schema drops would reset to the column defaults.</agent>
   */
  scope: z.enum(ThreadScope).default(ThreadScope.Shared).catch(ThreadScope.Private),
  ...dates,
})
const messageRowSchema = z.object({
  thread_id: z.string(),
  message_id: z.string(),
  seq: z.number().int().nonnegative(),
  role: z.string(),
  content: z.string(),
  deleted: z.number(),
  ...dates,
})
type ThreadRow = z.infer<typeof threadRowSchema>

/** True when `account` may read and continue the thread. `account` is `undefined` for a machine request, which reads shared threads only. */
function canRead(row: ThreadRow, account: string | undefined): boolean {
  return row.scope !== ThreadScope.Private || (account !== undefined && row.owner === account)
}

function ownershipOf(row: ThreadRow, account: string | undefined): ThreadOwnership {
  if (!row.owner) return ThreadOwnership.None
  return row.owner === account ? ThreadOwnership.Mine : ThreadOwnership.Other
}

function summary(row: ThreadRow, account: string | undefined): ScopedThread {
  return scopedThreadSchema.parse({
    threadId: row.thread_id,
    title: row.title,
    model: row.model,
    archived: row.archived !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    scope: row.scope,
    ownership: ownershipOf(row, account),
  })
}

const missingThread = 'This thread does not exist.'

/** A strictly newer version prevents same-millisecond replacements from tying in ReplacingMergeTree. */
export function nextTimestamp(previous: string[] = []): string {
  return new Date(
    Math.max(Date.now(), ...previous.map((value) => Date.parse(value) + 1).filter(Number.isFinite)),
  ).toISOString()
}

export class AiStore {
  constructor(
    public readonly clients: ClickHouseClients,
    public readonly telemetryReader = clients.reader,
  ) {}

  /**
   * The row of a live thread, with no account check.
   * <agent>Only the server's own steps call it directly (saves, recovery, a check that already ran). A request path checks the account with {@link AiStore.visibleThread} first.</agent>
   */
  async threadRow(threadId: string): Promise<ThreadRow> {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Threads} FINAL WHERE deleted = 0 AND thread_id = {threadId:String}`,
      { params: { threadId }, settings: QuerySettings.State },
    )
    if (!result.rows[0]) throw new RequestError(missingThread, HttpStatus.NotFound)
    return threadRowSchema.parse(result.rows[0])
  }

  /**
   * The row of a live thread that `account` may read. A private thread of another account gives the same 404 as a missing thread, so its existence does not show.
   * - `account` is `undefined` for a machine request: it reads shared threads only.
   * <agent>Every thread route checks here: the REST routes (`rest.ts`), a new reply (`chat.ts` `handleChat`), a stream join and Stop (`chat-streams.ts`).</agent>
   */
  async visibleThread(threadId: string, account: string | undefined): Promise<ThreadRow> {
    const row = await this.threadRow(threadId)
    if (!canRead(row, account)) throw new RequestError(missingThread, HttpStatus.NotFound)
    return row
  }

  /** The threads that `account` may read, newest first: its own private threads and every shared thread. */
  async listThreads(account: string | undefined): Promise<ScopedThread[]> {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Threads} FINAL WHERE deleted = 0 ORDER BY updated_at DESC, thread_id`,
      { settings: QuerySettings.State },
    )
    return result.rows
      .map((row) => threadRowSchema.parse(row))
      .filter((row) => canRead(row, account))
      .map((row) => summary(row, account))
  }

  /**
   * Creates the thread, or returns it when it exists and `account` may read it.
   * - A signed-in account starts a private thread. A machine request starts a shared thread with no owner.
   */
  async createThread(
    input: {
      threadId?: string | undefined
      title?: string | undefined
      model?: string | undefined
      provider?: string | undefined
    },
    account: string | undefined,
    listModels: () => Promise<ModelInfo[]>,
  ): Promise<ScopedThread> {
    const threadId = input.threadId ?? randomUUID()
    return withThreadState(threadId, async () => {
      const existing = await this.clients.reader.query(
        `SELECT * FROM ${AiTable.Threads} FINAL WHERE thread_id = {threadId:String}`,
        { params: { threadId }, settings: QuerySettings.State },
      )
      if (existing.rows[0]) {
        const row = threadRowSchema.parse(existing.rows[0])
        if (!canRead(row, account)) throw new RequestError(missingThread, HttpStatus.NotFound)
        if (row.deleted) throw new RequestError('This thread was deleted. Create a new thread.', 409)
        return summary(row, account)
      }
      const model = requireChatModel(await listModels(), input.model, input.provider).id
      const now = nextTimestamp()
      const row: ThreadRow = {
        thread_id: threadId,
        title: input.title ?? 'New thread',
        model,
        archived: 0,
        deleted: 0,
        owner: account ?? '',
        scope: account ? ThreadScope.Private : ThreadScope.Shared,
        created_at: now,
        updated_at: now,
      }
      await this.clients.agent.insert(AiTable.Threads, [row])
      return summary(row, account)
    })
  }

  /**
   * Renames, archives or changes the scope of a thread that `account` may read.
   * - Only the account that started the thread can change its scope. A thread with no owner stays shared.
   */
  async updateThread(threadId: string, input: ThreadUpdate, account: string | undefined): Promise<ScopedThread> {
    return withThreadState(threadId, async () => {
      const previous = await this.visibleThread(threadId, account)
      if (
        input.scope !== undefined &&
        input.scope !== previous.scope &&
        (!previous.owner || previous.owner !== account)
      ) {
        throw new RequestError(
          'Only the account that started this thread can change who sees it.',
          HttpStatus.Forbidden,
        )
      }
      const row: ThreadRow = {
        ...previous,
        title: input.title ?? previous.title,
        archived: input.archived === undefined ? previous.archived : Number(input.archived),
        scope: input.scope ?? previous.scope,
        updated_at: nextTimestamp([previous.updated_at]),
      }
      await this.clients.agent.insert(AiTable.Threads, [row])
      return summary(row, account)
    })
  }

  /** Deletes a thread that `account` may read. A thread with an owner can only be deleted by that account. A thread with no owner can be deleted by any account. */
  async deleteThread(threadId: string, account: string | undefined): Promise<void> {
    await withThreadState(threadId, async () => {
      const previous = await this.visibleThread(threadId, account)
      if (previous.owner && previous.owner !== account)
        throw new RequestError('Only the account that started this thread can delete it.', HttpStatus.Forbidden)
      await this.clients.agent.insert(AiTable.Threads, [
        { ...previous, deleted: 1, updated_at: nextTimestamp([previous.updated_at]) },
      ])
    })
  }

  async messageRows(threadId: string) {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Messages} FINAL WHERE deleted = 0 AND thread_id = {threadId:String} ORDER BY seq`,
      { params: { threadId }, settings: QuerySettings.State },
    )
    return result.rows.map((row) => messageRowSchema.parse(row))
  }

  /**
   * The saved messages of a thread, with no account check.
   * <agent>A request path calls {@link AiStore.visibleThread} first (`rest.ts`, `chat.ts`). Recovery calls this directly.</agent>
   */
  async listMessages(threadId: string) {
    await this.threadRow(threadId)
    const rows = await this.messageRows(threadId)
    return rows.map((row) => ({
      messageId: row.message_id,
      seq: row.seq,
      message: readStoredMessage(JSON.parse(row.content)),
    }))
  }

  /**
   * Saves the active branch of a thread and marks the messages that left it as deleted.
   * - Writes only the messages that are new or changed (content or position). Each reply used to write the whole thread again, so a thread with large query results grew by its full size per reply.
   * - An unchanged row keeps its older `updated_at`, which stays the newest version of that row in `ReplacingMergeTree(updated_at)`.
   */
  async persistMessages(threadId: string, model: string, messages: UIMessage[]): Promise<void> {
    await withThreadState(threadId, async () => {
      const thread = await this.threadRow(threadId)
      const stored = await this.messageRows(threadId)
      const byId = new Map(stored.map((row) => [row.message_id, row]))
      const now = nextTimestamp([thread.updated_at, ...stored.map((row) => row.updated_at)])
      const activeIds = new Set(messages.map((message) => message.id))
      const rows: QueryRow[] = messages.flatMap((message, seq) => {
        const content = JSON.stringify(message)
        const previous = byId.get(message.id)
        if (previous && previous.seq === seq && previous.content === content) return []
        return [
          {
            thread_id: threadId,
            message_id: message.id,
            seq,
            role: message.role,
            content,
            deleted: 0,
            created_at: previous?.created_at ?? now,
            updated_at: now,
          },
        ]
      })
      for (const row of stored) if (!activeIds.has(row.message_id)) rows.push({ ...row, deleted: 1, updated_at: now })
      await this.clients.agent.insert(AiTable.Messages, rows)
      await this.clients.agent.insert(AiTable.Threads, [{ ...thread, model, updated_at: now }])
    })
  }

  async listTags(signal?: AbortSignal) {
    const result = await this.clients.reader.query(
      `SELECT tag, uniqExact(session_id) AS sessions, countIf(part_uid != '') AS parts FROM ${AiTable.TagLinks} FINAL WHERE deleted = 0 GROUP BY tag ORDER BY tag`,
      { signal },
    )
    return result.rows.map((row) => tagCountSchema.parse(row))
  }

  /**
   * The notes, newest first. With no `sessionId`, the list of Saved and of the command palette: it leaves out the notes of the title and summary job ({@link JOB_NOTE_PREFIX}).
   * - With a `sessionId`, the notes of one session, the job summary too: the session page shows the newest summary.
   */
  async listNotes(sessionId?: string) {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Notes} FINAL WHERE deleted = 0${sessionId === undefined ? ' AND NOT startsWith(note_id, {jobPrefix:String})' : ' AND session_id = {sessionId:String}'} ORDER BY created_at DESC, note_id`,
      { params: sessionId === undefined ? { jobPrefix: JOB_NOTE_PREFIX } : { sessionId } },
    )
    return result.rows.map((row) =>
      noteSchema.parse({
        noteId: row.note_id,
        kind: row.kind,
        sessionId: row.session_id,
        partUid: row.part_uid,
        threadId: row.thread_id,
        title: row.title,
        body: row.body,
        model: row.model,
        createdAt: row.created_at,
      }),
    )
  }

  /** The live name-based panels of the first dashboard design, newest first. `server/dashboards.ts` lists them as older panel groups and moves them into dashboards. */
  async listPanels() {
    const result = await this.clients.reader.query(
      `SELECT * FROM ${AiTable.Panels} FINAL WHERE deleted = 0 ORDER BY created_at DESC, panel_id`,
    )
    return result.rows.map((row) =>
      panelSchema.parse({
        panelId: row.panel_id,
        dashboard: row.dashboard,
        title: row.title,
        sql: row.sql,
        chart: JSON.parse(z.string().parse(row.chart)),
        threadId: row.thread_id,
        createdAt: row.created_at,
      }),
    )
  }
}
