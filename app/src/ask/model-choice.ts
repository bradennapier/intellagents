/** @packageDocumentation The model choices of the model pickers and of the Ask composer (spec settings-onboarding M2). */
import type { ModelInfo } from '../../shared/contract'
import type { ModelChoice } from '../../shared/providers'

/** The `<option>` value of a model choice. JSON, because a model ID can hold any character. */
export const choiceKey = (choice: ModelChoice): string => JSON.stringify([choice.provider, choice.model])

/** The choice of a catalog model. */
export const choiceOf = (model: ModelInfo): ModelChoice => ({ provider: model.providerId, model: model.id })

/** True when `model` is the model of `choice`. */
export const isChoice = (model: ModelInfo, choice: ModelChoice | null | undefined): boolean =>
  !!choice && model.providerId === choice.provider && model.id === choice.model

/**
 * The model of the next Ask message, or `undefined`: Ask then sends nothing.
 * - With a `chosen` model of the account: that model only while it is available. Ask never moves to another provider on its own, because an account can choose a local model to keep its session data on this computer.
 * - With no `chosen` model: the first available model. The server lists the Ask feature model of the install first.
 */
export function askModel(models: readonly ModelInfo[], chosen: ModelChoice | null): ModelInfo | undefined {
  return chosen
    ? models.find((model) => isChoice(model, chosen) && !model.unavailableReason)
    : models.find((model) => !model.unavailableReason)
}
