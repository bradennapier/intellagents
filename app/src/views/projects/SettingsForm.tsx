import { type ReactNode, type SubmitEvent, useId, useMemo, useRef, useState } from 'react'
import { ProjectKey, type ProjectSettingsInput, type TicketSettings } from '../../../shared/contract'
import { announce } from '../../shell/announce'
import { PrefixField } from './PrefixField'
import {
  FIELD_ORDER,
  isChanged,
  mergePrefixes,
  type SettingsDraft,
  SettingsField,
  templateFromTicketLink,
  ticketExample,
  validateDraft,
} from './projects-model'
import { linearTicketId } from '../../data/linear'
import { LinearTicketLink } from '../../shell/linear/LinearTicket'

export interface SettingsFormProps {
  /** The stored values. The form starts from them, and Revert goes back to them. */
  saved: SettingsDraft
  /**
   * The defaults, for a project form: placeholders, help text and the live example fall back to them.
   * - Absent in the defaults card.
   */
  defaults?: TicketSettings
  /** Shows the repository URL field, with this placeholder (the detected URL). `null` in the defaults card: the server refuses a URL for `*`. */
  repoPlaceholder: string | null
  /** Stores the values. A rejection shows its message in the form, and the typed values stay. */
  onSave: (input: ProjectSettingsInput) => Promise<unknown>
  /** Shows a Cancel button. */
  onCancel?: () => void
  /** Shows a Revert button. */
  revert?: boolean
  /** Controls after the buttons, for example "Use the defaults". */
  extra?: ReactNode
  /** The project that the form saves. `*` (the defaults card) needs 1 or more prefixes ({@link validateDraft}). */
  project?: string
  /** Shows the alias field, with the project name as the placeholder. Absent in the defaults card: the server refuses an alias for `*`. */
  aliasPlaceholder?: string
}

const FIELD_LABELS: Readonly<Record<SettingsField, string>> = {
  [SettingsField.Alias]: 'Alias',
  [SettingsField.RepoUrl]: 'Repository URL',
  [SettingsField.TicketPrefixes]: 'Ticket prefixes',
  [SettingsField.TicketUrl]: 'Ticket link',
}

/**
 * The ticket and repository fields of the defaults card and the edit dialog.
 * - Validation runs {@link validateDraft}, the zod schema of the server. An error shows after the owner leaves the field or tries to save (modern-web-guidance "validate-input-after-interaction").
 * - `aria-invalid` and the error id in `aria-describedby` follow the shown error only (modern-web-guidance "accessible-error-announcement"). A failed save moves the focus to the first field with an error.
 * - Save is `disabled` with no change, and `aria-disabled` while a value is not valid, so a press still shows the errors and moves the focus (modern-web-guidance "forms").
 */
