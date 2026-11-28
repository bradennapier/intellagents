/**
 * Edits Ask preferences as a draft. Save applies the draft to the next request in any thread.
 * @packageDocumentation
 */
import './chatSettings.css'
import { ChevronRightIcon, Settings2Icon, XIcon } from 'lucide-react'
import { type FormEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ApprovalMode,
  ChatLimits,
  DEFAULT_CHAT_PREFERENCES,
  ReasoningEffort,
  ToolAccess,
  type ChatPreferences,
  type ChatSettings,
} from '../../shared/chat-settings'
import type { ModelInfo } from '../../shared/contract'
import { announce } from '../shell/announce'
import { ConnectorSettings } from './ConnectorSettings'
import type { ExplorerAccount } from '../data/account'

interface ChatSettingsProps {
  models: readonly ModelInfo[]
  preferences: ChatPreferences
  account: ExplorerAccount | undefined
  revision: string | null
  saving: boolean
  legacy: ChatPreferences | null
  onChange: (next: ChatPreferences, revision?: string | null) => Promise<boolean>
  storageError: string | null
  demo?: boolean
}

interface FieldProps {
  name: string
  label: string
  description?: string | undefined
  children: ReactNode
}

function Field({ name, label, description, children }: FieldProps) {
  return (
    <div className="ask-setting-row">
      <div className="ask-setting-label">
        <label htmlFor={name}>{label}</label>
        {description && <p id={`${name}-help`}>{description}</p>}
      </div>
      {children}
    </div>
  )
}

const EFFORT = [
  { value: ReasoningEffort.Default, label: 'Model default' },
  { value: ReasoningEffort.Low, label: 'Low' },
  { value: ReasoningEffort.Medium, label: 'Medium' },
  { value: ReasoningEffort.High, label: 'High' },
  { value: ReasoningEffort.ExtraHigh, label: 'Extra high' },
  { value: ReasoningEffort.Max, label: 'Maximum' },
]
const ACCESS = [
  { value: ToolAccess.Full, label: 'Read and change data' },
  { value: ToolAccess.ReadOnly, label: 'Read only' },
  { value: ToolAccess.None, label: 'No tools' },
]
const APPROVAL = [
  { value: ApprovalMode.Required, label: 'Use tool defaults' },
  { value: ApprovalMode.AllWrites, label: 'Ask before every change' },
]

interface ChoiceProps<T extends string> {
  id: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}

