/**
 * Model providers, model choices and the model of each AI feature (spec settings-onboarding M2).
 * <agent>Client and server code. The answers of these routes never hold a key, and they hold a base address only for a provider with no key (`app/server/providers.ts` `providerView`).</agent>
 * @packageDocumentation
 */
import { z } from 'zod'

/** The API format of a provider. */
export const ProviderKind = {
  /**
   * `GET {base}/v1/models` and chat completions at `{base}/v1`, with `Authorization: Bearer <key>`.
   * - A catalog row with `owned_by: anthropic` uses the Anthropic adapter (CLIProxyAPI serves both formats).
   */
  OpenAiCompatible: 'openai-compatible',
  /** The Anthropic Messages API, with `x-api-key` and `anthropic-version`. Each model uses the Anthropic adapter. */
  AnthropicCompatible: 'anthropic-compatible',
} as const
export type ProviderKind = (typeof ProviderKind)[keyof typeof ProviderKind]

/**
 * The provider ID of the `./intellagents ask` connection: `ASK_BASE_URL` and its key file.
 * - The UI cannot change or remove it. A stored `defaultModel` string becomes a choice of this provider.
 */
export const INSTALLER_PROVIDER = 'installer'

/** A model of one provider. Two parts, because OpenRouter model IDs contain `/`. */
export const modelChoiceSchema = z.strictObject({
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(200),
})
export type ModelChoice = z.infer<typeof modelChoiceSchema>

/** Work that calls a model. Each feature has one model choice for the install. */
export const AiFeature = {
  /** The Ask model of each account that has no own `defaultModel`. With no choice: the first available model. */
  Ask: 'ask',
  /** The session title job (milestone M5) and "Write summary" of a session (spec ai-feature-followups M4). A project's own model comes first. With no model, neither runs. */
  SessionNotes: 'sessionNotes',
  /** Hook analysis (`app/server/hooks.ts`): only an owner click starts it, on the Hooks tab or in the Settings card. With no choice, it does not run. */
  HookAnalysis: 'hookAnalysis',
  /** The project summary call (milestone M5). With no choice, it does not run. */
  ProjectSummaries: 'projectSummaries',
} as const
export type AiFeature = (typeof AiFeature)[keyof typeof AiFeature]

export const featureModelsSchema = z.strictObject({
  [AiFeature.Ask]: modelChoiceSchema.nullable(),
  [AiFeature.SessionNotes]: modelChoiceSchema.nullable(),
  [AiFeature.HookAnalysis]: modelChoiceSchema.nullable(),
  [AiFeature.ProjectSummaries]: modelChoiceSchema.nullable(),
})
export type FeatureModels = z.infer<typeof featureModelsSchema>
export const NO_FEATURE_MODELS: FeatureModels = {
  [AiFeature.Ask]: null,
  [AiFeature.SessionNotes]: null,
  [AiFeature.HookAnalysis]: null,
  [AiFeature.ProjectSummaries]: null,
}

/** Why the server cannot use a stored provider. The row stays, so the owner can fix it or remove it. Ask leaves the provider out. */
export const ProviderProblem = {
  /** The key does not decrypt with the current `encryption.key`, for example after a restore of another key file. */
  Key: 'key',
  /** The stored kind is not a {@link ProviderKind}. */
  Kind: 'kind',
} as const
export type ProviderProblem = (typeof ProviderProblem)[keyof typeof ProviderProblem]

/** The text of each {@link ProviderProblem}, with the fix. */
export const PROVIDER_PROBLEM_TEXT: Readonly<Record<ProviderProblem, string>> = {
  [ProviderProblem.Key]: 'The saved key cannot be read. Enter the key again.',
  [ProviderProblem.Kind]: 'The saved API format is not known. Edit the provider and choose the format again.',
}

/** One provider in an API answer. */
export const providerViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(ProviderKind),
  hasKey: z.boolean(),
  /** The last 4 characters of the key. Empty when there is no key or the key has fewer than 12 characters. */
  keyEnd: z.string(),
  /** The base address, only for a provider with no key. */
  baseUrl: z.string().optional(),
  /** True for {@link INSTALLER_PROVIDER}. */
  readOnly: z.boolean(),
  /** Set when the server cannot use this provider. */
  problem: z.enum(ProviderProblem).optional(),
})
export type ProviderView = z.infer<typeof providerViewSchema>

/** `GET /api/ai/providers`. Another account than an owner gets `canChange: false` and empty lists. */
export const providersAnswerSchema = z.object({
  canChange: z.boolean(),
  providers: z.array(providerViewSchema),
  features: featureModelsSchema,
})
export type ProvidersAnswer = z.infer<typeof providersAnswerSchema>

/** `POST /api/ai/providers` and `PUT /api/ai/providers/<id>` body. The server tests the provider before it saves. */
export const providerInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(ProviderKind),
  /** Required for a new provider. On a change, empty keeps the stored address. */
  baseUrl: z.string().trim().max(500),
  /** Empty or absent: no key for a new provider, and the stored key on a change. */
  key: z.string().trim().max(1000).optional(),
})
export type ProviderInput = z.infer<typeof providerInputSchema>

