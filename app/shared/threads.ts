/**
 * @packageDocumentation
 * Ask threads with their scope: private to the account that started them, or shared with every account (review finding ask-4, REQUEST "account-specific OR for all users").
 * <agent>
 * - A separate module from `contract.ts`, because it reuses {@link DashboardScope}: `dashboard.ts` imports `contract.ts`, so `contract.ts` cannot import `dashboard.ts` (an import cycle breaks module evaluation).
 * - `contract.ts` `threadSummarySchema` stays the base without scope: the command palette (`shell/command/sources.ts`) reads it.
 * - The server check is `server/store.ts` `visibleThread`. The columns are in `stack/sql/098-ai-thread-scope.sql`.
 * </agent>
 */
import { z } from 'zod'
import { threadSummarySchema, updateThreadSchema } from './contract'
import { DashboardScope } from './dashboard'

/**
 * Who sees an Ask thread. One scope model with dashboards: the same values as {@link DashboardScope}.
 * - Private: only the account that started the thread sees, continues, renames and deletes it. A new thread of a signed-in account starts private.
 * - Shared: every account sees, continues, renames and archives it. Only the account that started it can delete it or make it private.
 */
export const ThreadScope = DashboardScope
export type ThreadScope = DashboardScope

/** How the viewing account relates to a thread. The thread list shows the owner actions from it. */
export const ThreadOwnership = {
  /** This account started the thread. It can delete the thread and change its scope. */
  Mine: 'mine',
  /** Another account started the thread and shared it. This account can read, continue, rename and archive it. */
  Other: 'other',
  /** A thread with no owner: an older thread from before thread scopes, or a thread of a machine request. It is shared. Any account can delete it, and no account can make it private. */
  None: 'none',
} as const
export type ThreadOwnership = (typeof ThreadOwnership)[keyof typeof ThreadOwnership]

/** `GET /api/ai/threads` items and the answer of `POST /api/ai/threads`: a thread summary with its scope for the viewing account. */
export const scopedThreadSchema = threadSummarySchema.extend({
  scope: z.enum(ThreadScope).default(ThreadScope.Shared),
  ownership: z.enum(ThreadOwnership).default(ThreadOwnership.None),
})
export type ScopedThread = z.infer<typeof scopedThreadSchema>

/** `PATCH /api/ai/threads/:id` body. Only the account that started the thread can send `scope`. */
export const updateScopedThreadSchema = updateThreadSchema.extend({ scope: z.enum(ThreadScope).optional() })
export type ThreadUpdate = z.infer<typeof updateScopedThreadSchema>
