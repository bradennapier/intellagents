import { Harness } from '../../gallery/format'
import { VENDOR_ICONS, VendorIconKey } from './vendor-icons'

/** The vendors whose mark is the brand mark that Claude Code or Codex already shows (AgentMarks.tsx), not an icon of {@link VENDOR_ICONS}. */
export const BrandVendor = {
  claude: 'claude',
  openai: 'openai',
} as const
export type BrandVendor = (typeof BrandVendor)[keyof typeof BrandVendor]

/** The mark of a model vendor: a {@link BrandVendor} mark, or an icon of {@link VENDOR_ICONS}. */
export type Vendor = VendorIconKey | BrandVendor

/**
 * The vendor prefix of an OpenRouter model id (`x-ai/grok-4.7` gives `x-ai`), and its mark.
 * - A prefix that is not in this list gives no mark: the session then shows the mark of its agent program.
 */
const BY_PREFIX: Readonly<Record<string, Vendor>> = {
  anthropic: BrandVendor.claude,
  openai: BrandVendor.openai,
  google: VendorIconKey.gemini,
  'x-ai': VendorIconKey.grok,
  'z-ai': VendorIconKey.zai,
  qwen: VendorIconKey.qwen,
  deepseek: VendorIconKey.deepseek,
  mistralai: VendorIconKey.mistral,
  moonshotai: VendorIconKey.kimi,
  meta: VendorIconKey.meta,
  'meta-llama': VendorIconKey.meta,
  tencent: VendorIconKey.hunyuan,
  minimax: VendorIconKey.minimax,
  amazon: VendorIconKey.nova,
  nvidia: VendorIconKey.nvidia,
  openrouter: VendorIconKey.openrouter,
  cohere: VendorIconKey.cohere,
  perplexity: VendorIconKey.perplexity,
  xiaomi: VendorIconKey.xiaomimimo,
  bytedance: VendorIconKey.bytedance,
  'bytedance-seed': VendorIconKey.bytedance,
  stepfun: VendorIconKey.stepfun,
  baidu: VendorIconKey.baidu,
  microsoft: VendorIconKey.microsoft,
  'ibm-granite': VendorIconKey.ibm,
  liquid: VendorIconKey.liquid,
  upstage: VendorIconKey.upstage,
  fireworks: VendorIconKey.fireworks,
  sakana: VendorIconKey.sakana,
  ai21: VendorIconKey.ai21,
}

/** A model id with no vendor prefix, from a provider that Pi calls directly (`anthropic`, `openai-codex`, `google` and others). */
const BY_NAME: readonly (readonly [RegExp, Vendor])[] = [
  [/^claude-/, BrandVendor.claude],
  [/^(gpt-|o\d|codex-)/, BrandVendor.openai],
  [/^gemini/, VendorIconKey.gemini],
  [/^grok/, VendorIconKey.grok],
  [/^glm/, VendorIconKey.zai],
  [/^deepseek/, VendorIconKey.deepseek],
  [/^(qwen|qwq)/, VendorIconKey.qwen],
  [/^kimi/, VendorIconKey.kimi],
  [/^minimax/, VendorIconKey.minimax],
  [/^(mistral|devstral|codestral|magistral)/, VendorIconKey.mistral],
  [/^llama/, VendorIconKey.meta],
]

/**
 * The vendor of a model id, or `undefined` when it is not known.
 * - `~` before an OpenRouter id marks an alias, such as `~x-ai/grok-latest`: the prefix after it names the vendor.
 */
export function modelVendor(model: string): Vendor | undefined {
  const id = model.trim().replace(/^~/, '').toLowerCase()
  const slash = id.indexOf('/')
  if (slash > 0) {
    const prefix = id.slice(0, slash)
    return Object.hasOwn(BY_PREFIX, prefix) ? BY_PREFIX[prefix] : undefined
  }
  return BY_NAME.find(([pattern]) => pattern.test(id))?.[1]
}

/**
 * The vendor whose models each agent program runs by default. A session on a model of this vendor keeps the program mark.
 * - Pi and any other program have no own vendor: a known vendor of the model always shows.
 */
const HARNESS_VENDOR: ReadonlyMap<string, Vendor> = new Map<string, Vendor>([
  [Harness.claude_code, BrandVendor.claude],
  [Harness.codex, BrandVendor.openai],
  [Harness.antigravity, VendorIconKey.gemini],
])

/**
 * The vendor mark that a session of `harness` on `model` shows in place of the program mark.
 * - `undefined` when the vendor of the model is not known, or is the own vendor of the program ({@link HARNESS_VENDOR}).
 */
export function markVendor(harness: string, model: string): Vendor | undefined {
  const vendor = modelVendor(model)
  return vendor === HARNESS_VENDOR.get(harness) ? undefined : vendor
}

/** The display name of a vendor, for the accessible name of its mark. */
export function vendorLabel(vendor: Vendor): string {
  if (vendor === BrandVendor.claude) return 'Claude'
  if (vendor === BrandVendor.openai) return 'OpenAI'
  return VENDOR_ICONS[vendor].label
}
