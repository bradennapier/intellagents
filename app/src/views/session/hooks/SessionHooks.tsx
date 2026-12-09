import './hooks.css'
import '../../trends/fields.css'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUpRightIcon,
  BuildingIcon,
  CheckIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleDashedIcon,
  CircleOffIcon,
  CircleXIcon,
  FolderIcon,
  FolderLockIcon,
  type LucideIcon,
  PlugIcon,
  ServerIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UserIcon,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ANALYZE_BATCH_MAX,
  type HookAnalysis,
  HookAnalysisStatus,
  HookSourceKind,
  ScriptStatus,
} from '../../../../shared/hook-analysis'
import { AI_CALL_STOPPED } from '../../../../shared/ai-calls'
import { AiFeature } from '../../../../shared/providers'
import { fetchLiveCalls, stopCalls } from '../../../data/ai-calls'
import { dataKeys, runSavedQuery } from '../../../data/client'
import { formatBytes, formatDate, formatMs, formatNumber, formatTime } from '../../../data/format'
import { analyzeHookVersions, hookPrivacyLine } from '../../../data/hooks'
import { fetchProviders, providersKey } from '../../../data/providers'
import { Spinner } from '../../../shell/View'
import type { TreeNode } from '../tree-model'
import {
  analyzeTarget,
  type AnalyzeTarget,
  buildHookCards,
  buildSections,
  CardKind,
  cardAnalysis,
  CardStatus,
  type EventSection,
  groupOf,
  type HookCard,
  type HookGroup,
  HooksQuery,
  type InventoryRow,
  OTHER_RUNS,
  parseInventory,
  parseRunGroups,
  pluginOf,
  runRuleNote,
  scriptSource,
  SOURCE_NAMES,
  sourceName,
  sourceNoteText,
} from './hooks-model'

/** The state of the analysis of one hook key in this page view. */
const RunState = {
  Running: 'running',
  Result: 'result',
  Error: 'error',
} as const

type AnalysisState =
  | { kind: typeof RunState.Running }
  | { kind: typeof RunState.Result; analysis: HookAnalysis }
  | { kind: typeof RunState.Error; message: string }

const plural = (count: number, one: string, many: string) => `${formatNumber(count)} ${count === 1 ? one : many}`

const SOURCE_ICONS: Readonly<Record<string, LucideIcon>> = {
  [HookSourceKind.Plugin]: PlugIcon,
  [HookSourceKind.User]: UserIcon,
  [HookSourceKind.Project]: FolderIcon,
  [HookSourceKind.Local]: FolderLockIcon,
  [HookSourceKind.Managed]: BuildingIcon,
  [HookSourceKind.System]: ServerIcon,
}

const STATUS_CHIPS: Readonly<Record<CardStatus, { label: string; Icon: LucideIcon }>> = {
  [CardStatus.Failed]: { label: 'Failed', Icon: CircleXIcon },
  [CardStatus.Ran]: { label: 'Ran', Icon: CheckIcon },
  [CardStatus.None]: { label: 'No recorded run', Icon: CircleDashedIcon },
}

const SCRIPT_TEXT: Readonly<Record<string, string>> = {
  [ScriptStatus.Unresolved]: 'The collector could not resolve the script path.',
  [ScriptStatus.Protected]: 'The collector did not read this file, for safety.',
  [ScriptStatus.Missing]: 'The script file is not there.',
  [ScriptStatus.TooLarge]: 'The script is larger than 128 KiB, so the collector kept no text.',
  [ScriptStatus.Binary]: 'The program is a binary file.',
  [ScriptStatus.Unreadable]: 'The collector could not read the script.',
}

/** The small secondary text of a source: the marketplace of a plugin, or the folder of a project source. */
function sourceExtra(source: Pick<InventoryRow, 'sourceKind' | 'sourceLabel' | 'folder'>): string {
  if (source.sourceKind === HookSourceKind.Plugin) {
    const { marketplace } = pluginOf(source.sourceLabel)
    return marketplace ? `from ${marketplace}` : ''
  }
  return source.folder ? `in ${source.folder.slice(source.folder.lastIndexOf('/') + 1) || source.folder}` : ''
}

/** A path or a command that can wrap after each slash. */
function Breakable({ text }: { text: string }) {
  const parts = text.split('/')
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 ? (
        <>
          /<wbr />
        </>
      ) : null}
    </Fragment>
  ))
}

