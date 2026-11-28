import { useId } from 'react'
import type { ModelInfo } from '../../../shared/contract'

const PROVIDER_LABEL: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  meta: 'Meta',
}

interface ModelPickerProps {
  models: readonly ModelInfo[]
  value: string | undefined
  onChange: (model: string) => void
  disabled?: boolean
}

/**
 * Model choice for the next message, from `GET /api/ai/models`. A native `<select>`, grouped by provider.
 * - The next request uses the selected model.
 */
export function ModelPicker({ models, value, onChange, disabled = false }: ModelPickerProps) {
  const id = useId()
  const providers = [...new Set(models.map((model) => model.provider))]
  return (
    <div className="ask-model-picker relative inline-flex min-w-0 items-center">
      <label htmlFor={id} className="sr-only">
        Model
      </label>
      <select
        id={id}
        value={value ?? ''}
        disabled={disabled || !value}
        onChange={(event) => onChange(event.target.value)}
        className="menu-select h-7 max-w-[11rem] min-w-0 cursor-pointer truncate rounded-md border bg-transparent ps-2 pe-2 text-md font-medium text-ink-2 transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"
      >
        {!value ? <option value="">No model selected</option> : null}
        {providers.map((provider) => (
          <optgroup
            key={provider}
            label={Object.hasOwn(PROVIDER_LABEL, provider) ? PROVIDER_LABEL[provider] : provider}
          >
            {models
              .filter((model) => model.provider === provider)
              .map((model) => (
                <option key={model.id} value={model.id} disabled={!!model.unavailableReason}>
                  {model.label}
                  {model.unavailableReason && ' · ' + model.unavailableReason}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </div>
  )
}
