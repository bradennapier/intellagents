/**
 * Preferences that the Ask server accepts for each reply.
 * @packageDocumentation
 */
import { z } from 'zod'
import { ConnectorId, connectorIdSchema } from './connectors'
import { INSTALLER_PROVIDER, modelChoiceSchema, type ModelChoice } from './providers'

export const ReasoningEffort = {
  Default: 'default',
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  ExtraHigh: 'xhigh',
  Max: 'max',
} as const
export const ToolAccess = { Full: 'full', ReadOnly: 'read-only', None: 'none' } as const
export const ApprovalMode = { Required: 'required', AllWrites: 'all-writes' } as const

export const ChatLimits = {
  minSteps: 1,
  maxSteps: 25,
  minOutputTokens: 1,
  maxOutputTokens: 128_000,
} as const

export const chatSettingsSchema = z.strictObject({
  reasoningEffort: z.enum(ReasoningEffort).default(ReasoningEffort.Default),
  maxOutputTokens: z.number().int().min(ChatLimits.minOutputTokens).max(ChatLimits.maxOutputTokens).optional(),
  maxSteps: z.number().int().min(ChatLimits.minSteps).max(ChatLimits.maxSteps).default(ChatLimits.maxSteps),
  toolAccess: z.enum(ToolAccess).default(ToolAccess.Full),
  approvalMode: z.enum(ApprovalMode).default(ApprovalMode.Required),
  codeMode: z.boolean().default(false),
  connectors: z
    .array(connectorIdSchema)
    .max(Object.keys(ConnectorId).length)
    .refine((ids) => new Set(ids).size === ids.length, 'Select each service once.')
    .default([]),
})
export type ChatSettings = z.infer<typeof chatSettingsSchema>

export const DEFAULT_CHAT_SETTINGS = chatSettingsSchema.parse({})

export const preferencesSchema = z.strictObject({
  /**
   * The Ask model of this account. `null`: the Ask feature model of the install, else the first available model.
   * - A string is the format before model choices. It becomes a model of {@link INSTALLER_PROVIDER}, the only provider of that time.
   */
  defaultModel: z
    .union([
      modelChoiceSchema,
      z
        .string()
        .min(1)
        .max(200)
        .transform((model): ModelChoice => ({ provider: INSTALLER_PROVIDER, model })),
    ])
    .nullable(),
  settings: chatSettingsSchema,
})
export type ChatPreferences = z.infer<typeof preferencesSchema>
export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = { defaultModel: null, settings: DEFAULT_CHAT_SETTINGS }
export const savedSettingsSchema = z.strictObject({
  revision: z.string().min(1).nullable(),
  preferences: preferencesSchema,
})
export type SavedSettings = z.infer<typeof savedSettingsSchema>
export const SETTINGS_PATH = '/api/ai/settings'