function SourceBadge({ kind, children }: { kind: string; children: ReactNode }) {
  const Icon = SOURCE_ICONS[kind]
  return (
    <span className="hook-source-badge" data-kind={kind}>
      {Icon ? <Icon aria-hidden /> : null}
      {children}
    </span>
  )
}

/** One line of secondary text. A long text ends in an ellipsis and scrolls into view on hover or focus (single-line overflow guide). */
function OneLine({ text }: { text: string }) {
  return text ? (
    <span className="hook-one-line">
      <span>{text}</span>
    </span>
  ) : null
}

/**
 * The analyses that this page view starts. Only an owner click starts one: the card buttons and "Analyze all" (spec ai-feature-followups M3).
 * - "Analyze" and "Analyze all" post with no `force`, so a key with a stored `done` analysis calls no model. "Analyze again" and "Try again" post with `force`.
 * - "Analyze all" posts {@link ANALYZE_BATCH_MAX} versions at a time. "Stop" posts no more, and stops the live calls of the versions in flight.
 */
function useHookAnalyses() {
  const [states, setStates] = useState<ReadonlyMap<string, AnalysisState>>(new Map())
  const [run, setRun] = useState<{ total: number; done: number } | null>(null)
  const [runError, setRunError] = useState('')
  const stopped = useRef(false)
  const inFlight = useRef<readonly string[]>([])
  const put = useCallback((entries: readonly (readonly [string, AnalysisState])[]) => {
    setStates((previous) => {
      const next = new Map(previous)
      for (const [key, state] of entries) next.set(key, state)
      return next
    })
  }, [])
  /**
   * Resolves the error message of the request, or `''` when the server answered.
   * - A stop ({@link AI_CALL_STOPPED}) writes no analysis, so the cards show their stored analysis again.
   */
  const analyze = useCallback(
    async (targets: readonly AnalyzeTarget[], force: boolean): Promise<string> => {
      put(targets.map((target) => [target.key, { kind: RunState.Running }] as const))
      try {
        const response = await analyzeHookVersions(
          targets.map((target) => target.versionId),
          force,
        )
        const byVersion = new Map(response.results.map((result) => [result.versionId, result.analysis]))
        put(
          targets.map((target) => {
            const analysis = byVersion.get(target.versionId)
            return [
              target.key,
              analysis
                ? { kind: RunState.Result, analysis }
                : { kind: RunState.Error, message: 'This hook version is not in the database.' },
            ] as const
          }),
        )
        return ''
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'The analysis request failed.'
        if (message === AI_CALL_STOPPED)
          setStates((previous) => {
            const next = new Map(previous)
            for (const target of targets) next.delete(target.key)
            return next
          })
        else put(targets.map((target) => [target.key, { kind: RunState.Error, message }] as const))
        return message
      }
    },
    [put],
  )
  const analyzeAll = useCallback(
    async (targets: readonly AnalyzeTarget[]) => {
      stopped.current = false
      setRunError('')
      setRun({ total: targets.length, done: 0 })
      for (let start = 0; start < targets.length && !stopped.current; start += ANALYZE_BATCH_MAX) {
        const chunk = targets.slice(start, start + ANALYZE_BATCH_MAX)
        inFlight.current = chunk.map((target) => target.key)
        const failure = await analyze(chunk, false)
        setRun({ total: targets.length, done: start + chunk.length })
        if (failure) {
          if (failure !== AI_CALL_STOPPED) setRunError(failure)
          break
        }
      }
      inFlight.current = []
      setRun(null)
    },
    [analyze],
  )
  const stop = useCallback(async () => {
    stopped.current = true
    const keys = new Set(inFlight.current)
    try {
      const live = await fetchLiveCalls()
      const callIds = live.calls
        .filter((call) => call.feature === AiFeature.HookAnalysis && keys.has(call.subject_id))
        .map((call) => call.call_id)
      if (callIds.length) await stopCalls({ callIds })
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'The analysis did not stop.')
    }
  }, [])
  const overrides = useMemo(
    () =>
      new Map(
        [...states].flatMap(([key, state]) => (state.kind === RunState.Result ? [[key, state.analysis] as const] : [])),
      ),
    [states],
  )
  return { states, overrides, run, runError, analyze, analyzeAll, stop }
}

