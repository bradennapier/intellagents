/**
 * The install-wide hook analysis setting (spec hook-inventory): whether an analysis that an owner account starts gets the stored script text.
 * - Only an owner account can change it (spec owner-hook-script-text). For another account the switch is disabled.
 * @packageDocumentation
 */
import { useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HOOK_SETTINGS_PATH, hookSettingsResponseSchema, hookSettingsSchema } from '../../../shared/hook-analysis'
import { accountHeaders, requestJson } from '../../data/account'

const settingsKey = ['hook-settings'] as const

export function HookAnalysisSettings({ accountId }: { accountId: string }) {
  const id = useId()
  const queryClient = useQueryClient()
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => requestJson(HOOK_SETTINGS_PATH, hookSettingsResponseSchema, { signal }),
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const ownerOnly = settings.isSuccess && !settings.data.canChange

  async function save(sendScriptText: boolean) {
    setSaving(true)
    setError('')
    try {
      const saved = await requestJson(HOOK_SETTINGS_PATH, hookSettingsSchema, {
        method: 'PUT',
        headers: accountHeaders(accountId),
        body: JSON.stringify({ sendScriptText }),
      })
      queryClient.setQueryData(settingsKey, { ...saved, canChange: true })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The setting could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  if (settings.isError)
    return (
      <p role="alert">
        The hook analysis settings could not load.{' '}
        <button type="button" className="text-button" onClick={() => void settings.refetch()}>
          Try again
        </button>
      </p>
    )
  return (
    <div className="hook-settings">
      <label className="hook-settings-switch" htmlFor={`${id}-script`}>
        <input
          id={`${id}-script`}
          type="checkbox"
          role="switch"
          checked={settings.data?.sendScriptText ?? false}
          disabled={!settings.isSuccess || saving || ownerOnly}
          aria-describedby={`${id}-help`}
          onChange={(event) => void save(event.target.checked)}
        />
        Send hook script text to the model
      </label>
      <div id={`${id}-help`} className="hook-settings-help">
        {ownerOnly ? <p>Only an owner account can change this setting.</p> : null}
        <p>
          This setting applies to the whole install. Only an analysis that an owner account or the hook analysis job
          starts gets the script text. Off: the hook analysis gets the command line, the handler settings, the sources
          and their paths, the event, the matcher, the script path and the recorded runs.
        </p>
        <p>
          This switch does not control Ask chat or agent tokens. Browser agents and agent tokens can read stored script
          text through the saved queries, and Ask chat can read it too. They can send it to their model providers.
        </p>
        <p>
          A change applies to new analyses only: use Analyze again on a hook card. The analysis uses the model of the
          feature Hook analysis in the AI features card. With no model, it does not run.
        </p>
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  )
}
