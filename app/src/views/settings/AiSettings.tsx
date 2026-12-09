/**
 * The owner cards "AI providers" and "AI features" (spec settings-onboarding M2).
 * - Another account than an owner sees no card: `GET /api/ai/providers` answers `canChange: false`.
 * - The browser never gets a key, or the base address of a provider with a key (`app/server/providers.ts`).
 * @packageDocumentation
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BotIcon, SparklesIcon, XIcon, type LucideIcon } from 'lucide-react'
import { z } from 'zod'
import { modelInfoSchema, type ModelInfo } from '../../../shared/contract'
import {
  AiFeature,
  CLIPROXYAPI_ADDRESS,
  type DetectAnswer,
  detectAnswerSchema,
  DetectStatus,
  type FeatureModels,
  featureTestAnswerSchema,
  type FeatureTestAnswer,
  type ModelChoice,
  KeyRule,
  PROVIDER_PRESETS,
  PROVIDER_PROBLEM_TEXT,
  ProviderProblem,
  ProviderKind,
  ProviderPath,
  ProviderPreset,
  providersAnswerSchema,
  type ProvidersAnswer,
  type ProviderView,
} from '../../../shared/providers'
import { ModelPicker } from '../../ask/components/ModelPicker'
import { accountHeaders, requestJson } from '../../data/account'
import { fetchProviders, providersKey } from '../../data/providers'
import { Card } from '../../shell/Card'
import './ai-settings.css'

const modelsKey = ['ai-settings-models'] as const

const KIND_LABEL: Record<ProviderKind, string> = {
  [ProviderKind.OpenAiCompatible]: 'OpenAI-compatible API',
  [ProviderKind.AnthropicCompatible]: 'Anthropic-compatible API',
}

const FEATURES: readonly { feature: AiFeature; label: string; empty: string; help: string }[] = [
  {
    feature: AiFeature.Ask,
    label: 'Ask',
    empty: 'First available model',
    help: 'Ask uses this model for each account that did not choose its own model.',
  },
  {
    feature: AiFeature.HookAnalysis,
    label: 'Hook analysis',
    empty: 'None (off)',
    help: 'An owner starts each hook analysis on the Hooks tab of a session or in the Hook analysis card. With no model, no analysis runs.',
  },
  {
    feature: AiFeature.SessionNotes,
    label: 'Session titles and summaries',
    empty: 'None (off)',
    help: 'The title job and "Write summary" on a session page use this model, unless a project has its own model. Each project sets its titles on the Projects page.',
  },
  {
    feature: AiFeature.ProjectSummaries,
    label: 'Project summaries',
    empty: 'None (off)',
    help: '"Write summary" on the Projects page and in Settings uses this model.',
  },
]

function CardTitle({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <h2 className="settings-title">
      <Icon aria-hidden="true" />
      {children}
    </h2>
  )
}

function keyText(provider: ProviderView): string {
  if (!provider.hasKey) return 'No key'
  return provider.keyEnd ? `Key ending in ${provider.keyEnd}` : 'Key saved'
}

/** Refreshes every list that a provider change can change, the Ask model list too. */
function useRefresh() {
  const client = useQueryClient()
  return (answer: ProvidersAnswer) => {
    client.setQueryData(providersKey, answer)
    void client.invalidateQueries({ queryKey: modelsKey })
    void client.invalidateQueries({ queryKey: ['ask-models'] })
  }
}

/**
 * The provider list and the model list of the owner cards. `answer` is `null` for an account that is not an owner.
 * - The setup dialog (`views/setup/SetupDialog.tsx`) uses the same queries, so a provider added there shows here at once.
 */
export function useAiSettings() {
  const providers = useQuery({
    queryKey: providersKey,
    queryFn: ({ signal }) => fetchProviders(signal),
  })
  const answer = providers.data?.canChange ? providers.data : null
  const models = useQuery({
    queryKey: modelsKey,
    enabled: !!answer?.providers.length,
    retry: false,
    queryFn: ({ signal }) => requestJson('/api/ai/models', z.array(modelInfoSchema), { signal }),
  })
  return { providers, answer, models }
}