type Analyses = ReturnType<typeof useHookAnalyses>

/** The stored script of a hook version, read when the reader opens it. */
function ScriptView({ source, name }: { source: InventoryRow; name: string }) {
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
    <details className="hook-more" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        Stored script<span className="visually-hidden"> ({name})</span>
      </summary>
      {!stored ? (
        <p className="hook-more-body hook-muted">
          {SCRIPT_TEXT[source.scriptStatus] ?? 'The collector kept no text for this script.'}
        </p>
      ) : script.isError ? (
        <p role="alert" className="hook-more-body">
          The script could not load. {script.error.message}
        </p>
      ) : typeof textOf === 'string' ? (
        <pre className="hook-script-text">
          <code>{textOf}</code>
        </pre>
      ) : (
        <p className="hook-more-body hook-muted">Loading the script.</p>
      )}
    </details>
  )
}

/** The first line of a card: the purpose, or the state of its analysis. */
function PurposeLine({
  card,
  analysis,
  state,
  owner,
  privacy,
  onAnalyze,
}: {
  card: HookCard
  analysis: HookAnalysis | null
  state: AnalysisState | undefined
  owner: boolean
  privacy: string
  onAnalyze: (force: boolean) => void
}) {
  const name = <span className="visually-hidden"> {card.name}</span>
  if (card.kind !== CardKind.Hook)
    return <p className="hook-purpose hook-muted">{card.notes.map(sourceNoteText).join(' ')}</p>
  if (state?.kind === RunState.Running)
    return (
      <p className="hook-purpose" data-state="running">
        <Spinner label="Analysis running" /> Analysis running.
      </p>
    )
  const failure =
    state?.kind === RunState.Error
      ? state.message
      : !analysis || analysis.status === HookAnalysisStatus.Done
        ? ''
        : analysis.error || 'The analysis failed.'
  if (failure)
    return (
      <p className="hook-purpose" data-state="failed">
        {failure}
        {owner ? (
          <button type="button" className="text-button" onClick={() => onAnalyze(true)}>
            Try again{name}
          </button>
        ) : null}
      </p>
    )
  if (!analysis)
    return (
      <p className="hook-purpose" data-state="none">
        Not analyzed yet.
        {owner ? (
          <button type="button" className="text-button" title={privacy} onClick={() => onAnalyze(false)}>
            <SparklesIcon aria-hidden />
            Analyze{name}
          </button>
        ) : null}
      </p>
    )
  return <p className="hook-purpose">{analysis.purpose || 'The analysis gave no purpose.'}</p>
}

