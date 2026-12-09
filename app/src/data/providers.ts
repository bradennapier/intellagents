/**
 * The provider list query (`GET` {@link ProviderPath.List}). The Settings cards, the setup dialog and the hook analysis controls share its cache.
 * @packageDocumentation
 */
import { AiFeature, ProviderPath, providersAnswerSchema, type ProvidersAnswer } from '../../shared/providers'
import { requestJson } from './account'

export const providersKey = ['ai-providers'] as const

export const fetchProviders = (signal?: AbortSignal): Promise<ProvidersAnswer> =>
  requestJson(ProviderPath.List, providersAnswerSchema, signal ? { signal } : {})

/** The name of the provider of the model of `feature`. `''` when the feature has no model, or for an account that is not an owner. */
export function featureProviderName(answer: ProvidersAnswer | undefined, feature: AiFeature): string {
  const choice = answer?.features[feature]
  return (choice && answer?.providers.find((provider) => provider.id === choice.provider)?.name) || ''
}
