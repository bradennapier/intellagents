import { XIcon } from 'lucide-react'
import { type ChangeEvent, type KeyboardEvent, useRef } from 'react'
import { mergePrefixes } from './projects-model'

export interface PrefixFieldProps {
  id: string
  label: string
  chips: readonly string[]
  /** The typed text that is not a chip yet. */
  text: string
  onChange: (chips: string[], text: string) => void
  /** Called when the field loses focus, after the pending text became chips. */
  onBlur: () => void
  /** Indexes of chips that are not valid: they show the error state. */
  bad: ReadonlySet<number>
  placeholder?: string
  /** Ids of the help text and, while shown, the error. */
  describedBy: string
  invalid: boolean
}

/** The last separator in typed or pasted text: the text before it becomes chips, the text after it stays in the input. */
const LAST_SEPARATOR = /[\s,](?=[^\s,]*$)/

/**
 * The ticket prefixes field: removable chips, then a text input (modern-web-guidance "forms": a visible label, `aria-describedby` help).
 * - A space, a comma, Enter or leaving the field turns the typed text into chips. Backspace in an empty input removes the last chip.
 * - The text changes to upper case as the owner types.
 * - The chip list is a plain `<ul>` with one remove button per chip, so a screen reader reads each prefix and each button by name.
 * <agent>Enter checks `isComposing` and `keyCode` 229 (modern-web-guidance "ime-safe-enter-submit"), and only takes Enter when there is text, so Enter in an empty field still submits the form.</agent>
 */
export function PrefixField({
  id,
  label,
  chips,
  text,
  onChange,
  onBlur,
  bad,
  placeholder,
  describedBy,
  invalid,
}: PrefixFieldProps) {
  const input = useRef<HTMLInputElement>(null)

  const commit = (value: string) => onChange(mergePrefixes(chips, value), '')

  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value.toUpperCase()
    const last = value.search(LAST_SEPARATOR)
    if (last === -1) return onChange([...chips], value)
    onChange(mergePrefixes(chips, value.slice(0, last)), value.slice(last + 1))
  }

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && text.trim() !== '') {
      event.preventDefault()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      commit(text)
    } else if (event.key === 'Backspace' && text === '' && chips.length > 0) {
      event.preventDefault()
      onChange(chips.slice(0, -1), '')
    }
  }

  const remove = (index: number) => {
    onChange(
      chips.filter((_, at) => at !== index),
      text,
    )
    input.current?.focus()
  }

  return (
    <div className="prefix-box" data-invalid={invalid ? '' : undefined}>
      {chips.length > 0 ? (
        <ul className="prefix-chips" aria-label={`${label}, ${chips.length}`}>
          {chips.map((chip, index) => (
            <li key={chip} className="chip prefix-chip" data-bad={bad.has(index) ? '' : undefined}>
              <span>{chip}</span>
              <button
                type="button"
                className="prefix-remove"
                aria-label={`Remove ${chip}`}
                onClick={() => remove(index)}
              >
                <XIcon aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        ref={input}
        id={id}
        type="text"
        value={text}
        placeholder={chips.length === 0 ? placeholder : undefined}
        autoCapitalize="characters"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-describedby={describedBy}
        aria-invalid={invalid}
        onChange={change}
        onKeyDown={keyDown}
        onBlur={() => {
          if (text.trim() !== '') commit(text)
          onBlur()
        }}
      />
    </div>
  )
}