function TriggerRules({ card }: { card: HookCard }) {
  const rules = [
    ...new Map(card.sources.map((source) => [`${source.matcher}\0${source.ifRule}`, source] as const)).values(),
  ]
  if (rules.length === 1 && !rules[0]!.matcher && !rules[0]!.ifRule)
    return <span className="hook-plain">No matcher. The hook runs at each {card.event} event.</span>
  return (
    <>
      <ul className="hook-rules">
        {rules.map((rule) => (
          <li key={`${rule.matcher}\0${rule.ifRule}`}>
            {rule.matcher ? (
              <span className="hook-rule">
                <span>Matcher</span>
                <code>{rule.matcher}</code>
              </span>
            ) : (
              <span className="hook-rule">
                <span>Matcher</span>
                <span className="hook-plain">none</span>
              </span>
            )}
            {rule.ifRule ? (
              <span className="hook-rule">
                <span>If</span>
                <code>{rule.ifRule}</code>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {rules.length > 1 ? (
        <p className="hook-plain">
          These {rules.length} rules run the same command, so the tab shows them as one hook.
        </p>
      ) : null}
    </>
  )
}

function HookCardView({
  card,
  routeId,
  defaultNode,
  analyses,
  owner,
  privacy,
  inGroup,
}: {
  card: HookCard
  routeId: string
  defaultNode: string
  analyses: Analyses
  owner: boolean
  privacy: string
  /** True when the card shows inside a level 2 group: it then shows only the sources of other groups. */
  inGroup: boolean
}) {
  const id = useId()
  const target = analyzeTarget(card)
  const analysis = cardAnalysis(card, analyses.overrides)
  const done = analysis?.status === HookAnalysisStatus.Done ? analysis : null
  const state = target ? analyses.states.get(target.key) : undefined
  const flagged = Boolean(done?.unexpected || done?.unused)
  const badges = [
    ...new Map(
      card.sources
        .filter((source) => !inGroup || groupOf(source) !== card.group)
        .map((source) => [sourceName(source), source] as const),
    ).values(),
  ]
  const kinds = new Set(card.sources.map((source) => source.sourceKind))
  const script = scriptSource(card)
  const allRuns = card.sources.reduce((most, source) => Math.max(most, source.allRuns), 0)
  const runs = card.runs
  const exitCodes = runs?.exitCodes.filter(Boolean) ?? []
  const link = (part: string, node: string, label: string) =>
    part ? (
      <Link
        to="/session/$id"
        params={{ id: routeId }}
        search={{ ...(node === defaultNode ? {} : { node }), part }}
        className="text-button hook-link"
      >
        {label}
        <span className="visually-hidden"> of {card.name}</span>
        <ArrowUpRightIcon aria-hidden />
      </Link>
    ) : null
  const status = STATUS_CHIPS[card.status]
  const onAnalyze = (force: boolean) => {
    if (target) void analyses.analyze([target], force)
  }
  return (
    <article className="hook-card" data-status={card.status} aria-labelledby={`${id}-name`}>
      <header className="hook-head">
        <h3 className="hook-name" id={`${id}-name`}>
          {card.name}
        </h3>
        <div className="hook-flags">
          <span className="hook-status" data-status={card.status}>
            <status.Icon aria-hidden />
            {status.label}
          </span>
          {done?.unexpected ? (
            <span className="hook-signal" data-kind="unexpected">
              <TriangleAlertIcon aria-hidden />
              Looks unexpected
            </span>
          ) : null}
          {done?.unused ? (
            <span className="hook-signal" data-kind="unused">
              <CircleOffIcon aria-hidden />
              Looks unused
            </span>
          ) : null}
        </div>
        {badges.length ? (
          <p className="hook-sources">
            {badges.map((source) => (
              <span key={sourceName(source)} className="hook-source">
                <SourceBadge kind={source.sourceKind}>{sourceName(source)}</SourceBadge>
                <OneLine text={sourceExtra(source)} />
              </span>
            ))}
          </p>
        ) : null}
        {runs ? (
          <ul className="hook-counts" aria-label="Runs in this session">
            <li>
              <b>{formatNumber(runs.runs)}</b> {runs.runs === 1 ? 'run' : 'runs'}
            </li>
            <li data-tone={runs.failures ? 'error' : undefined}>
              <b>{formatNumber(runs.failures)}</b> {runs.failures === 1 ? 'failure' : 'failures'}
              {exitCodes.length ? (
                <span className="hook-exit">
                  {' '}
                  (exit {exitCodes.length === 1 ? 'code' : 'codes'} {exitCodes.join(', ')})
                </span>
              ) : null}
            </li>
            {runs.avgMs !== null ? (
              <li>
                <b>{formatMs(runs.avgMs)}</b> average
              </li>
            ) : null}
          </ul>
        ) : null}
      </header>
      <div className="hook-card-body">
        {card.tools.length ? (
          <div className="hook-tools">
            <span id={`${id}-tools`}>{runs ? 'Ran for' : 'Runs for'}</span>
            <ul aria-labelledby={`${id}-tools`}>
              {card.tools.map((tool) => (
                <li key={tool}>{tool}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <PurposeLine
          card={card}
          analysis={analysis}
          state={state}
          owner={owner}
          privacy={privacy}
          onAnalyze={onAnalyze}
        />
        {done ? (
          <details className="hook-more" open={flagged}>
            <summary>
              What it does<span className="visually-hidden"> ({card.name})</span>
            </summary>
            <dl className="hook-facts">
              <div>
                <dt>What it runs</dt>
                <dd>{done.executes}</dd>
              </div>
              <div>
                <dt>What that does</dt>
                <dd>{done.effect}</dd>
              </div>
              {done.unexpected ? (
                <div data-signal="unexpected">
                  <dt>Looks unexpected</dt>
                  <dd>{done.unexpected_reason}</dd>
                </div>
              ) : null}
              {done.unused ? (
                <div data-signal="unused">
                  <dt>Looks unused</dt>
                  <dd>{done.unused_reason}</dd>
                </div>
              ) : null}
            </dl>
          </details>
        ) : null}
        <details className="hook-more">
          <summary>
            Technical details<span className="visually-hidden"> ({card.name})</span>
          </summary>
          <dl className="hook-facts hook-tech">
            {card.command ? (
              <div>
                <dt>Command</dt>
                <dd>
                  <code className="hook-cmd">
                    <Breakable text={card.command} />
                  </code>
                </dd>
              </div>
            ) : null}
            {card.sources.length ? (
              <div>
                <dt>
                  Trigger{' '}
                  {new Set(card.sources.map((source) => `${source.matcher}\0${source.ifRule}`)).size > 1
                    ? 'rules'
                    : 'rule'}
                </dt>
                <dd>
                  <TriggerRules card={card} />
                </dd>
              </div>
            ) : null}
            {card.sources.length ? (
              <div>
                <dt>{card.sources.length > 1 ? 'Source files' : 'Source file'}</dt>
                <dd>
                  <ul className="hook-paths">
                    {[...new Set(card.sources.map((source) => source.sourcePath))].map((path) => {
                      const source = card.sources.find((item) => item.sourcePath === path)!
                      return (
                        <li key={path}>
                          <code className="hook-path">
                            <Breakable text={path} />
                          </code>
                          {kinds.size > 1 ? <span className="hook-plain"> ({sourceName(source)})</span> : null}
                        </li>
                      )
                    })}
                  </ul>
                  {card.notes.map((note) => (
                    <p key={note} className="hook-plain">
                      {sourceNoteText(note)}
                    </p>
                  ))}
                </dd>
              </div>
            ) : null}
            {script?.scriptPath ? (
              <div>
                <dt>Script</dt>
                <dd>
                  <code className="hook-path">
                    <Breakable text={script.scriptPath} />
                  </code>
                  {script.scriptBytes ? <span className="hook-size">{formatBytes(script.scriptBytes)}</span> : null}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Last run</dt>
              <dd className="hook-plain">
                {runs ? formatTime(runs.lastTs) : 'No recorded run in this session'}
                {runs && runs.maxMs !== null ? `. The longest run took ${formatMs(runs.maxMs)}.` : ''}
              </dd>
            </div>
            {card.kind === CardKind.Hook ? (
              <div>
                <dt>All sessions</dt>
                <dd className="hook-plain">{plural(allRuns, 'recorded run', 'recorded runs')}</dd>
              </div>
            ) : null}
            {card.commandlessRuns ? (
              <div>
                <dt>Runs with no command</dt>
                <dd className="hook-plain">
                  {plural(card.commandlessRuns, 'run of this event does', 'runs of this event do')} not name{' '}
                  {card.commandlessRuns === 1 ? 'its hook. It' : 'their hook. One of them'} can be this hook.
                </dd>
              </div>
            ) : null}
            {analysis ? (
              <div>
                <dt>Script text sent</dt>
                <dd className="hook-plain">{analysis.sent_script ? 'Yes' : 'No'}</dd>
              </div>
            ) : null}
          </dl>
        </details>
        {script && card.kind === CardKind.Hook ? <ScriptView source={script} name={card.name} /> : null}
      </div>
      {runs?.last.part || runs?.lastFailure.part || done ? (
        <footer className="hook-foot">
          {runs?.last.part || runs?.lastFailure.part ? (
            <p className="hook-links">
              {runs ? link(runs.last.part, runs.last.node, 'Go to the last run') : null}
              {runs ? link(runs.lastFailure.part, runs.lastFailure.node, 'Go to the last failure') : null}
            </p>
          ) : null}
          {done ? (
            <p className="hook-analyzed">
              Analyzed by <span className="hook-model">{done.model}</span> on {formatDate(done.updated_at)}
            </p>
          ) : null}
          {done && owner && state?.kind !== RunState.Running ? (
            <button type="button" className="text-button" title={privacy} onClick={() => onAnalyze(true)}>
              Analyze again<span className="visually-hidden"> {card.name}</span>
            </button>
          ) : null}
        </footer>
      ) : null}
    </article>
  )
}

function GroupView({ group, children }: { group: HookGroup; children: ReactNode }) {
  return (
    <details className="hook-group" data-level="group" open>
      <summary>
        {group.kind === OTHER_RUNS ? (
          <span className="hook-group-name">{group.name}</span>
        ) : (
          <SourceBadge kind={group.kind}>{SOURCE_NAMES[group.kind] ?? group.kind}</SourceBadge>
        )}
        {group.plugin ? <span className="hook-group-name">{group.plugin}</span> : null}
        <OneLine text={group.extra} />
        <span className="hook-group-count">{plural(group.cards.length, 'hook', 'hooks')}</span>
      </summary>
      <div className="hook-group-body">{children}</div>
    </details>
  )
}

/**
 * The event sections with their groups and cards, and the "Expand all" button (accordion guide).
 * - The open state of each section is the state at the first render. A new analysis does not open or close a section.
 * - The button state follows the `toggle` events of the section and group `<details>` (`data-level`).
 */
function HookEvents({
  sections,
  card,
  notes,
}: {
  sections: readonly EventSection[]
  card: (card: HookCard, inGroup: boolean) => ReactNode
  notes: ReactNode
}) {
  const listId = useId()
  const list = useRef<HTMLOListElement>(null)
  const [initial] = useState(() => new Map(sections.map((section) => [section.event, section.open])))
  const [allOpen, setAllOpen] = useState(false)
  const levels = () => [...(list.current?.querySelectorAll<HTMLDetailsElement>('details[data-level]') ?? [])]
  const sync = useCallback(() => {
    const items = levels()
    setAllOpen(items.length > 0 && items.every((item) => item.open))
  }, [])
  useEffect(() => {
    const element = list.current
    if (!element) return
    sync()
    element.addEventListener('toggle', sync, true)
    return () => element.removeEventListener('toggle', sync, true)
  }, [sync])
  return (
    <>
      <div className="hooks-notes-row">
        {notes}
        <button
          type="button"
          className="text-button"
          aria-controls={listId}
          aria-expanded={allOpen}
          onClick={() => {
            for (const item of levels()) item.open = !allOpen
          }}
        >
          {allOpen ? <ChevronsDownUpIcon aria-hidden /> : <ChevronsUpDownIcon aria-hidden />}
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>
      <ol className="hooks-events" id={listId} ref={list} aria-label="Hook events in run order">
        {sections.map((section) => (
          <li key={section.event} className="hooks-event" data-status={section.status}>
            <details data-level="event" open={initial.get(section.event) ?? section.open}>
              <summary>
                <span className="hooks-event-name">{section.event}</span>
                <span className="hooks-event-when">{section.when}</span>
                <span className="hooks-event-counts">
                  <span>
                    <b>{formatNumber(section.hooks)}</b> {section.hooks === 1 ? 'hook' : 'hooks'}
                  </span>
                  <span>
                    <b>{formatNumber(section.runs)}</b> {section.runs === 1 ? 'run' : 'runs'}
                  </span>
                  <span data-tone={section.failures ? 'error' : undefined}>
                    <b>{formatNumber(section.failures)}</b> {section.failures === 1 ? 'failure' : 'failures'}
                  </span>
                </span>
              </summary>
              <div className="hooks-event-body">
                {section.groups.length === 1
                  ? section.groups[0]!.cards.map((item) => card(item, false))
                  : section.groups.map((group) => (
                      <GroupView key={group.id} group={group}>
                        {group.cards.map((item) => card(item, true))}
                      </GroupView>
                    ))}
              </div>
            </details>
          </li>
        ))}
      </ol>
    </>
  )
}

/**
 * The session's Hooks tab (spec hook-inventory, spec ai-feature-followups M3): one card for each hook key that ran in the session or applies to it, grouped by event and by source.
 * - Data: `session_hook_runs` (the nodes, with the agents of each Workflow run) and `hook_inventory` (the root node's machine and agent).
 * - An owner starts each analysis with a click. Every account reads the stored analyses.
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
  const titleId = useId()
  const privacyId = useId()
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
  const providers = useQuery({ queryKey: providersKey, queryFn: ({ signal }) => fetchProviders(signal) })
  const owner = providers.data?.canChange === true
  const privacy = hookPrivacyLine(providers.data)
  const cards = useMemo(
    () => buildHookCards(parseRunGroups(runs.data?.rows ?? []), parseInventory(inventory.data?.rows ?? []), scope),
    [inventory.data, runs.data, scope],
  )
  const analyses = useHookAnalyses()
  const sections = useMemo(
    () =>
      buildSections(cards, scope.harness, (card) => {
        const analysis = cardAnalysis(card, new Map())
        return analysis?.status === HookAnalysisStatus.Done && (analysis.unexpected || analysis.unused)
      }),
    [cards, scope.harness],
  )
  const ready = runs.isSuccess && inventory.isSuccess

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

  const shown = cards.map((card) => ({ card, analysis: cardAnalysis(card, analyses.overrides) }))
  const runsTotal = cards.reduce((sum, card) => sum + (card.runs?.runs ?? 0), 0)
  const failures = cards.reduce((sum, card) => sum + (card.runs?.failures ?? 0), 0)
  const ran = cards.filter((card) => card.runs).length
  const unexpected = shown.filter(
    ({ analysis }) => analysis?.status === HookAnalysisStatus.Done && analysis.unexpected,
  ).length
  const pending = shown.flatMap(({ card, analysis }) => {
    const target = analyzeTarget(card)
    return target && analysis?.status !== HookAnalysisStatus.Done ? [target] : []
  })
  const run = analyses.run
  return (
    <div className="session-hooks">
      <section className="hooks-top" aria-labelledby={titleId}>
        <div className="hooks-title-row">
          <h2 id={titleId}>Hooks in this session</h2>
          {owner ? (
            <div className="toolbar">
              {run ? (
                <div className="hooks-run">
                  <p role="status">
                    <Spinner label="Analysis running" />
                    Analyzing {formatNumber(Math.min(run.done + 1, run.total))} of {plural(run.total, 'hook', 'hooks')}
                  </p>
                  <progress max={run.total} value={run.done} aria-label="Analysis progress">
                    {formatNumber(run.done)} of {plural(run.total, 'hook', 'hooks')} analyzed
                  </progress>
                  <button type="button" className="text-button" onClick={() => void analyses.stop()}>
                    Stop<span className="visually-hidden"> the analysis</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="view-button"
                  disabled={!pending.length}
                  aria-describedby={privacyId}
                  onClick={() => void analyses.analyzeAll(pending)}
                >
                  <SparklesIcon aria-hidden />
                  {pending.length ? `Analyze all (${formatNumber(pending.length)})` : 'Analyze all'}
                </button>
              )}
            </div>
          ) : null}
        </div>
        {owner ? (
          <p className="hook-privacy" id={privacyId}>
            {pending.length ? privacy : `Each hook of this session has an analysis. ${privacy}`}
          </p>
        ) : null}
        {analyses.runError ? <p role="alert">{analyses.runError}</p> : null}
        <ul className="hook-tiles" aria-label="Hook summary">
          <li>
            <span className="hook-tile-value">{formatNumber(ran)}</span> {ran === 1 ? 'hook ran' : 'hooks ran'}
          </li>
          <li>
            <span className="hook-tile-value">{formatNumber(runsTotal)}</span> recorded{' '}
            {runsTotal === 1 ? 'run' : 'runs'}
          </li>
          <li data-tone={failures ? 'error' : undefined}>
            <span className="hook-tile-value">{formatNumber(failures)}</span> {failures === 1 ? 'failure' : 'failures'}
          </li>
          <li>
            <span className="hook-tile-value">{formatNumber(cards.length - ran)}</span> active with no run
          </li>
          <li data-tone={unexpected ? 'error' : undefined}>
            <span className="hook-tile-value">{formatNumber(unexpected)}</span>{' '}
            {unexpected === 1 ? 'looks unexpected' : 'look unexpected'}
          </li>
        </ul>
      </section>
      {cards.length ? (
        <HookEvents
          sections={sections}
          notes={
            <ul className="hook-notes">
              <li>{runRuleNote(scope.harness)}</li>
              <li>The list shows the current hook config, not the config at the time of the session.</li>
            </ul>
          }
          card={(card, inGroup) => (
            <HookCardView
              key={card.id}
              card={card}
              routeId={routeId}
              defaultNode={defaultNode}
              analyses={analyses}
              owner={owner}
              privacy={privacy}
              inGroup={inGroup}
            />
          )}
        />
      ) : (
        <>
          <ul className="hook-notes">
            <li>{runRuleNote(scope.harness)}</li>
            <li>The list shows the current hook config, not the config at the time of the session.</li>
          </ul>
          <p className="hook-muted">No hooks ran in this session, and no active hook applies to it.</p>
        </>
      )}
    </div>
  )
}
