import './hooks.css'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRightIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ANALYZE_BATCH_MAX,
  analyzeResponseSchema,
  HOOK_ANALYZE_PATH,
  type HookAnalysis,
  HookAnalysisStatus,
  HookSourceKind,
  ScriptStatus,
} from '../../../../shared/hook-analysis'
import { dataKeys, fetchJson, HttpError, runSavedQuery } from '../../../data/client'
import { formatDate, formatMs, formatNumber, formatTime } from '../../../data/format'
import { Spinner } from '../../../shell/View'
import type { TreeNode } from '../tree-model'
import {
  buildHookCards,
  type HookCard,
  HooksQuery,
  type InventoryRow,
  parseInventory,
  parseRunGroups,
  runRuleNote,
  SourceNote,
  sourceNoteText,
} from './hooks-model'

/** The state of the analysis of one hook version in this page view. */
type AnalysisState =
  | { kind: 'waiting' }
  | { kind: 'running' }
  | { kind: 'result'; analysis: HookAnalysis }
  | { kind: 'error'; message: string }

const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`

const SOURCE_NAMES: Readonly<Record<string, string>> = {
  [HookSourceKind.Managed]: 'Managed settings',
  [HookSourceKind.User]: 'User settings',
  [HookSourceKind.Project]: 'Project settings',
  [HookSourceKind.Local]: 'Local project settings',
  [HookSourceKind.Plugin]: 'Plugin',
  [HookSourceKind.System]: 'System hooks',
}

const SCRIPT_TEXT: Readonly<Record<string, string>> = {
  [ScriptStatus.Unresolved]: 'The collector could not resolve the script path.',
  [ScriptStatus.Protected]: 'The collector did not read this file, for safety.',
  [ScriptStatus.Missing]: 'The script file is not there.',
  [ScriptStatus.TooLarge]: 'The script is larger than 128 KiB, so the collector kept no text.',
  [ScriptStatus.Binary]: 'The program is a binary file.',
  [ScriptStatus.Unreadable]: 'The collector could not read the script.',
  [ScriptStatus.Stored]: 'Open to read the stored script.',
}

function errorText(error: unknown): string {
  if (error instanceof HttpError && error.status === 503) return 'Connect Ask to analyze hooks.'
  if (error instanceof HttpError && error.status === 502) return 'The model list is unavailable. Try again later.'
  return error instanceof Error && error.message ? error.message : 'The analysis request failed.'
}

/**
 * The analyses of this page view: it posts the versions with no done analysis once, 4 at a time, one request after the other.
 * - `retry` posts one version with `force` ("Try again", "Analyze again").
 * - `blocked`: the message of a request that failed for every version, for example Ask not connected (503).
 */
function useHookAnalyses(pending: readonly string[], ready: boolean) {
  const [states, setStates] = useState<ReadonlyMap<string, AnalysisState>>(new Map())
  const [blocked, setBlocked] = useState('')
  const started = useRef(false)
  const set = useCallback((ids: readonly string[], state: AnalysisState | null) => {
    setStates((previous) => {
      const next = new Map(previous)
      for (const id of ids) {
        if (state) next.set(id, state)
        else next.delete(id)
      }
      return next
    })
  }, [])
  const post = useCallback(
    async (ids: string[], force: boolean, signal?: AbortSignal): Promise<boolean> => {
      set(ids, { kind: 'running' })
      try {
        const response = await fetchJson(HOOK_ANALYZE_PATH, analyzeResponseSchema, {
          method: 'POST',
          body: JSON.stringify({ versionIds: ids, ...(force && { force }) }),
          ...(signal && { signal }),
        })
        setStates((previous) => {
          const next = new Map(previous)
          for (const result of response.results)
            next.set(
              result.versionId,
              result.analysis
                ? { kind: 'result', analysis: result.analysis }
                : { kind: 'error', message: 'This hook version is not in the database.' },
            )
          return next
        })
        setBlocked('')
        return true
      } catch (error) {
        if (signal?.aborted) return false
        set(ids, null)
        setBlocked(errorText(error))
        return false
      }
    },
    [set],
  )
  useEffect(() => {
    if (!ready || started.current || pending.length === 0) return
    started.current = true
    const abort = new AbortController()
    set(pending, { kind: 'waiting' })
    void (async () => {
      for (let start = 0; start < pending.length; start += ANALYZE_BATCH_MAX) {
        if (!(await post(pending.slice(start, start + ANALYZE_BATCH_MAX), false, abort.signal))) {
          set(pending.slice(start + ANALYZE_BATCH_MAX), null)
          break
        }
      }
    })()
    return () => {
      abort.abort()
      started.current = false
    }
  }, [pending, post, ready, set])
  return { states, blocked, retry: (versionId: string) => void post([versionId], true) }
}

function ScriptView({ source }: { source: InventoryRow }) {
  const [open, setOpen] = useState(false)
  const stored = source.scriptStatus === ScriptStatus.Stored
  const params = useMemo(() => ({ version: source.versionId }), [source.versionId])
  const script = useQuery({
    queryKey: dataKeys.query(HooksQuery.Version, params, 0),
    queryFn: ({ signal }) => runSavedQuery(HooksQuery.Version, params, 0, signal),
    enabled: open && stored,
  })
  if (!source.scriptPath && source.scriptStatus === ScriptStatus.None) return null
  const textOf = script.data?.rows[0]?.script_text
  return (
    <details className="disclose hook-script" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        Script{source.scriptPath ? <code>{source.scriptPath}</code> : null}
        {source.scriptBytes ? <span className="hook-muted">{formatNumber(source.scriptBytes)} bytes</span> : null}
      </summary>
      {!stored ? (
        <p className="hook-muted">
          {SCRIPT_TEXT[source.scriptStatus] ?? 'The collector kept no text for this script.'}
        </p>
      ) : script.isError ? (
        <p role="alert">The script could not load. {script.error.message}</p>
      ) : typeof textOf === 'string' ? (
        <pre className="hook-script-text">
          <code>{textOf}</code>
        </pre>
      ) : (
        <p className="hook-muted">Loading the script.</p>
      )}
    </details>
  )
}

function AnalysisView({
  stored,
  state,
  blocked,
  onRetry,
}: {
  stored: HookAnalysis | null
  state: AnalysisState | undefined
  blocked: string
  onRetry: () => void
}) {
  if (state?.kind === 'waiting') return <p className="hook-analysis-state">Analysis waiting.</p>
  if (state?.kind === 'running')
    return (
      <p className="hook-analysis-state">
        <Spinner label="Analysis running" /> Analysis running.
      </p>
    )
  if (state?.kind === 'error') return <p className="hook-analysis-state">{state.message}</p>
  const analysis = state?.kind === 'result' ? state.analysis : stored
  if (!analysis) return <p className="hook-analysis-state">{blocked || 'Not analyzed yet.'}</p>
  if (analysis.status === HookAnalysisStatus.Failed)
    return (
      <p className="hook-analysis-state">
        {analysis.error || 'The analysis failed.'}{' '}
        <button type="button" className="text-button" onClick={onRetry}>
          Try again
        </button>
      </p>
    )
  return (
    <div className="hook-analysis">
      {analysis.purpose ? <p className="hook-purpose">{analysis.purpose}</p> : null}
      <dl className="hook-analysis-facts">
        <div>
          <dt>What it runs</dt>
          <dd>{analysis.executes}</dd>
        </div>
        <div>
          <dt>What that does</dt>
          <dd>{analysis.effect}</dd>
        </div>
        {analysis.unexpected ? (
          <div data-tone="error">
            <dt>Looks unexpected</dt>
            <dd>{analysis.unexpected_reason}</dd>
          </div>
        ) : null}
        {analysis.unused ? (
          <div data-tone="warn">
            <dt>Looks unused</dt>
            <dd>{analysis.unused_reason}</dd>
          </div>
        ) : null}
      </dl>
      <p className="hook-muted">
        Analyzed by {analysis.model} on {formatDate(analysis.updated_at)}. Script text sent:{' '}
        {analysis.sent_script ? 'yes' : 'no'}.{' '}
        <button type="button" className="text-button" onClick={onRetry}>
          Analyze again
        </button>
      </p>
    </div>
  )
}

function sourceName(source: InventoryRow): string {
  const kind = SOURCE_NAMES[source.sourceKind] ?? source.sourceKind
  return source.sourceKind === HookSourceKind.Plugin || source.sourceKind === HookSourceKind.User
    ? `${kind} ${source.sourceLabel}`.trim()
    : kind
}

function HookCardView({
  card,
  routeId,
  defaultNode,
  analyses,
}: {
  card: HookCard
  routeId: string
  defaultNode: string
  analyses: ReturnType<typeof useHookAnalyses>
}) {
  const matchers = [...new Set(card.sources.map((source) => source.matcher))]
  const versions = card.versionIds.map((id) => card.sources.find((source) => source.versionId === id)!)
  const analysisOf = (source: InventoryRow) => {
    const state = analyses.states.get(source.versionId)
    return state?.kind === 'result' ? state.analysis : source.analysis
  }
  const flagged = versions.map(analysisOf)
  const group = card.group
  const link = (part: string, label: string) =>
    part && group ? (
      <Link
        to="/session/$id"
        params={{ id: routeId }}
        search={{ ...(group.lastNode === defaultNode ? {} : { node: group.lastNode }), part }}
        className="text-button hook-link"
      >
        {label}
        <ArrowUpRightIcon aria-hidden size={14} />
      </Link>
    ) : null
  const allRuns = versions.reduce((most, source) => Math.max(most, source.allRuns), 0)
  return (
    <article className="hook-card" data-note={card.note}>
      <header className="hook-card-head">
        <h3 className="hook-card-title">
          <span className="badge">{card.event}</span>
          {matchers.filter(Boolean).map((matcher) => (
            <span key={matcher} className="badge mono" title="Matcher">
              {matcher}
            </span>
          ))}
        </h3>
        <div className="hook-flags">
          {flagged.some((analysis) => analysis?.unexpected) ? (
            <span className="badge" data-tone="error">
              Looks unexpected
            </span>
          ) : null}
          {flagged.some((analysis) => analysis?.unused) ? (
            <span className="badge" data-tone="warn">
              Looks unused
            </span>
          ) : null}
          {group && group.failures ? (
            <span className="badge" data-tone="error">
              {plural(group.failures, 'failure', 'failures')}
            </span>
          ) : null}
        </div>
      </header>
      <pre className="hook-command">
        <code>{card.command}</code>
      </pre>
      {card.note !== SourceNote.Applies ? <p className="hook-muted">{sourceNoteText(card.note)}</p> : null}
      <dl className="hook-facts">
        {group ? (
          <>
            <div>
              <dt>Runs in this session</dt>
              <dd>{formatNumber(group.runs)}</dd>
            </div>
            <div>
              <dt>Failures</dt>
              <dd>
                {formatNumber(group.failures)}
                {group.exitCodes.some(Boolean) ? ` (exit ${group.exitCodes.join(', ')})` : ''}
              </dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>
                {group.avgMs === null
                  ? 'Not recorded'
                  : `${formatMs(group.avgMs)} average, ${formatMs(group.maxMs ?? 0)} longest`}
              </dd>
            </div>
            <div>
              <dt>Last run</dt>
              <dd>{formatTime(group.lastTs)}</dd>
            </div>
          </>
        ) : null}
        {versions.length ? (
          <div>
            <dt>All sessions</dt>
            <dd>{plural(allRuns, 'recorded run', 'recorded runs')}</dd>
          </div>
        ) : null}
        {card.commandlessRuns ? (
          <div>
            <dt>Runs with no command</dt>
            <dd>
              {plural(card.commandlessRuns, 'run of this event does', 'runs of this event do')} not name their hook
            </dd>
          </div>
        ) : null}
      </dl>
      {group ? (
        <p className="hook-links">
          {link(group.lastPart, 'Go to the last run')}
          {link(group.lastFailurePart, 'Go to the last failure')}
        </p>
      ) : null}
      {card.sources.length ? (
        <ul className="hook-sources" aria-label="Where this hook is configured">
          {card.sources.map((source) => (
            <li key={`${source.sourceKind}:${source.folder}:${source.sourcePath}`}>
              <span>{sourceName(source)}</span>
              <code>{source.sourcePath}</code>
            </li>
          ))}
        </ul>
      ) : null}
      {versions.map((source) => (
        <section key={source.versionId} className="hook-version" aria-label="Analysis">
          <AnalysisView
            stored={source.analysis}
            state={analyses.states.get(source.versionId)}
            blocked={analyses.blocked}
            onRetry={() => analyses.retry(source.versionId)}
          />
          <ScriptView source={source} />
        </section>
      ))}
    </article>
  )
}

/**
 * The session's Hooks tab (spec hook-inventory): the hooks that ran in the session and its subagents, and the active hooks that
 * apply to it with no recorded run, with their source, runs, durations and the model analysis of each hook version.
 * - Data: `session_hook_runs` (the nodes, with the agents of each Workflow run) and `hook_inventory` (the root node's machine and agent).
 * - Text from hooks and from the model shows as plain text only.
 */
export function SessionHooks({
  routeId,
  nodes,
  defaultNode,
}: {
  routeId: string
  nodes: readonly TreeNode[]
  defaultNode: string
}) {
  const root = nodes.find((node) => node.session_id === defaultNode) ?? nodes[0]
  const scope = useMemo(() => ({ host: root?.host ?? '', harness: root?.harness ?? '', cwd: root?.cwd ?? '' }), [root])
  const ids = useMemo(() => nodes.map((node) => node.session_id), [nodes])
  const runParams = useMemo(() => ({ nodes: ids.join(',') }), [ids])
  const inventoryParams = useMemo(() => ({ machine: scope.host, agent: scope.harness }), [scope])
  const runs = useQuery({
    queryKey: dataKeys.query(HooksQuery.Runs, runParams, 0),
    queryFn: ({ signal }) => runSavedQuery(HooksQuery.Runs, runParams, 0, signal),
    enabled: ids.length > 0,
  })
  const inventory = useQuery({
    queryKey: dataKeys.query(HooksQuery.Inventory, inventoryParams, 0),
    queryFn: ({ signal }) => runSavedQuery(HooksQuery.Inventory, inventoryParams, 0, signal),
    enabled: Boolean(scope.host && scope.harness),
  })
  const cards = useMemo(
    () => buildHookCards(parseRunGroups(runs.data?.rows ?? []), parseInventory(inventory.data?.rows ?? []), scope),
    [inventory.data, runs.data, scope],
  )
  const pending = useMemo(() => {
    const shown = [...cards.ran, ...cards.active].flatMap((card) => card.sources)
    return [
      ...new Set(
        shown.filter((source) => source.analysis?.status !== HookAnalysisStatus.Done).map((source) => source.versionId),
      ),
    ]
  }, [cards])
  const ready = runs.isSuccess && inventory.isSuccess
  const analyses = useHookAnalyses(pending, ready)

  const missing = [...(runs.data?.missingTables ?? []), ...(inventory.data?.missingTables ?? [])]
  const error = runs.error ?? inventory.error
  if (error)
    return (
      <p role="alert" className="session-hooks">
        The hooks could not load. {error.message}{' '}
        <button
          type="button"
          className="text-button"
          onClick={() => {
            void runs.refetch()
            void inventory.refetch()
          }}
        >
          Try again
        </button>
      </p>
    )
  if (!ready)
    return (
      <p className="session-hooks hook-muted">
        <Spinner label="Loading the hooks" /> Loading the hooks.
      </p>
    )
  if (missing.length)
    return <p className="session-hooks hook-muted">The hook tables do not exist yet. Run ./intellagents update.</p>

  const runsTotal = cards.ran.reduce((sum, card) => sum + (card.group?.runs ?? 0), 0)
  const failures = cards.ran.reduce((sum, card) => sum + (card.group?.failures ?? 0), 0)
  const allSources = [...cards.ran, ...cards.active].flatMap((card) => card.sources)
  const unexpected = new Set(
    allSources
      .filter((source) => {
        const state = analyses.states.get(source.versionId)
        return (state?.kind === 'result' ? state.analysis : source.analysis)?.unexpected
      })
      .map((source) => source.versionId),
  ).size
  return (
    <div className="session-hooks">
      <ul className="hook-tiles" aria-label="Hook summary">
        <li>
          <span className="hook-tile-value">{formatNumber(cards.ran.length)}</span> hooks ran
        </li>
        <li>
          <span className="hook-tile-value">{formatNumber(runsTotal)}</span> recorded runs
        </li>
        <li data-tone={failures ? 'error' : undefined}>
          <span className="hook-tile-value">{formatNumber(failures)}</span> failures
        </li>
        <li>
          <span className="hook-tile-value">{formatNumber(cards.active.length)}</span> active with no run
        </li>
        <li data-tone={unexpected ? 'error' : undefined}>
          <span className="hook-tile-value">{formatNumber(unexpected)}</span> look unexpected
        </li>
      </ul>
      <ul className="hook-notes">
        <li>{runRuleNote(scope.harness)}</li>
        <li>The list shows the current hook config, not the config at the time of the session.</li>
      </ul>
      <p className="hook-muted" role="status">
        {analyses.blocked}
      </p>
      {cards.ran.length === 0 && cards.active.length === 0 ? (
        <p className="hook-muted">No hooks ran in this session, and no active hook applies to it.</p>
      ) : null}
      {cards.ran.length ? (
        <section className="hook-section" aria-labelledby="hooks-ran">
          <h2 id="hooks-ran">Hooks that ran</h2>
          {cards.ran.map((card) => (
            <HookCardView key={card.key} card={card} routeId={routeId} defaultNode={defaultNode} analyses={analyses} />
          ))}
        </section>
      ) : null}
      {cards.active.length ? (
        <section className="hook-section" aria-labelledby="hooks-active">
          <h2 id="hooks-active">Active hooks with no recorded run in this session</h2>
          {cards.active.map((card) => (
            <HookCardView key={card.key} card={card} routeId={routeId} defaultNode={defaultNode} analyses={analyses} />
          ))}
        </section>
      ) : null}
    </div>
  )
}
