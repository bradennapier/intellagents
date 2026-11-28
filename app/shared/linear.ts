/** @packageDocumentation Public issue previews never include credentials or issue descriptions. */
import { z } from 'zod'

export const LINEAR_ISSUE_PATH = '/api/ai/linear/issues/'
export const linearIdentifierSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]{0,19}-[1-9]\d{0,9}$/i, 'Use a Linear issue identifier, for example SHOP-142.')
  .transform((value) => value.toUpperCase())
export const linearIssueSchema = z.object({
  id: z.string(),
  identifier: linearIdentifierSchema,
  title: z.string().min(1),
  url: z.url().refine((value) => {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'linear.app' && !url.username && !url.password && !url.port
  }),
  status: z.object({ name: z.string(), color: z.string().optional(), type: z.string().optional() }).optional(),
  priority: z.object({ label: z.string(), value: z.number().int().min(0).max(4) }).optional(),
  team: z.object({ name: z.string(), key: z.string().optional() }).optional(),
  project: z.object({ name: z.string() }).optional(),
  assignee: z.object({ name: z.string(), avatarUrl: z.url().optional() }).optional(),
  updatedAt: z.string().optional(),
})
export type LinearIssue = z.infer<typeof linearIssueSchema>
export const linearIssueResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('available'), issue: linearIssueSchema }),
  z.object({ status: z.enum(['disconnected', 'not_found', 'unavailable']), issue: z.null(), message: z.string() }),
])
export type LinearIssueResult = z.infer<typeof linearIssueResultSchema>