export function AiSettingsCards({ accountId }: { accountId: string }) {
  const { providers, answer, models } = useAiSettings()
  if (providers.isError)
    return (
      <Card className="settings-ai" title={<CardTitle icon={BotIcon}>AI providers</CardTitle>}>
        <p role="alert">
          The AI settings could not load.{' '}
          <button type="button" className="text-button" onClick={() => void providers.refetch()}>
            Try again
          </button>
        </p>
      </Card>
    )
  if (!answer) return null
  return (
    <>
      <Card className="settings-ai" title={<CardTitle icon={BotIcon}>AI providers</CardTitle>}>
        <AiProviders accountId={accountId} answer={answer} />
      </Card>
      <Card className="settings-ai" title={<CardTitle icon={SparklesIcon}>AI features</CardTitle>}>
        <AiFeatures
          accountId={accountId}
          answer={answer}
          models={models.data ?? []}
          modelError={models.isError ? models.error.message : ''}
        />
      </Card>
    </>
  )
}

export function AiProviders({ accountId, answer }: { accountId: string; answer: ProvidersAnswer }) {
  const refresh = useRefresh()
  const [editing, setEditing] = useState<ProviderView | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')

  async function remove(provider: ProviderView) {
    if (busy || !window.confirm(`Remove ${provider.name}? Ask and the AI features stop using its models.`)) return
    setBusy(true)
    setFailure('')
    try {
      refresh(
        await requestJson(`${ProviderPath.List}/${encodeURIComponent(provider.id)}`, providersAnswerSchema, {
          method: 'DELETE',
          headers: accountHeaders(accountId),
        }),
      )
      setNotice(`Removed ${provider.name}.`)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The provider could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ai-settings">
      <p>
        Ask and the AI features use the models of these services. The keys stay on the server. This page shows only the
        last 4 characters of a key.
      </p>
      {answer.providers.length ? (
        <ul className="ai-provider-list">
          {answer.providers.map((provider) => (
            <li key={provider.id}>
              <div>
                <strong>{provider.name}</strong>
                <small>
                  {KIND_LABEL[provider.kind]}. {keyText(provider)}.
                </small>
                {provider.baseUrl ? <small>{provider.baseUrl}</small> : null}
                {provider.problem ? <small role="alert">{PROVIDER_PROBLEM_TEXT[provider.problem]}</small> : null}
                {provider.readOnly ? (
                  <small>
                    Change it with <code>./intellagents ask</code>.
                  </small>
                ) : null}
              </div>
              {provider.readOnly ? null : (
                <div className="toolbar">
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Edit ${provider.name}`}
                    disabled={busy}
                    onClick={() => setEditing(provider)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Remove ${provider.name}`}
                    disabled={busy}
                    onClick={() => void remove(provider)}
                  >
                    Remove
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No provider is connected. Ask and the AI features stay off until you add one.</p>
      )}
      <div className="toolbar">
        <button type="button" className="view-button" disabled={busy} onClick={() => setEditing('new')}>
          Add provider
        </button>
      </div>
      {failure ? <p role="alert">{failure}</p> : null}
      <p role="status">{notice}</p>
      {editing ? (
        <ProviderDialog
          accountId={accountId}
          provider={editing === 'new' ? null : editing}
          onSaved={(saved, message) => {
            refresh(saved)
            setNotice(message)
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  )
}

function Field({ id, label, children, help }: { id: string; label: string; children: ReactNode; help?: ReactNode }) {
  return (
    <div className="ai-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {help ? <small id={`${id}-help`}>{help}</small> : null}
    </div>
  )
}

/**
 * The "Add provider" and "Edit" dialog: a modal `<dialog>` that closes with Escape, Cancel and the close button, not with a click outside.
 * - CLIProxyAPI: the server looks for it on port 8317 first. Found: "Use it". 401: a key field. No answer: an address field.
 * - Each save runs the server test call first. A failed test shows the status and a fix, and the dialog stays open.
 */
function ProviderDialog({
  accountId,
  provider,
  onSaved,
  onClose,
}: {
  accountId: string
  provider: ProviderView | null
  onSaved: (answer: ProvidersAnswer, message: string) => void
  onClose: () => void
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [preset, setPreset] = useState<ProviderPreset>(ProviderPreset.CliProxyApi)
  const info = PROVIDER_PRESETS[preset]
  const [name, setName] = useState(provider?.name ?? info.name)
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? info.kind)
  const [baseUrl, setBaseUrl] = useState(provider ? (provider.baseUrl ?? '') : info.baseUrl)
  const [key, setKey] = useState('')
  const [detect, setDetect] = useState<DetectAnswer | 'checking' | null>(null)
  const [checkedKey, setCheckedKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const cliproxy = !provider && preset === ProviderPreset.CliProxyApi
  const result = cliproxy && typeof detect === 'object' ? detect : null
  const found = result?.status === DetectStatus.Found
  const needsKey = result?.status === DetectStatus.KeyRequired
  const keyLost = provider?.problem === ProviderProblem.Key
  const keyRule = keyLost || needsKey ? KeyRule.Required : provider ? KeyRule.Optional : info.key
  const title = provider ? `Edit ${provider.name}` : 'Add provider'

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element || element.open) return
    element.showModal()
    element.querySelector<HTMLElement>('select, input')?.focus()
  }, [])

  async function look(withKey: string) {
    setCheckedKey(withKey)
    setDetect('checking')
    setFailure('')
    try {
      setDetect(
        await requestJson(ProviderPath.Detect, detectAnswerSchema, {
          method: 'POST',
          headers: accountHeaders(accountId),
          body: JSON.stringify(withKey ? { key: withKey } : {}),
        }),
      )
    } catch (cause) {
      setDetect(null)
      setFailure(cause instanceof Error ? cause.message : 'The search for CLIProxyAPI failed.')
    }
  }

  useEffect(() => {
    if (cliproxy) void look('')
  }, [cliproxy])

  function choose(next: ProviderPreset) {
    const chosen = PROVIDER_PRESETS[next]
    setPreset(next)
    setName(chosen.name)
    setKind(chosen.kind)
    setBaseUrl(chosen.baseUrl)
    setKey('')
    setFailure('')
    setDetect(null)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setFailure('')
    const body = {
      name: name.trim(),
      kind,
      baseUrl: cliproxy && (found || detect === null) ? CLIPROXYAPI_ADDRESS : baseUrl,
      ...(key.trim() && { key: key.trim() }),
    }
    try {
      const answer = await requestJson(
        provider ? `${ProviderPath.List}/${encodeURIComponent(provider.id)}` : ProviderPath.List,
        providersAnswerSchema,
        { method: provider ? 'PUT' : 'POST', headers: accountHeaders(accountId), body: JSON.stringify(body) },
      )
      onSaved(answer, provider ? `Saved ${body.name}.` : `Added ${body.name}.`)
      dialog.current?.close()
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The provider could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const keyHelp = keyLost
    ? PROVIDER_PROBLEM_TEXT[ProviderProblem.Key]
    : provider?.hasKey && provider.keyEnd
      ? `Leave it empty to keep the key ending in ${provider.keyEnd}.`
      : provider?.hasKey
        ? 'Leave it empty to keep the saved key.'
        : info.keyPage
          ? 'Make a key on the key page of the service.'
          : keyRule === KeyRule.Optional
            ? 'Optional. A local server can work with no key.'
            : undefined
  const showAddress = !cliproxy || result?.status === DetectStatus.NotFound
  const showKey =
    keyRule !== KeyRule.None &&
    (!cliproxy || (result !== null && !found) || (detect === 'checking' && checkedKey !== ''))

  return (
    <dialog ref={dialog} className="ai-provider-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
      <header className="ai-provider-dialog-head">
        <h1 id={`${id}-title`}>{title}</h1>
        <button
          type="button"
          className="icon-button"
          aria-label={`Close ${title}`}
          onClick={() => dialog.current?.close()}
        >
          <XIcon aria-hidden />
        </button>
      </header>
      <form className="ai-provider-form" method="post" onSubmit={(event) => void save(event)}>
        {provider ? null : (
          <Field id={`${id}-preset`} label="Service">
            <select
              id={`${id}-preset`}
              className="menu-select ai-select"
              value={preset}
              onChange={(event) => choose(event.target.value as ProviderPreset)}
            >
              {Object.values(ProviderPreset).map((value) => (
                <option key={value} value={value}>
                  {PROVIDER_PRESETS[value].label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {cliproxy ? (
          <div className="ai-detect" aria-live="polite">
            {detect === 'checking' ? <p>Looking for CLIProxyAPI on port 8317…</p> : null}
            {result?.status === DetectStatus.Found ? <p>Found CLIProxyAPI with {result.models} models.</p> : null}
            {needsKey ? (
              <p>
                CLIProxyAPI answered on port 8317, but it needs a key. {checkedKey ? 'The key was not accepted. ' : ''}
                Enter a key from <code>api-keys</code> in its config.
              </p>
            ) : null}
            {result?.status === DetectStatus.NotFound ? (
              <p>Not found on port 8317. Enter the address of your CLIProxyAPI.</p>
            ) : null}
          </div>
        ) : (
          <Field id={`${id}-name`} label="Name">
            <input
              id={`${id}-name`}
              name="name"
              value={name}
              required
              maxLength={80}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        {(provider || preset === ProviderPreset.Other) && (
          <Field id={`${id}-kind`} label="API format">
            <select
              id={`${id}-kind`}
              className="menu-select ai-select"
              value={kind}
              onChange={(event) => setKind(event.target.value as ProviderKind)}
            >
              {Object.values(ProviderKind).map((value) => (
                <option key={value} value={value}>
                  {KIND_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
        )}
        {showAddress ? (
          <Field
            id={`${id}-base`}
            label="Base address"
            help={
              provider?.hasKey
                ? 'Leave it empty to keep the current address. A new address needs the key again.'
                : 'The address before /v1. The server changes localhost to the computer of the install.'
            }
          >
            <input
              id={`${id}-base`}
              name="baseUrl"
              type="url"
              inputMode="url"
              value={baseUrl}
              required={!provider?.hasKey}
              placeholder={cliproxy ? CLIPROXYAPI_ADDRESS : 'https://'}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={`${id}-base-help`}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </Field>
        ) : null}
        {showKey ? (
          <Field
            id={`${id}-key`}
            label={keyRule === KeyRule.Required ? 'API key' : 'API key (optional)'}
            help={
              info.keyPage && !provider ? (
                <>
                  {keyHelp}{' '}
                  <a href={info.keyPage} target="_blank" rel="noreferrer">
                    Open the {info.name} key page
                  </a>
                </>
              ) : (
                keyHelp
              )
            }
          >
            <input
              id={`${id}-key`}
              name="key"
              type="password"
              value={key}
              required={keyRule === KeyRule.Required && (!provider?.hasKey || keyLost)}
              autoComplete="new-password"
              spellCheck={false}
              aria-describedby={keyHelp ? `${id}-key-help` : undefined}
              onChange={(event) => setKey(event.target.value)}
            />
          </Field>
        ) : null}
        {failure ? <p role="alert">{failure}</p> : null}
        <div className="toolbar ai-provider-actions">
          {needsKey ? (
            <button type="button" className="text-button" disabled={!key.trim()} onClick={() => void look(key.trim())}>
              Check again
            </button>
          ) : null}
          <button type="button" className="text-button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="view-button" disabled={busy || detect === 'checking' || needsKey}>
            {busy ? 'Testing…' : found ? 'Use it' : 'Test and save'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

/**
 * The "Test" button of one feature. It tests the model that the picker shows now, also before a save.
 * - The parent sets `key` to the choice, so a new choice clears the old result.
 */
function FeatureTest({
  accountId,
  feature,
  choice,
}: {
  accountId: string
  feature: AiFeature
  choice: ModelChoice | null
}) {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<FeatureTestAnswer | null>(null)
  const [failure, setFailure] = useState('')

  async function test() {
    if (busy || !choice) return
    setBusy(true)
    setAnswer(null)
    setFailure('')
    try {
      setAnswer(
        await requestJson(ProviderPath.FeatureTest, featureTestAnswerSchema, {
          method: 'POST',
          headers: accountHeaders(accountId),
          body: JSON.stringify({ feature, choice }),
        }),
      )
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The test could not run.')
    } finally {
      setBusy(false)
    }
  }

  const failed = !!failure || answer?.ok === false
  return (
    <div className="ai-test">
      <button
        type="button"
        className="text-button"
        disabled={busy || !choice}
        title={choice ? undefined : 'Choose a model first.'}
        onClick={() => void test()}
      >
        {busy ? 'Testing…' : 'Test'}
      </button>
      <p role={failed ? 'alert' : 'status'}>
        {busy
          ? 'The test can take up to 30 s.'
          : failure ||
            (answer?.ok
              ? `The model ${answer.model} answered in ${(answer.durationMs / 1000).toFixed(1)} s.`
              : answer
                ? `${answer.error} ${answer.fix}`
                : '')}
      </p>
    </div>
  )
}

/** The model that Ask uses when no model is chosen: the first available model of the list. */
function firstAvailable(models: ModelInfo[]): ModelChoice | null {
  const first = models.find((item) => !item.unavailableReason)
  return first ? { provider: first.providerId, model: first.id } : null
}

export function AiFeatures({
  accountId,
  answer,
  models,
  modelError,
}: {
  accountId: string
  answer: ProvidersAnswer
  models: ModelInfo[]
  modelError: string
}) {
  const id = useId()
  const refresh = useRefresh()
  const [draft, setDraft] = useState<FeatureModels>(answer.features)
  const saved = JSON.stringify(answer.features)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => setDraft(JSON.parse(saved) as FeatureModels), [saved])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      refresh(
        await requestJson(ProviderPath.Features, providersAnswerSchema, {
          method: 'PUT',
          headers: accountHeaders(accountId),
          body: JSON.stringify(draft),
        }),
      )
      setNotice('AI features saved.')
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The AI features could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="ai-settings" method="post" onSubmit={(event) => void save(event)}>
      <p>Choose the model of each AI feature for the whole install. A feature with no model stays off.</p>
      {!answer.providers.length ? <p>Add a provider first.</p> : null}
      {modelError ? <p role="alert">{modelError}</p> : null}
      <div className="ai-features">
        {FEATURES.map(({ feature, label, empty, help }) => (
          <Field key={feature} id={`${id}-${feature}`} label={label} help={help}>
            <ModelPicker
              id={`${id}-${feature}`}
              className="ai-select"
              describedBy={`${id}-${feature}-help`}
              models={models}
              value={draft[feature]}
              emptyLabel={empty}
              onChange={(choice) => {
                setDraft((current) => ({ ...current, [feature]: choice }))
                setNotice('')
              }}
            />
            <FeatureTest
              key={JSON.stringify([draft[feature], models.length])}
              accountId={accountId}
              feature={feature}
              choice={draft[feature] ?? (feature === AiFeature.Ask ? firstAvailable(models) : null)}
            />
          </Field>
        ))}
      </div>
      <div className="toolbar">
        <button type="submit" className="view-button" disabled={busy || JSON.stringify(draft) === saved}>
          {busy ? 'Saving…' : 'Save AI features'}
        </button>
      </div>
      {failure ? <p role="alert">{failure}</p> : null}
      <p role="status">{notice}</p>
    </form>
  )
}