export const DetectStatus = {
  /** `GET /v1/models` answered 200 with a model list. */
  Found: 'found',
  /** The server answered 401 or 403: its config sets `api-keys`, and the key is missing or wrong. */
  KeyRequired: 'key-required',
  /** No answer, or an answer that is not a model list. */
  NotFound: 'not-found',
} as const

/** `POST /api/ai/providers/detect` answer. The body can hold `key`. */
export const detectAnswerSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal(DetectStatus.Found), models: z.number().int().min(0) }),
  z.object({ status: z.literal(DetectStatus.KeyRequired) }),
  z.object({ status: z.literal(DetectStatus.NotFound) }),
])
export type DetectAnswer = z.infer<typeof detectAnswerSchema>

export const ProviderPath = {
  List: '/api/ai/providers',
  Detect: '/api/ai/providers/detect',
  Features: '/api/ai/features',
  /** `POST`: the Test button of an AI feature ({@link featureTestRequestSchema}). */
  FeatureTest: '/api/ai/features/test',
} as const

/** The time limit of one feature test, in milliseconds. */
export const FEATURE_TEST_LIMIT_MS = 30_000

/** `POST /api/ai/features/test` body. The model is a choice that the owner did not save yet. */
export const featureTestRequestSchema = z.strictObject({
  feature: z.enum(AiFeature),
  choice: modelChoiceSchema,
})
export type FeatureTestRequest = z.infer<typeof featureTestRequestSchema>

/**
 * `POST /api/ai/features/test` answer. Both forms have HTTP status 200.
 * - `reply` is cut to 80 characters.
 * - A token count is `null` when the provider did not report it.
 */
export const featureTestAnswerSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    reply: z.string(),
    durationMs: z.number().int().min(0),
    model: z.string(),
    usage: z.object({
      promptTokens: z.number().nullable(),
      completionTokens: z.number().nullable(),
      totalTokens: z.number().nullable(),
    }),
  }),
  z.object({
    ok: z.literal(false),
    /** What failed, in plain text of this app. It never holds text of the provider. */
    error: z.string(),
    /** What the owner can do. */
    fix: z.string(),
  }),
])
export type FeatureTestAnswer = z.infer<typeof featureTestAnswerSchema>

/** The address of CLIProxyAPI on the computer of the install. The server changes `localhost` to the Docker host. */
export const CLIPROXYAPI_ADDRESS = 'http://localhost:8317'

export const KeyRule = { Required: 'required', Optional: 'optional', None: 'none' } as const
export type KeyRule = (typeof KeyRule)[keyof typeof KeyRule]

export const ProviderPreset = {
  CliProxyApi: 'cliproxyapi',
  OpenRouter: 'openrouter',
  Anthropic: 'anthropic',
  OpenAi: 'openai',
  Local: 'local',
  Other: 'other',
} as const
export type ProviderPreset = (typeof ProviderPreset)[keyof typeof ProviderPreset]

export interface PresetInfo {
  /** The text of the choice in the "Add provider" dialog. */
  label: string
  /** The first name of a new provider. */
  name: string
  kind: ProviderKind
  baseUrl: string
  key: KeyRule
  /** The page where the user makes a key. */
  keyPage?: string
}

/** The choices of the "Add provider" dialog. "Other" lets the user choose the kind. */
export const PROVIDER_PRESETS: Readonly<Record<ProviderPreset, PresetInfo>> = {
  [ProviderPreset.CliProxyApi]: {
    label: 'CLIProxyAPI (uses your subscriptions)',
    name: 'CLIProxyAPI',
    kind: ProviderKind.OpenAiCompatible,
    baseUrl: CLIPROXYAPI_ADDRESS,
    key: KeyRule.Optional,
  },
  [ProviderPreset.OpenRouter]: {
    label: 'OpenRouter',
    name: 'OpenRouter',
    kind: ProviderKind.OpenAiCompatible,
    baseUrl: 'https://openrouter.ai/api',
    key: KeyRule.Required,
    keyPage: 'https://openrouter.ai/settings/keys',
  },
  [ProviderPreset.Anthropic]: {
    label: 'Anthropic',
    name: 'Anthropic',
    kind: ProviderKind.AnthropicCompatible,
    baseUrl: 'https://api.anthropic.com',
    key: KeyRule.Required,
  },
  [ProviderPreset.OpenAi]: {
    label: 'OpenAI',
    name: 'OpenAI',
    kind: ProviderKind.OpenAiCompatible,
    baseUrl: 'https://api.openai.com',
    key: KeyRule.Required,
  },
  [ProviderPreset.Local]: {
    label: 'Local model server (Ollama, LM Studio)',
    name: 'Local models',
    kind: ProviderKind.OpenAiCompatible,
    baseUrl: 'http://localhost:11434',
    key: KeyRule.None,
  },
  [ProviderPreset.Other]: {
    label: 'Other',
    name: '',
    kind: ProviderKind.OpenAiCompatible,
    baseUrl: '',
    key: KeyRule.Optional,
  },
}
