/**
 * The install-wide "Hook analysis" card (spec hook-inventory, spec ai-feature-followups M3).
 * - The "Send script text" switch: whether an analysis gets the stored script text. Only an owner account can change it (spec owner-hook-script-text). For another account the switch is disabled.
 * - For an owner: the hooks with no analysis, and "Analyze N hooks", which starts one batch. The card shows the batch progress from `/api/ai/calls/live` and a "Stop" button.
 * @packageDocumentation
 */
import '../trends/fields.css'
import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SparklesIcon } from 'lucide-react'
import { HOOK_SETTINGS_PATH, HookAgent, hookSettingsSchema, type PendingHook } from '../../../shared/hook-analysis'
import { AiFeature } from '../../../shared/providers'
import { accountHeaders, requestJson } from '../../data/account'
import { fetchLiveCalls, LIVE_REFRESH_MS, stopCalls } from '../../data/ai-calls'
import { formatNumber } from '../../data/format'
import { fetchHookSettings, fetchPendingHooks, hookKeys, hookPrivacyLine, startHookBatch } from '../../data/hooks'
import { featureProviderName, fetchProviders, providersKey } from '../../data/providers'
import { apiPath } from '../../data/api-path'
import { Spinner } from '../../shell/View'
import { hookName, sourceName } from '../session/hooks/hooks-model'

const AGENT_NAMES: Readonly<Record<string, string>> = {
  [HookAgent.Claude]: 'Claude Code',
  [HookAgent.Codex]: 'Codex',
}

const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`

function PendingRow({ hook }: { hook: PendingHook }) {
  return (
    <li>
      <span className="hook-pending-name">{hookName(hook.command, hook.scriptPath)}</span>
      <span className="hook-pending-facts">
        {sourceName(hook)}, {hook.event}, {AGENT_NAMES[hook.agent] ?? hook.agent}
      </span>
    </li>
  )
}

/**
 * The hooks with no analysis, and the batch that analyzes them (owner only).
 * - The batch ends when `/api/ai/calls/live` lists no item with its `batch_id`. Then the pending list loads again.
 */
function HookBatch() {
  const client = useQueryClient()
  const providers = useQuery({ queryKey: providersKey, queryFn: ({ signal }) => fetchProviders(signal) })
  const pending = useQuery({ queryKey: hookKeys.pending, queryFn: ({ signal }) => fetchPendingHooks(signal) })
  const [batch, setBatch] = useState<{ batchId: string; count: number } | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const live = useQuery({
    queryKey: ['hook-batch', batch?.batchId ?? ''],
    queryFn: ({ signal }) => fetchLiveCalls(signal),
    enabled: batch !== null,
    refetchInterval: LIVE_REFRESH_MS,
  })
  const left = batch && live.data ? live.data.calls.filter((call) => call.batch_id === batch.batchId).length : null
  useEffect(() => {
    if (batch && left === 0) {
      setBatch(null)
      void client.invalidateQueries({ queryKey: hookKeys.pending })
    }
  }, [batch, client, left])

  async function start() {
    setStarting(true)
    setError('')
    try {
      const answer = await startHookBatch()
      if (answer.count) setBatch(answer)
      else void client.invalidateQueries({ queryKey: hookKeys.pending })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The analysis did not start.')
    } finally {
      setStarting(false)
    }
  }

  async function stop() {
    if (!batch) return
    try {
      await stopCalls({ batchId: batch.batchId })
      void live.refetch()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The analysis did not stop.')
    }
  }

  if (pending.isError)
    return (
      <p role="alert">
        The hooks with no analysis could not load.{' '}
        <button type="button" className="text-button" onClick={() => void pending.refetch()}>
          Try again
        </button>
      </p>
    )
  if (!pending.data)
    return (
      <p className="hook-settings-help">
        <Spinner label="Loading the hooks with no analysis" />
      </p>
    )
  const { total, hooks } = pending.data
  const hasModel = Boolean(featureProviderName(providers.data, AiFeature.HookAnalysis))
  const done = batch ? batch.count - (left ?? batch.count) : 0
  return (
    <section className="hook-batch" aria-label="Hooks with no analysis">
      <p className="hook-batch-count">
        {total ? `${plural(total, 'hook has', 'hooks have')} no analysis.` : 'Each hook has an analysis.'}
      </p>
      {hooks.length ? (
        <ul className="hook-pending">
          {hooks.map((hook) => (
            <PendingRow key={hook.hookKey} hook={hook} />
          ))}
        </ul>
      ) : null}
      {total > hooks.length ? (
        <p className="hook-settings-help">And {plural(total - hooks.length, 'more hook', 'more hooks')}.</p>
      ) : null}
      {total || batch ? <p className="hook-settings-help">{hookPrivacyLine(providers.data)}</p> : null}
      {batch ? (
        <div className="toolbar hook-batch-run">
          <p role="status">
            <Spinner label="Analysis running" />
            Analyzing {formatNumber(Math.min(done + 1, batch.count))} of {plural(batch.count, 'hook', 'hooks')}
          </p>
          <progress max={batch.count} value={done} aria-label="Analysis progress">
            {formatNumber(done)} of {plural(batch.count, 'hook', 'hooks')} analyzed
          </progress>
          <button type="button" className="text-button" onClick={() => void stop()}>
            Stop<span className="visually-hidden"> the analysis</span>
          </button>
        </div>
      ) : total ? (
        <div className="toolbar">
          <button type="button" className="view-button" disabled={starting || !hasModel} onClick={() => void start()}>
            <SparklesIcon aria-hidden />
            Analyze {plural(total, 'hook', 'hooks')}
          </button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  )
}

export function HookAnalysisSettings({ accountId }: { accountId: string }) {
  const id = useId()
  const queryClient = useQueryClient()
  const settings = useQuery({ queryKey: hookKeys.settings, queryFn: ({ signal }) => fetchHookSettings(signal) })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const ownerOnly = settings.isSuccess && !settings.data.canChange

  async function save(sendScriptText: boolean) {
    setSaving(true)
    setError('')
    try {
      const saved = await requestJson(apiPath(HOOK_SETTINGS_PATH), hookSettingsSchema, {
        method: 'PUT',
        headers: accountHeaders(accountId),
        body: JSON.stringify({ sendScriptText }),
      })
      queryClient.setQueryData(hookKeys.settings, { ...saved, canChange: true })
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
        Send script text
      </label>
      <div id={`${id}-help`} className="hook-settings-help">
        {ownerOnly ? <p>Only an owner account can change this setting.</p> : null}
        <p>
          This setting applies to the whole install. On: each hook analysis also sends the stored script text to the
          model. Off: the hook analysis gets the command line, the handler settings, the sources and their paths, the
          event, the trigger rules, the script path and the recorded runs.
        </p>
        <p>
          This switch does not control Ask chat or agent tokens. Browser agents and agent tokens can read stored script
          text through the saved queries, and Ask chat can read it too. They can send it to their model providers.
        </p>
        <p>
          Only an owner starts a hook analysis: here, or with Analyze on the Hooks tab of a session. A change applies to
          new analyses only: use Analyze again on a hook card. The analysis uses the model of the feature Hook analysis
          in the AI features card. With no model, it does not run.
        </p>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {settings.data?.canChange ? <HookBatch /> : null}
    </div>
  )
}
