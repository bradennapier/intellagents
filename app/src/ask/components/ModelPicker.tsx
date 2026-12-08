import { useId } from 'react'
import type { ModelInfo } from '../../../shared/contract'
import type { ModelChoice } from '../../../shared/providers'
import { ModelMark } from '../../shell/agents/AgentMarks'

/** The `<option>` value of a model choice. JSON, because a model ID can hold any character. */
export const choiceKey = (choice: ModelChoice): string => JSON.stringify([choice.provider, choice.model])

/** The choice of a catalog model. */
export const choiceOf = (model: ModelInfo): ModelChoice => ({ provider: model.providerId, model: model.id })

/** True when `model` is the model of `choice`. */
export const isChoice = (model: ModelInfo, choice: ModelChoice | null | undefined): boolean =>
  !!choice && model.providerId === choice.provider && model.id === choice.model

/** The look of the picker in the Ask composer. A Settings field passes its own classes. */
const COMPOSER_CLASSES =
  'h-7 max-w-[11rem] min-w-0 cursor-pointer truncate rounded-md border bg-transparent ps-2 pe-2 text-md font-medium text-ink-2 transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none'

interface ModelPickerProps {
  models: readonly ModelInfo[]
  value: ModelChoice | null | undefined
  onChange: (choice: ModelChoice | null) => void
  disabled?: boolean
  /** The `id` of the `<select>`, for an outside `<label>`. Absent: the picker has its own hidden label "Model". */
  id?: string
  /** The text of a first option that chooses no model. Absent: that option shows only while no model is chosen. */
  emptyLabel?: string
  className?: string
  describedBy?: string
}

/**
 * A model choice from `GET /api/ai/models`: a `<select>` with `appearance: base-select` (`.menu-select`, `shell/shell.css`), grouped by provider.
 * - Each option shows the vendor icon of the model ({@link ModelMark}). A browser with no `base-select`, for example Firefox, shows the same select as text.
 * - A chosen model that is not in the list stays as a disabled option, so a feature does not lose its model when a provider is down.
 */
export function ModelPicker({
  models,
  value,
  onChange,
  disabled = false,
  id,
  emptyLabel,
  className = COMPOSER_CLASSES,
  describedBy,
}: ModelPickerProps) {
  const ownId = useId()
  const groups = new Map<string, { name: string; models: ModelInfo[] }>()
  for (const model of models) {
    const group = groups.get(model.providerId) ?? { name: model.providerName, models: [] }
    group.models.push(model)
    groups.set(model.providerId, group)
  }
  const missing = value && !models.some((model) => isChoice(model, value)) ? value : null
  const select = (
    <select
      id={id ?? ownId}
      value={value ? choiceKey(value) : ''}
      disabled={disabled || (emptyLabel === undefined && !value)}
      aria-describedby={describedBy}
      onChange={(event) => {
        const model = models.find((item) => choiceKey(choiceOf(item)) === event.target.value)
        onChange(model ? choiceOf(model) : null)
      }}
      className={`menu-select model-picker ${className}`}
    >
      {emptyLabel !== undefined || !value ? <option value="">{emptyLabel ?? 'No model selected'}</option> : null}
      {missing ? (
        <option value={choiceKey(missing)} disabled>
          {missing.model} (not available now)
        </option>
      ) : null}
      {[...groups].map(([providerId, group]) => (
        <optgroup key={providerId} label={group.name}>
          {group.models.map((model) => (
            <option
              key={choiceKey(choiceOf(model))}
              value={choiceKey(choiceOf(model))}
              disabled={!!model.unavailableReason}
            >
              <ModelMark harness="" model={model.id} />
              <span>
                {model.label}
                {model.unavailableReason && ' · ' + model.unavailableReason}
              </span>
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
  if (id) return select
  return (
    <div className="ask-model-picker relative inline-flex min-w-0 items-center">
      <label htmlFor={ownId} className="sr-only">
        Model
      </label>
      {select}
    </div>
  )
}
