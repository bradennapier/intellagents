/**
 * The AI job settings of one project in the Projects edit dialog, and of the defaults (`*`) in the defaults card (spec settings-onboarding M5).
 * - Each mode is a group of radio buttons (modern-web-guidance "forms": 2 to 5 choices). The model is the shared {@link ModelPicker}.
 * - A project can follow the defaults ("Use the default"). The defaults cannot, and they have no model: each AI feature has its model in Settings.
 * - Only an owner account saves (`canChange` of the project list). Another account sees the values in a disabled fieldset.
 * @packageDocumentation
 */
import '../trends/fields.css'
import './ai-jobs.css'
import '../settings/ai-settings.css'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { z } from 'zod'
import { AI_JOB_DEFAULTS, INHERIT_AI, JobSwitch, type ProjectAi, TitleMode } from '../../../shared/ai-jobs'
import { modelInfoSchema, ProjectKey } from '../../../shared/contract'
import { ModelPicker } from '../../ask/components/ModelPicker'
import { requestJson } from '../../data/account'
import { saveProjectAi, updateProjectCache } from '../../data/project-jobs'
import { useProjectSettings } from '../../data/project-links'

const TITLE_TEXT: Readonly<Record<TitleMode, string>> = {
  [TitleMode.Inherit]: 'Use the default',
  [TitleMode.Off]: 'Off',
  [TitleMode.Missing]: 'Only sessions with no title',
  [TitleMode.All]: 'All sessions',
}
const SWITCH_TEXT: Readonly<Record<JobSwitch, string>> = {
  [JobSwitch.Inherit]: 'Use the default',
  [JobSwitch.Off]: 'Off',
  [JobSwitch.On]: 'On',
}

/** One mode as radio buttons. The "Use the default" choice names the value of the default. */
function Choice<T extends string>({
  legend,
  value,
  options,
  text,
  inherit,
  help,
  onChange,
}: {
  legend: string
  value: T
  options: readonly T[]
  text: Readonly<Record<T, string>>
  /** The `inherit` value and the default that it follows, or `undefined` for the defaults card. */
  inherit: { value: T; follows: T } | undefined
  help: string
  onChange: (value: T) => void
}) {
  const name = useId()
  const choices = inherit ? [inherit.value, ...options] : options
  return (
    <fieldset className="pj-ai-choice" aria-describedby={`${name}-help`}>
      <legend>{legend}</legend>
      <div className="pj-ai-options">
        {choices.map((option) => (
          <label key={option}>
            <input
              type="radio"
              name={name}
              value={option}
              checked={value === option}
              onChange={() => onChange(option)}
            />
            {inherit && option === inherit.value ? `${text[option]} (${text[inherit.follows]})` : text[option]}
          </label>
        ))}
      </div>
      <p id={`${name}-help`} className="view-field-hint">
        {help}
      </p>
    </fieldset>
  )
}

export function ProjectAiSettings({ project, ai }: { project: string; ai: ProjectAi | undefined }) {
  const client = useQueryClient()
  const list = useProjectSettings().data
  const canChange = list?.canChange === true
  const defaults = list?.ai_defaults ?? AI_JOB_DEFAULTS
  const isDefaults = project === ProjectKey.Defaults
  const saved = ai ?? (isDefaults ? defaults : INHERIT_AI)
  const [draft, setDraft] = useState(saved)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const headingId = useId()
  const modelId = useId()
  /** The query key of the "AI features" card (`views/settings/AiSettings.tsx`), so both share one model list. */
  const models = useQuery({
    queryKey: ['ai-settings-models'],
    enabled: canChange && !isDefaults,
    retry: false,
    queryFn: ({ signal }) => requestJson('/api/ai/models', z.array(modelInfoSchema), { signal }),
  })
  const changed = JSON.stringify(draft) !== JSON.stringify(saved)
  const patch = (next: Partial<ProjectAi>) => {
    setDraft((previous) => ({ ...previous, ...next }))
    setNotice('')
    setFailure('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !changed) return
    setPending(true)
    try {
      const item = await saveProjectAi(project, isDefaults ? { ...draft, ai_model: null } : draft)
      updateProjectCache(client, project, { ai: item.ai })
      setNotice('AI settings saved.')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The AI settings were not saved.')
    } finally {
      setPending(false)
    }
  }

  const inherit = <T extends string>(value: T, follows: T) => (isDefaults ? undefined : { value, follows })
  return (
    <section className="pj-ai" aria-labelledby={headingId}>
      <h3 id={headingId}>AI jobs</h3>
      <p className="view-field-hint">
        The jobs run every 10 minutes. They take sessions of the last 7 days with no new line for 30 minutes, at most 30
        sessions in each run. A job with no model does not run.
      </p>
      {canChange ? null : <p className="view-field-hint">Only an owner account can change the AI settings.</p>}
      <form method="post" aria-labelledby={headingId} onSubmit={(event) => void save(event)}>
        <fieldset className="pj-ai-fields" disabled={!canChange || pending}>
          <Choice
            legend="Session titles"
            value={draft.ai_titles}
            options={[TitleMode.Off, TitleMode.Missing, TitleMode.All]}
            text={TITLE_TEXT}
            inherit={inherit(TitleMode.Inherit, defaults.ai_titles)}
            help="A session with a title from Ask, T3 Code or another app keeps it, unless you choose all sessions."
            onChange={(ai_titles) => patch({ ai_titles })}
          />
          <Choice
            legend="Session summaries"
            value={draft.ai_summaries}
            options={[JobSwitch.Off, JobSwitch.On]}
            text={SWITCH_TEXT}
            inherit={inherit(JobSwitch.Inherit, defaults.ai_summaries)}
            help="The Sessions list shows the summary of a session in place of its prompt."
            onChange={(ai_summaries) => patch({ ai_summaries })}
          />
          {isDefaults ? null : (
            <div className="ai-field">
              <label htmlFor={modelId}>Model for titles and summaries</label>
              <ModelPicker
                id={modelId}
                className="ai-select"
                describedBy={`${modelId}-help`}
                models={models.data ?? []}
                value={draft.ai_model}
                emptyLabel="The model of the AI feature"
                onChange={(ai_model) => patch({ ai_model })}
              />
              <small id={`${modelId}-help`}>
                {models.isError
                  ? models.error.message
                  : 'Empty: the model of "Session titles and summaries" in Settings, AI features.'}
              </small>
            </div>
          )}
          <Choice
            legend="Hook analysis"
            value={draft.hook_analysis}
            options={[JobSwitch.Off, JobSwitch.On]}
            text={SWITCH_TEXT}
            inherit={inherit(JobSwitch.Inherit, defaults.hook_analysis)}
            help={
              isDefaults
                ? 'The job explains each new hook version. Global hooks, with no project folder, follow this default.'
                : 'The job explains each new hook version of this project.'
            }
            onChange={(hook_analysis) => patch({ hook_analysis })}
          />
        </fieldset>
        {canChange ? (
          <div className="settings-actions">
            <button type="submit" className="view-button" disabled={!changed || pending}>
              {pending ? 'Saving' : 'Save AI settings'}
            </button>
          </div>
        ) : null}
        {failure ? (
          <p role="alert" className="view-alert">
            The AI settings were not saved. {failure}
          </p>
        ) : null}
        <p role="status" className="view-field-hint">
          {notice}
        </p>
      </form>
    </section>
  )
}
