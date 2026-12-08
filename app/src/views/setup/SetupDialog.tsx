/**
 * The setup dialog of a new install (spec settings-onboarding M4). `SetupGate` opens it at the first sign-in of an owner, and Settings
 * opens it again with "Open setup".
 * - Steps: connect a model (optional), choose projects, AI features (optional), done. Each choice saves at once, so Settings holds it.
 * - A native modal `<dialog>` with `closedby="none"`: only "Done" and a confirmed "Skip setup" close it, and both write `setup_done_at`
 *   (`PUT /api/setup`). Where a browser ignores `closedby`, Escape opens the skip confirmation.
 * - Step 1 and step 3 reuse the M2 cards (`views/settings/AiSettings.tsx`). Step 2 reuses the discovery rows of Settings.
 * @packageDocumentation
 */
import '../settings/settings.css'
import './setup.css'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { IngestMode, ProjectKey, type ProjectSettingsInput } from '../../../shared/contract'
import type { SetupAnswer } from '../../../shared/discovery'
import { discoveryKeys, finishSetup, useDiscovery, useProjectChange } from '../../data/discovery'
import { AiFeatures, AiProviders, useAiSettings } from '../settings/AiSettings'
import { discoveryRows, ingestedCount } from '../settings/discovery-model'
import { DiscoveryRow, IngestAllSwitch, ScanProgress } from '../settings/DiscoveryRows'

const STEPS = ['Connect a model', 'Choose projects', 'AI features', 'Done'] as const
const LAST = STEPS.length - 1
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export default function SetupDialog({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const discovery = useDiscovery()
  const ai = useAiSettings()
  const change = useProjectChange()
  const [step, setStep] = useState(0)
  const [skipping, setSkipping] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element || element.open) return
    element.showModal()
    heading.current?.focus()
  }, [])
  useEffect(() => heading.current?.focus(), [step])
  useEffect(() => {
    if (skipping) keep.current?.focus()
  }, [skipping])

  async function save(project: string, input: Pick<ProjectSettingsInput, 'alias' | 'ingest'>) {
    setPending(project)
    setError('')
    try {
      await change(project, input)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The project was not changed.')
    } finally {
      setPending(null)
    }
  }

  async function close() {
    setPending('setup')
    setError('')
    try {
      client.setQueryData<SetupAnswer>(discoveryKeys.setup, await finishSetup())
      dialog.current?.close()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The setup could not be saved.')
      setPending(null)
    }
  }

  const answer = discovery.data
  const providers = ai.answer?.providers.length ?? 0
  const optional = step === 0 || step === 2

  return (
    <dialog
      ref={dialog}
      className="setup-dialog overlay-surface"
      aria-labelledby={`${id}-title`}
      closedby="none"
      onCancel={(event) => {
        event.preventDefault()
        setSkipping(true)
      }}
      onClose={onClose}
    >
      <header className="setup-head">
        <h1 id={`${id}-title`}>Set up intellagents</h1>
        <ol className="setup-steps">
          {STEPS.map((name, index) => (
            <li key={name} aria-current={index === step ? 'step' : undefined}>
              {name}
            </li>
          ))}
        </ol>
      </header>
      <div className="setup-body">
        <h2 ref={heading} tabIndex={-1}>
          Step {step + 1} of {STEPS.length}: {STEPS[step]}
          {optional ? ' (optional)' : ''}
        </h2>
        {step === 0 ? (
          <>
            <p>
              CLIProxyAPI uses your subscriptions. A key of OpenRouter, Anthropic or OpenAI also works. You can connect
              a model later in Settings.
            </p>
            {ai.answer ? (
              <AiProviders accountId={accountId} answer={ai.answer} />
            ) : ai.providers.isError ? (
              <p role="alert">The providers did not load. {ai.providers.error.message}</p>
            ) : (
              <p role="status">Loading the providers…</p>
            )}
          </>
        ) : null}
        {step === 1 ? (
          answer ? (
            <>
              <p>
                The collector found these projects on your computers. It sends the sessions of a project only when its
                ingest switch is on. The list grows while a computer scans.
              </p>
              <IngestAllSwitch
                on={answer.ingestAll}
                disabled={!answer.canChange || pending !== null}
                onChange={(on) => void save(ProjectKey.Defaults, { ingest: on ? IngestMode.On : IngestMode.Off })}
              />
              <p className="discovery-note">
                Claude Code and Codex also send telemetry (cost and permission charts) to the database for all projects.
                The ingest switch does not stop it. A hidden project hides it.
              </p>
              <ScanProgress scans={answer.scans} />
              <ul className="discovery-list">
                {discoveryRows(answer, undefined).shown.map(({ item }) => (
                  <DiscoveryRow
                    key={item.project}
                    item={item}
                    ingestAll={answer.ingestAll}
                    disabled={!answer.canChange || pending !== null}
                    onSave={(input) => void save(item.project, input)}
                  />
                ))}
              </ul>
            </>
          ) : discovery.isError ? (
            <p role="alert">The projects did not load. {discovery.error.message}</p>
          ) : (
            <p role="status">Loading the projects…</p>
          )
        ) : null}
        {step === 2 ? (
          ai.answer && providers > 0 ? (
            <AiFeatures
              accountId={accountId}
              answer={ai.answer}
              models={ai.models.data ?? []}
              modelError={ai.models.isError ? ai.models.error.message : ''}
            />
          ) : (
            <p>Connect a model first. Go back to step 1, or skip this step.</p>
          )
        ) : null}
        {step === LAST ? (
          <>
            <p role="status">
              Ingesting {plural(answer ? ingestedCount(answer) : 0, 'project')}. New sessions arrive within a minute.
            </p>
            <p>Settings holds every choice: the projects, the AI providers and the AI features.</p>
          </>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
      <footer className="setup-foot">
        {skipping ? (
          <>
            <p id={`${id}-skip`} className="setup-skip-note">
              {answer?.ingestAll
                ? 'The collectors send every discovered project. You can change this in Settings.'
                : answer && ingestedCount(answer) > 0
                  ? `The collectors send the ${plural(ingestedCount(answer), 'project')} that you turned on. You can change this in Settings.`
                  : 'Nothing is stored until you choose projects in Settings.'}
            </p>
            <div className="toolbar">
              <button
                ref={keep}
                type="button"
                className="text-button"
                aria-describedby={`${id}-skip`}
                onClick={() => setSkipping(false)}
              >
                Keep setting up
              </button>
              <button type="button" className="view-button" disabled={pending !== null} onClick={() => void close()}>
                Skip setup
              </button>
            </div>
          </>
        ) : (
          <div className="toolbar">
            {step < LAST ? (
              <button
                type="button"
                className="text-button setup-skip"
                disabled={pending !== null}
                onClick={() => setSkipping(true)}
              >
                Skip setup
              </button>
            ) : null}
            {step > 0 ? (
              <button type="button" className="text-button" onClick={() => setStep(step - 1)}>
                Back
              </button>
            ) : null}
            {optional ? (
              <button type="button" className="text-button" onClick={() => setStep(step + 1)}>
                Skip this step
              </button>
            ) : null}
            {step < LAST ? (
              <button type="button" className="view-button" onClick={() => setStep(step + 1)}>
                Next
              </button>
            ) : (
              <button type="button" className="view-button" disabled={pending !== null} onClick={() => void close()}>
                Done
              </button>
            )}
          </div>
        )}
      </footer>
    </dialog>
  )
}