export function SettingsForm({
  saved,
  defaults,
  repoPlaceholder,
  onSave,
  onCancel,
  revert = false,
  extra,
  project = '',
  aliasPlaceholder,
}: SettingsFormProps) {
  const [draft, setDraft] = useState(saved)
  const [touched, setTouched] = useState<ReadonlySet<SettingsField>>(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [pending, setPending] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const ticketInput = useRef<HTMLInputElement>(null)
  const base = useId()
  const ids = {
    [SettingsField.Alias]: `${base}-alias`,
    [SettingsField.RepoUrl]: `${base}-repo`,
    [SettingsField.TicketPrefixes]: `${base}-prefixes`,
    [SettingsField.TicketUrl]: `${base}-ticket`,
  }

  const check = useMemo(() => validateDraft(draft, project), [draft, project])
  const changed = isChanged(draft, saved)
  const valid = check.input !== undefined
  const shown = (field: SettingsField): string | undefined =>
    submitted || touched.has(field) ? check.errors[field] : undefined

  const touch = (field: SettingsField) => {
    setTouched((previous) => (previous.has(field) ? previous : new Set([...previous, field])))
    const error = check.errors[field]
    if (error && !touched.has(field) && !submitted) announce(`${FIELD_LABELS[field]}: ${error}`)
  }
  const patch = (next: Partial<SettingsDraft>) => {
    setDraft((previous) => ({ ...previous, ...next }))
    setServerError(null)
  }

  const describedBy = (field: SettingsField, ...help: string[]) =>
    [...help, ...(shown(field) ? [`${ids[field]}-error`] : [])].join(' ')

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending || !changed) return
    setSubmitted(true)
    if (!check.input) {
      const first = FIELD_ORDER.find(
        (field) =>
          check.errors[field] &&
          (field !== SettingsField.RepoUrl || repoPlaceholder !== null) &&
          (field !== SettingsField.Alias || aliasPlaceholder !== undefined),
      )
      if (first) formRef.current?.querySelector<HTMLElement>(`#${CSS.escape(ids[first])}`)?.focus()
      return
    }
    setPending(true)
    setServerError(null)
    try {
      await onSave(check.input)
      announce('Saved')
    } catch (error) {
      setServerError(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  const prefixesForExample = mergePrefixes(draft.ticket_prefixes, draft.prefix_text)
  const example = ticketExample(
    prefixesForExample.length > 0 ? prefixesForExample : (defaults?.ticket_prefixes ?? []),
    draft.ticket_url.trim() || (defaults?.ticket_url ?? ''),
  )
  const template = templateFromTicketLink(draft.ticket_url)
  const defaultsHelp = defaults ? ' Leave empty to use the defaults.' : ''

  return (
    <form ref={formRef} className="settings-form" noValidate onSubmit={(event) => void submit(event)}>
      {aliasPlaceholder !== undefined ? (
        <div className="view-field">
          <label htmlFor={ids[SettingsField.Alias]}>{FIELD_LABELS[SettingsField.Alias]}</label>
          <input
            id={ids[SettingsField.Alias]}
            type="text"
            value={draft.alias}
            placeholder={aliasPlaceholder}
            autoComplete="off"
            aria-invalid={Boolean(shown(SettingsField.Alias))}
            aria-describedby={describedBy(SettingsField.Alias, `${ids[SettingsField.Alias]}-help`)}
            onChange={(event) => patch({ alias: event.target.value })}
            onBlur={() => touch(SettingsField.Alias)}
          />
          <p id={`${ids[SettingsField.Alias]}-help`} className="view-field-hint">
            The app shows this name in place of the project name. Filters and links keep the project name. Leave empty
            to show the project name.
          </p>
          <FieldError id={`${ids[SettingsField.Alias]}-error`} text={shown(SettingsField.Alias)} />
        </div>
      ) : null}

      {repoPlaceholder !== null ? (
        <div className="view-field">
          <label htmlFor={ids[SettingsField.RepoUrl]}>{FIELD_LABELS[SettingsField.RepoUrl]}</label>
          <input
            id={ids[SettingsField.RepoUrl]}
            type="url"
            inputMode="url"
            value={draft.repo_url}
            placeholder={repoPlaceholder || 'https://github.com/owner/name'}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(shown(SettingsField.RepoUrl))}
            aria-describedby={describedBy(SettingsField.RepoUrl, `${ids[SettingsField.RepoUrl]}-help`)}
            onChange={(event) => patch({ repo_url: event.target.value })}
            onBlur={() => touch(SettingsField.RepoUrl)}
          />
          <p id={`${ids[SettingsField.RepoUrl]}-help`} className="view-field-hint">
            Leave empty to use the detected repository.
          </p>
          <FieldError id={`${ids[SettingsField.RepoUrl]}-error`} text={shown(SettingsField.RepoUrl)} />
        </div>
      ) : null}

      <div className="view-field">
        <label htmlFor={ids[SettingsField.TicketPrefixes]}>{FIELD_LABELS[SettingsField.TicketPrefixes]}</label>
        <PrefixField
          id={ids[SettingsField.TicketPrefixes]}
          label={FIELD_LABELS[SettingsField.TicketPrefixes]}
          chips={draft.ticket_prefixes}
          text={draft.prefix_text}
          onChange={(chips, text) => patch({ ticket_prefixes: chips, prefix_text: text })}
          onBlur={() => touch(SettingsField.TicketPrefixes)}
          bad={check.badPrefixes}
          placeholder={defaults && defaults.ticket_prefixes.length > 0 ? defaults.ticket_prefixes.join(' ') : 'ENG PRO'}
          describedBy={describedBy(SettingsField.TicketPrefixes, `${ids[SettingsField.TicketPrefixes]}-help`)}
          invalid={Boolean(shown(SettingsField.TicketPrefixes))}
        />
        <p id={`${ids[SettingsField.TicketPrefixes]}-help`} className="view-field-hint">
          Each prefix has 2 to 10 letters. Separate prefixes with a space or a comma.
          {project === ProjectKey.Defaults ? ' Give at least one prefix.' : defaultsHelp}
        </p>
        <FieldError id={`${ids[SettingsField.TicketPrefixes]}-error`} text={shown(SettingsField.TicketPrefixes)} />
      </div>

      <div className="view-field">
        <label htmlFor={ids[SettingsField.TicketUrl]}>{FIELD_LABELS[SettingsField.TicketUrl]}</label>
        <div className="ticket-url-row">
          <input
            ref={ticketInput}
            id={ids[SettingsField.TicketUrl]}
            type="url"
            inputMode="url"
            value={draft.ticket_url}
            placeholder={defaults?.ticket_url || 'https://linear.app/team/issue/{id}'}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(shown(SettingsField.TicketUrl))}
            aria-describedby={describedBy(
              SettingsField.TicketUrl,
              `${ids[SettingsField.TicketUrl]}-help`,
              `${ids[SettingsField.TicketUrl]}-example`,
            )}
            onChange={(event) => patch({ ticket_url: event.target.value })}
            onBlur={() => touch(SettingsField.TicketUrl)}
          />
          {template ? (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                patch({ ticket_url: template })
                ticketInput.current?.focus()
              }}
            >
              Use as template
            </button>
          ) : null}
        </div>
        <p id={`${ids[SettingsField.TicketUrl]}-help`} className="view-field-hint">
          Use {'{id}'} where the ticket ID goes.{defaultsHelp}
        </p>
        <FieldError id={`${ids[SettingsField.TicketUrl]}-error`} text={shown(SettingsField.TicketUrl)} />
        <p id={`${ids[SettingsField.TicketUrl]}-example`} className="ticket-example">
          {example ? (
            <>
              <span className="mono">{example.id}</span> opens{' '}
              {linearTicketId(example.url) ? (
                <LinearTicketLink identifier={example.id} href={example.url} target="_blank" rel="noreferrer noopener">
                  {example.url}
                </LinearTicketLink>
              ) : (
                <a href={example.url} target="_blank" rel="noreferrer noopener">
                  {example.url}
                </a>
              )}
            </>
          ) : (
            <span className="none">No example: add a prefix and a link with {'{id}'}.</span>
          )}
        </p>
      </div>

      {serverError ? (
        <p role="alert" className="view-alert">
          The settings were not saved. {serverError}
        </p>
      ) : null}

      <div className="settings-actions">
        <button
          type="submit"
          className="view-button"
          disabled={!changed || pending}
          aria-disabled={changed && !valid ? true : undefined}
        >
          {pending ? 'Saving' : 'Save'}
        </button>
        {revert ? (
          <button
            type="button"
            className="text-button"
            disabled={!changed || pending}
            onClick={() => {
              setDraft(saved)
              setTouched(new Set())
              setSubmitted(false)
              setServerError(null)
            }}
          >
            Revert
          </button>
        ) : null}
        {onCancel ? (
          <button type="button" className="text-button" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        {extra}
      </div>
    </form>
  )
}

/** The error text under a field, hidden when there is no error. The id stays in the page, so `aria-describedby` can name it as soon as it shows. */
function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return (
    <p id={id} className="field-error" hidden={!text}>
      {text}
    </p>
  )
}