function Choice<T extends string>({ id, value, options, onChange }: ChoiceProps<T>) {
  return (
    <select
      className="menu-select"
      id={id}
      aria-describedby={`${id}-help`}
      value={value}
      onChange={(event) => {
        const selected = options.find((option) => option.value === event.target.value)
        if (selected) onChange(selected.value)
      }}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

function SettingsDialog({
  models,
  preferences,
  onChange,
  storageError,
  demo,
  account,
  revision,
  saving,
  legacy,
  onClose,
}: ChatSettingsProps & { onClose: () => void }) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(preferences)
  const initialRevision = useRef(revision)
  const [steps, setSteps] = useState(String(draft.settings.maxSteps))
  const [tokens, setTokens] = useState(String(draft.settings.maxOutputTokens ?? ''))
  const [status, setStatus] = useState('')
  const defaultModel = models.find((model) => !model.unavailableReason)
  const selectedModel = models.find((model) => model.id === draft.defaultModel && !model.unavailableReason)
  const hasTools = draft.settings.toolAccess !== ToolAccess.None

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element || element.open) return
    element.showModal()
    element.querySelector<HTMLSelectElement>('select:enabled')?.focus()
  }, [])

  function setSetting<K extends keyof ChatSettings>(key: K, value: ChatSettings[K]) {
    setDraft((current) => ({ ...current, settings: { ...current.settings, [key]: value } }))
    setStatus('')
  }

  function reset() {
    setDraft(DEFAULT_CHAT_PREFERENCES)
    setSteps(String(DEFAULT_CHAT_PREFERENCES.settings.maxSteps))
    setTokens('')
    setStatus('Default settings selected. Save to apply them.')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    const saved = await onChange(
      {
        defaultModel: draft.defaultModel,
        settings: {
          ...draft.settings,
          maxSteps: hasTools ? Number(steps) : draft.settings.maxSteps,
          maxOutputTokens: tokens.trim() === '' ? undefined : Number(tokens),
        },
      },
      initialRevision.current,
    )
    if (saved) {
      dialog.current?.close()
      announce('Chat settings saved.')
    } else {
      setStatus('Ask could not confirm the save. Your draft is still open.')
    }
  }

  return (
    <dialog
      ref={dialog}
      className="ask-settings-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-scope`}
      onClose={(event) => {
        event.stopPropagation()
        onClose()
      }}
      onCancel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
      }}
    >
      <form className="ask-settings-form" onSubmit={save}>
        <header className="ask-settings-head">
          <div>
            <h2 id={`${id}-title`}>Chat settings</h2>
            <p id={`${id}-scope`}>
              {demo
                ? 'This browser saves demo settings separately. Demo replies use sample data.'
                : `Ask saves these settings in the server database for ${account?.username}. They apply to your next message in any thread on any browser.`}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close chat settings"
            title="Close chat settings"
            onClick={() => dialog.current?.close()}
          >
            <XIcon aria-hidden />
          </button>
        </header>

        <div className="ask-settings-body">
          {legacy && (
            <p>
              This browser has settings from an earlier version. Import its model, tool choices, selected services, and
              limits into your empty account settings.{' '}
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  if (await onChange(legacy, null)) dialog.current?.close()
                }}
              >
                Import browser settings
              </button>
            </p>
          )}
          <fieldset>
            <legend>Model and replies</legend>
            <Field
              name={`${id}-model`}
              label="Default model"
              description={
                draft.defaultModel && models.length && !selectedModel
                  ? 'Your previous model is unavailable. Ask now uses the server default.'
                  : undefined
              }
            >
              <select
                className="menu-select"
                id={`${id}-model`}
                aria-describedby={
                  draft.defaultModel && models.length && !selectedModel ? `${id}-model-help` : undefined
                }
                disabled={!defaultModel}
                value={selectedModel?.id ?? ''}
                onChange={(event) => {
                  setDraft({ ...draft, defaultModel: event.target.value || null })
                  setStatus('')
                }}
              >
                <option value="">
                  {defaultModel ? `Server default · ${defaultModel.label}` : 'Model list unavailable'}
                </option>
                {models.map((model) => (
                  <option key={model.id} value={model.id} disabled={!!model.unavailableReason}>
                    {model.label}
                    {model.unavailableReason && ' · ' + model.unavailableReason}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              name={`${id}-effort`}
              label="Reasoning effort"
              description="Higher effort gives the model more time to work through a question."
            >
              <Choice
                id={`${id}-effort`}
                value={draft.settings.reasoningEffort}
                options={EFFORT}
                onChange={(value) => setSetting('reasoningEffort', value)}
              />
            </Field>
          </fieldset>

          <fieldset>
            <legend>Tools and approvals</legend>
            <Field
              name={`${id}-access`}
              label="Tool access"
              description="Choose how Ask can use the database when it answers."
            >
              <Choice
                id={`${id}-access`}
                value={draft.settings.toolAccess}
                options={ACCESS}
                onChange={(value) => setSetting('toolAccess', value)}
              />
            </Field>
            {draft.settings.toolAccess === ToolAccess.Full && (
              <Field
                name={`${id}-approval`}
                label="Approve changes"
                description="Tool defaults ask before destructive SQL. Ask saves notes, tags, dashboards and dashboard panels with no question. Select “Ask before every change” to review those too."
              >
                <Choice
                  id={`${id}-approval`}
                  value={draft.settings.approvalMode}
                  options={APPROVAL}
                  onChange={(value) => setSetting('approvalMode', value)}
                />
              </Field>
            )}
            {hasTools && (
              <Field
                name={`${id}-code`}
                label="Code Mode"
                description="Ask uses TypeScript for all analytics reads. A program can inspect the data, combine query results, and return a table or chart."
              >
                <input
                  id={`${id}-code`}
                  type="checkbox"
                  checked={draft.settings.codeMode}
                  aria-describedby={`${id}-code-help`}
                  onChange={(event) => setSetting('codeMode', event.target.checked)}
                />
              </Field>
            )}
          </fieldset>

          <ConnectorSettings
            account={account}
            demo={demo ?? false}
            toolAccess={draft.settings.toolAccess}
            selected={draft.settings.connectors}
            onSelect={(ids) => setSetting('connectors', ids)}
            onManage={() => dialog.current?.close()}
          />

          <details className="disclose ask-settings-limits">
            <summary>
              <ChevronRightIcon aria-hidden />
              Advanced limits
            </summary>
            <Field
              name={`${id}-tokens`}
              label="Output token limit"
              description="Tokens are small pieces of text. Choose 1 to 128,000 tokens per model step, or leave this empty for the model default."
            >
              <input
                id={`${id}-tokens`}
                type="number"
                inputMode="numeric"
                min={ChatLimits.minOutputTokens}
                max={ChatLimits.maxOutputTokens}
                step={1}
                placeholder="Model default"
                aria-describedby={`${id}-tokens-help`}
                value={tokens}
                onChange={(event) => {
                  setTokens(event.target.value)
                  setStatus('')
                }}
              />
            </Field>
            {hasTools && (
              <Field
                name={`${id}-steps`}
                label="Maximum model steps"
                description={`Each step lets the model answer or call tools. Choose ${ChatLimits.minSteps} to ${ChatLimits.maxSteps} steps per message.`}
              >
                <input
                  id={`${id}-steps`}
                  type="number"
                  inputMode="numeric"
                  required
                  min={ChatLimits.minSteps}
                  max={ChatLimits.maxSteps}
                  step={1}
                  aria-describedby={`${id}-steps-help`}
                  value={steps}
                  onChange={(event) => {
                    setSteps(event.target.value)
                    setStatus('')
                  }}
                />
              </Field>
            )}
          </details>
          {storageError && (
            <p className="ask-settings-error" role="alert">
              {storageError}
            </p>
          )}
          <p className="ask-settings-status" role="status">
            {status}
          </p>
        </div>

        <footer className="ask-settings-actions">
          <button className="ask-settings-reset" type="button" onClick={reset}>
            Restore defaults
          </button>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="ask-settings-save" type="submit" disabled={saving}>
            Save settings
          </button>
        </footer>
      </form>
    </dialog>
  )
}

export function ChatSettingsButton(props: ChatSettingsProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label="Chat settings"
        title="Chat settings"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Settings2Icon aria-hidden />
      </button>
      {open && createPortal(<SettingsDialog {...props} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}
