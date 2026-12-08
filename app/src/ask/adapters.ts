import { type RemoteThreadListAdapter, type ThreadMessage } from '@assistant-ui/react'
import { createAssistantStream } from 'assistant-stream'
import { z } from 'zod'
import { scopedThreadSchema, ThreadOwnership, ThreadScope, type ScopedThread } from '../../shared/threads'
import type { ModelChoice } from '../../shared/providers'
import type { AskApi } from './api'

type RemoteThreadMetadata = Awaited<ReturnType<RemoteThreadListAdapter['fetch']>>

/** `RemoteThreadMetadata.status` values that the adapter returns. */
const ThreadStatus = {
  Regular: 'regular',
  Archived: 'archived',
} as const

/** Longest title that `generateTitle` writes. `updateThreadSchema` allows 200. */
const TITLE_LENGTH = 72

const toMetadata = (thread: ScopedThread): RemoteThreadMetadata => ({
  status: thread.archived ? ThreadStatus.Archived : ThreadStatus.Regular,
  remoteId: thread.threadId,
  title: thread.title || undefined,
  lastMessageAt: new Date(thread.updatedAt),
  custom: { model: thread.model, scope: thread.scope, ownership: thread.ownership },
})

const accessSchema = scopedThreadSchema.pick({ scope: true, ownership: true })

/** Who sees a thread and what this account may do with it. */
export type ThreadAccess = Pick<ScopedThread, 'scope' | 'ownership'>

/**
 * The scope fields of a thread list item, from its `custom` ({@link toMetadata}).
 * - A thread that this browser just started has no `custom` from the server yet. The server makes it private to this account (`server/store.ts` `createThread`), so it reads as private and mine.
 */
export function threadAccessOf(custom: Record<string, unknown> | undefined): ThreadAccess {
  if (custom?.scope === undefined) return { scope: ThreadScope.Private, ownership: ThreadOwnership.Mine }
  const parsed = accessSchema.safeParse(custom)
  return parsed.success ? parsed.data : { scope: ThreadScope.Shared, ownership: ThreadOwnership.Other }
}

/**
 * The thread that a link or `?ask=<id>` names is not in the thread list of this account: it was deleted, or another account keeps it private.
 * - The server gives the same 404 for both (`server/store.ts` `visibleThread`), so the notice names both.
 * - assistant-ui keeps the error as `threads.switchError` and shows a new thread. `Thread.tsx` `SwitchNotice` says why.
 */
export class ThreadUnavailable extends Error {
  constructor(readonly threadId: string) {
    super(`Thread ${threadId} was not found.`)
    this.name = 'ThreadUnavailable'
  }
}

/** First line of the first user message, cut at a word boundary. */
export function titleFrom(messages: readonly ThreadMessage[]): string | undefined {
  const text = messages
    .find((message) => message.role === 'user')
    ?.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return undefined
  if (text.length <= TITLE_LENGTH) return text
  const cut = text.slice(0, TITLE_LENGTH)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), TITLE_LENGTH - 16)).trimEnd()}…`
}

/**
 * Thread list over `/api/ai/threads`.
 * - `initialize` creates the row on the first send. The same id identifies the draft in the chat client and the stored thread.
 * - `generateTitle` takes the first user line and stores it, because the server has no title model call (no extra model cost).
 */
export function createThreadListAdapter(
  api: AskApi,
  getModel: () => ModelChoice | undefined,
  draftId: (localId: string) => string,
): RemoteThreadListAdapter {
  return {
    async list() {
      const threads = await api.listThreads()
      return { threads: threads.map(toMetadata) }
    },
    async fetch(threadId) {
      const thread = (await api.listThreads()).find((candidate) => candidate.threadId === threadId)
      if (!thread) throw new ThreadUnavailable(threadId)
      return toMetadata(thread)
    },
    async initialize(localId) {
      const model = getModel()
      const thread = await api.createThread({
        threadId: draftId(localId),
        ...(model ? { model: model.model, provider: model.provider } : {}),
      })
      return { remoteId: thread.threadId }
    },
    rename: (remoteId, title) => api.updateThread(remoteId, { title: title.slice(0, 200) }),
    /** The thread menu changes the scope through `updateCustom` (`ThreadList.tsx`). Only `scope` goes to the server. */
    async updateCustom(remoteId, custom) {
      const scope = z.enum(ThreadScope).safeParse(custom?.scope)
      if (scope.success) await api.updateThread(remoteId, { scope: scope.data })
    },
    archive: (remoteId) => api.updateThread(remoteId, { archived: true }),
    unarchive: (remoteId) => api.updateThread(remoteId, { archived: false }),
    delete: (remoteId) => api.deleteThread(remoteId),
    async generateTitle(remoteId, messages) {
      const title = titleFrom(messages)
      if (title) await api.updateThread(remoteId, { title })
      return createAssistantStream((controller) => {
        if (title) controller.appendText(title)
      })
    },
  }
}
