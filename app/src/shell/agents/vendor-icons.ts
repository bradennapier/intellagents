import type { IconType } from '@lobehub/icons/es/types'
import Ai21 from '@lobehub/icons/es/Ai21/components/Mono'
import Baidu from '@lobehub/icons/es/Baidu/components/Mono'
import ByteDance from '@lobehub/icons/es/ByteDance/components/Mono'
import Cohere from '@lobehub/icons/es/Cohere/components/Mono'
import DeepSeek from '@lobehub/icons/es/DeepSeek/components/Mono'
import Fireworks from '@lobehub/icons/es/Fireworks/components/Mono'
import Gemini from '@lobehub/icons/es/Gemini/components/Mono'
import Grok from '@lobehub/icons/es/Grok/components/Mono'
import Hunyuan from '@lobehub/icons/es/Hunyuan/components/Mono'
import IBM from '@lobehub/icons/es/IBM/components/Mono'
import Kimi from '@lobehub/icons/es/Kimi/components/Mono'
import Liquid from '@lobehub/icons/es/Liquid/components/Mono'
import Meta from '@lobehub/icons/es/Meta/components/Mono'
import Microsoft from '@lobehub/icons/es/Microsoft/components/Mono'
import Minimax from '@lobehub/icons/es/Minimax/components/Mono'
import Mistral from '@lobehub/icons/es/Mistral/components/Mono'
import Nova from '@lobehub/icons/es/Nova/components/Mono'
import Nvidia from '@lobehub/icons/es/Nvidia/components/Mono'
import OpenRouter from '@lobehub/icons/es/OpenRouter/components/Mono'
import Perplexity from '@lobehub/icons/es/Perplexity/components/Mono'
import Qwen from '@lobehub/icons/es/Qwen/components/Mono'
import Sakana from '@lobehub/icons/es/Sakana/components/Mono'
import Stepfun from '@lobehub/icons/es/Stepfun/components/Mono'
import Upstage from '@lobehub/icons/es/Upstage/components/Mono'
import XiaomiMiMo from '@lobehub/icons/es/XiaomiMiMo/components/Mono'
import ZAI from '@lobehub/icons/es/ZAI/components/Mono'

/**
 * The one-color mark of a model vendor.
 * @see {@link VendorMark} in AgentMarks.tsx
 */
export interface VendorIcon {
  /** The vendor or model family name, for the accessible name of the mark. The brand files have their own `<title>` text, which is wrong for some brands ("Azure", "Upsate"). */
  readonly label: string
  /** The `Mono` brand component of `@lobehub/icons` (MIT): one `<svg>` with a 24 by 24 view box, filled with `currentColor`. */
  readonly Icon: IconType
}

/**
 * The marks of the vendors that {@link modelVendor} knows.
 * <agent>Import each brand from its own `@lobehub/icons/es/<Brand>/components/Mono` file: that file imports only `react` and the brand's `style.mjs`. Do not import `ModelIcon`, `ProviderIcon`, `modelMappings` or an `Avatar`: they pull every brand or the `@lobehub/ui` peer, which the app does not install.</agent>
 */
export const VENDOR_ICONS = {
  ai21: { label: 'AI21', Icon: Ai21 },
  baidu: { label: 'Baidu', Icon: Baidu },
  bytedance: { label: 'ByteDance', Icon: ByteDance },
  cohere: { label: 'Cohere', Icon: Cohere },
  deepseek: { label: 'DeepSeek', Icon: DeepSeek },
  fireworks: { label: 'Fireworks', Icon: Fireworks },
  gemini: { label: 'Gemini', Icon: Gemini },
  grok: { label: 'Grok', Icon: Grok },
  hunyuan: { label: 'Hunyuan', Icon: Hunyuan },
  ibm: { label: 'IBM', Icon: IBM },
  kimi: { label: 'Kimi', Icon: Kimi },
  liquid: { label: 'Liquid', Icon: Liquid },
  meta: { label: 'Meta', Icon: Meta },
  microsoft: { label: 'Microsoft', Icon: Microsoft },
  minimax: { label: 'MiniMax', Icon: Minimax },
  mistral: { label: 'Mistral', Icon: Mistral },
  nova: { label: 'Amazon Nova', Icon: Nova },
  nvidia: { label: 'NVIDIA', Icon: Nvidia },
  openrouter: { label: 'OpenRouter', Icon: OpenRouter },
  perplexity: { label: 'Perplexity', Icon: Perplexity },
  qwen: { label: 'Qwen', Icon: Qwen },
  sakana: { label: 'Sakana', Icon: Sakana },
  stepfun: { label: 'StepFun', Icon: Stepfun },
  upstage: { label: 'Upstage', Icon: Upstage },
  xiaomimimo: { label: 'Xiaomi MiMo', Icon: XiaomiMiMo },
  zai: { label: 'Z.ai', Icon: ZAI },
} as const satisfies Record<string, VendorIcon>
/** The key of each icon of {@link VENDOR_ICONS}, for code that names one icon. */
export const VendorIconKey = {
  ai21: 'ai21',
  baidu: 'baidu',
  bytedance: 'bytedance',
  cohere: 'cohere',
  deepseek: 'deepseek',
  fireworks: 'fireworks',
  gemini: 'gemini',
  grok: 'grok',
  hunyuan: 'hunyuan',
  ibm: 'ibm',
  kimi: 'kimi',
  liquid: 'liquid',
  meta: 'meta',
  microsoft: 'microsoft',
  minimax: 'minimax',
  mistral: 'mistral',
  nova: 'nova',
  nvidia: 'nvidia',
  openrouter: 'openrouter',
  perplexity: 'perplexity',
  qwen: 'qwen',
  sakana: 'sakana',
  stepfun: 'stepfun',
  upstage: 'upstage',
  xiaomimimo: 'xiaomimimo',
  zai: 'zai',
} as const satisfies { [K in keyof typeof VENDOR_ICONS]: K }
export type VendorIconKey = keyof typeof VENDOR_ICONS
