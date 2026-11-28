import { getRouteApi, Link } from '@tanstack/react-router'
import { ArrowUpRight, Brain, ChevronLeft, ChevronRight, GitBranch, Terminal, X } from 'lucide-react'
import { type CSSProperties, type ReactNode, useMemo, useState } from 'react'
import { z } from 'zod'
import { useSavedQuery } from '../../data/client'
import { formatMs, formatNumber, formatTime } from '../../data/format'
import { viewSwitchTransition } from '../../shell/motion'
import { SessionQuery } from './data'
import { phaseNames, RunSections, TraceFailure, useRunModel } from './RunSections'
import { phaseAtTurn } from './run-sections-model'
import { SessionTrace, SessionView, StepFilter } from './search'
import { formatTraceDuration, traceStyle } from './Trace'
import { type Axis, axisTicks, nodeSearch, type TreeNode } from './tree-model'
import './run-trace.css'

const sessionRoute = getRouteApi('/session/$id')

/** The props of {@link RunTrace}. */
interface RunTraceProps {
  nodeId: string
  routeId: string
  defaultNode: string
  /** The session tree: the overview reads the subagents of each run and their time from it. */
  nodes: readonly TreeNode[]
  treeButton: ReactNode
  lineage: ReactNode
  /** True: show every recorded step. False: show the overview. */
  steps?: boolean
}

const maybeNumber = z
  .union([z.null(), z.coerce.number()])
  .optional()
  .transform((value) => value ?? null)

/** One row of `queries/session_run_trace.sql`. `n` and `exit_code` are null on an older server. */
const stepSchema = z.object({
  uid: z.string(),
  n: maybeNumber,
  ts: z.string(),
  kind: z.enum(['thinking', 'tool_call']),
  tool: z.string(),
  input: z.string(),
  input_chars: z.coerce.number(),
  output: z.string(),
  output_chars: z.coerce.number(),
  result_uid: z.string(),
  result_error: z.coerce.number(),
  telemetry_success: z.string(),
  measured_ms: z.coerce.number().nullable(),
  exit_code: maybeNumber,
  start_ms: z.coerce.number(),
  result_ms: z.coerce.number().nullable(),
  trace_start: z.coerce.number(),
  trace_end: z.coerce.number(),
  total: z.coerce.number(),
})
type Step = z.infer<typeof stepSchema>

/** Steps per page of the steps view (`session_run_trace.sql` `@paged 60`). */
const STEPS_PAGE = 60

/**
 * The most intervals of the time axis of the steps view ({@link axisTicks}), as in the session tree: two ticks stand at least a sixth of the axis apart.
 * - `run-trace.css` hides the label of every second tick under 26rem of axis, then all labels but the first and the last under 12rem. The grid lines stay at every tick.
 */
const AXIS_TICKS = 6

/** A duration in the steps view: `formatMs` under a minute ("2.2 s"), else hours and minutes ("1 day, 18 hr"), never "2548.9 min". */
const stepDuration = (ms: number): string => (ms < 60_000 ? formatMs(ms) : formatTraceDuration(ms / 1000))

/** Where a step ends on the time scale: its result, else its start plus the measured tool time. The rule of `trace_end` in `session_run_trace.sql`. */
const stepEnd = (step: Step): number => step.result_ms ?? step.start_ms + Math.max(step.measured_ms ?? 0, 0)

/** Both switch links go to the same route, so TanStack marks both active and sets `aria-current="page"` on both. With an exact search match, only the link of the shown view is active, and each link sets `aria-current` itself. */
const EXACT_SEARCH = { exact: true, includeSearch: true } as const

function stepKind(step: Step) {
  if (step.kind === 'thinking') return { label: 'Reasoning', icon: Brain, color: 'reasoning' } as const
  if (['Agent', 'Task', 'spawn_agent'].includes(step.tool))
    return { label: 'Agent call', icon: GitBranch, color: 'agent' } as const
  return { label: 'Tool call', icon: Terminal, color: 'tool' } as const
}

function stepName(step: Step) {
  if (step.kind === 'thinking') return 'Reasoning'
  const tool = step.tool.split('__').at(-1) || 'Tool call'
  try {
    const input: unknown = JSON.parse(step.input)
    if (input && typeof input === 'object') {
      if ('description' in input && typeof input.description === 'string' && input.description.trim())
        return input.description.trim()
      if ('file_path' in input && typeof input.file_path === 'string')
        return `${tool} ${input.file_path.split('/').at(-1)}`
    }
  } catch {
    /** The stored preview can end before the JSON does. */
  }
  return tool
}

/** A failed step: the error flag of its result, a failed telemetry result, or a non-zero exit code. The same rule as the query's `failed` filter. */
const isFailed = (step: Step): boolean =>
  Boolean(step.result_error) || step.telemetry_success === 'false' || (step.exit_code !== null && step.exit_code !== 0)

function status(step: Step) {
  if (isFailed(step)) return 'Failed'
  if (step.telemetry_success === 'true') return 'Succeeded'
  if (step.result_uid) return 'Result recorded'
  return step.kind === 'thinking' ? 'Recorded' : 'No result recorded'
}

function elapsed(step: Step) {
  return step.result_ms === null ? step.measured_ms : step.result_ms - step.start_ms
}

function Inspector({ step, transcript }: { step: Step; transcript: ReactNode }) {
  const kind = stepKind(step)
  const Icon = kind.icon
  return (
    <aside className="run-inspector" aria-label="Selected step">
      <div className="run-inspector-heading" data-kind={kind.color}>
        <Icon aria-hidden="true" />
        <div>
          <h3>{stepName(step)}</h3>
          <small>
            {kind.label}
            {step.tool ? ` · ${step.tool}` : ''}
          </small>
        </div>
      </div>
      <dl className="run-inspector-facts">
        <dt>Status</dt>
        <dd data-failed={isFailed(step)}>{status(step)}</dd>
        {step.exit_code !== null ? (
          <>
            <dt>Exit code</dt>
            <dd data-failed={step.exit_code !== 0}>{step.exit_code}</dd>
          </>
        ) : null}
        <dt>Recorded at</dt>
        <dd>{formatTime(step.ts)}</dd>
        <dt>After the first step</dt>
        <dd>{stepDuration(step.start_ms - step.trace_start)}</dd>
        {step.measured_ms !== null && (
          <>
            <dt>Measured tool time</dt>
            <dd>{stepDuration(step.measured_ms)}</dd>
          </>
        )}
        {step.result_ms !== null && (
          <>
            <dt>Call to result</dt>
            <dd>{stepDuration(step.result_ms - step.start_ms)}</dd>
          </>
        )}
        {step.n !== null ? (
          <>
            <dt>Part</dt>
            <dd>{formatNumber(step.n)}</dd>
          </>
        ) : null}
      </dl>
      {step.input && (
        <section>
          <h4>Input{step.input_chars > 1200 ? ' preview' : ''}</h4>
          <pre>{step.input}</pre>
        </section>
      )}
      {step.output && (
        <section>
          <h4>
            {step.kind === 'thinking' ? 'Recorded text' : 'Output'}
            {step.output_chars > 1200 ? ' preview' : ''}
          </h4>
          <pre>{step.output}</pre>
        </section>
      )}
      {transcript}
    </aside>
  )
}

/**
 * The range and the filter of the steps view, from the URL: `section` limits it to one section of the overview, `only=failed` to the failed calls.
 * - The section's part range comes from the overview's model ({@link useRunModel}), so the steps view waits for it before it reads the steps.
 * - When the turns did not load, the section has no part range: the view shows every step of the session at once, says so, and offers to read the turns again (`turnsFailed`).
 */
function useStepScope(nodeId: string, nodes: readonly TreeNode[]) {
  const { section, only } = sessionRoute.useSearch()
  const { run, turnsQuery } = useRunModel(nodeId, nodes)
  const phase = run && section !== undefined ? phaseAtTurn(run, section) : null
  const name = phase && run ? (phaseNames(run).get(phase.id) ?? null) : null
  const failed = only === StepFilter.Failed
  const turnsFailed = section !== undefined && run === null && turnsQuery.isError
  return {
    section,
    phase,
    name,
    failed,
    turnsFailed,
    turnsQuery,
    ready: section === undefined || run !== null || turnsFailed,
  }
}

/** The time axis of the steps view: round ticks from {@link axisTicks}, as offsets from the first step of the page. Decoration: each step row and the inspector name their own times. */
function StepAxis({ axis }: { axis: Axis }) {
  return (
    <div className="run-chart-axis" aria-hidden="true">
      <span className="run-axis-label">Step</span>
      <span className="run-axis-scale">
        {axis.ticks.map((tick, index) => (
          <span
            key={tick.seconds}
            className="run-axis-tick"
            data-align={tick.align}
            data-minor={index % 2 === 1 || undefined}
            style={{ '--at': `${tick.at}%` } as CSSProperties}
          >
            {tick.seconds === 0 ? '0' : formatTraceDuration(tick.seconds)}
          </span>
        ))}
      </span>
      <span className="run-axis-time">Time</span>
    </div>
  )
}

/**
 * Every recorded step of one node (each reasoning step and tool call) on one time scale, with an inspector for the selected step.
 * - The detail view of the run trace. Most steps take milliseconds, so the overview ({@link RunSections}) is the default.
 * - `?section=` limits the steps to one section's part range, `?only=failed` to the failed tool calls, and `?step=` selects the step of the inspector. Every state has a link.
 * - The bars and the axis scale to the shown page of {@link STEPS_PAGE} steps: on the scale of a long session, the steps of one page are slivers at 0. The count line gives the time of all steps and of the page.
 */
function RunSteps({
  nodeId,
  routeId,
  defaultNode,
  nodes,
}: Pick<RunTraceProps, 'nodeId' | 'routeId' | 'defaultNode' | 'nodes'>) {
  const scope = useStepScope(nodeId, nodes)
  const { step: stepUid } = sessionRoute.useSearch()
  const navigate = sessionRoute.useNavigate()
  const params = useMemo(
    () => ({
      node: nodeId,
      from_n: scope.phase?.firstN ?? 0,
      to_n: scope.phase?.lastN ?? 0,
      failed: scope.failed ? 1 : 0,
    }),
    [nodeId, scope.phase?.firstN, scope.phase?.lastN, scope.failed],
  )
  const scopeKey = `${params.from_n}-${params.to_n}-${params.failed}`
  const [paging, setPaging] = useState({ key: scopeKey, page: 0 })
  const page = paging.key === scopeKey ? paging.page : 0
  const query = useSavedQuery(SessionQuery.RunTrace, { params, page, enabled: scope.ready })
  const parsed = useMemo(() => z.array(stepSchema).safeParse(query.data?.rows ?? []), [query.data])
  const rows = parsed.success ? parsed.data : []
  const selected = rows.find((s) => s.uid === stepUid) ?? rows[0]
  const total = selected?.total ?? 0
  const range = selected ? selected.trace_end - selected.trace_start : 0
  const pageStart = rows.length ? Math.min(...rows.map((step) => step.start_ms)) : 0
  const pageRange = rows.length ? Math.max(0, Math.max(...rows.map(stepEnd)) - pageStart) : 0
  const paged = total > STEPS_PAGE
  const axis = axisTicks(pageRange, AXIS_TICKS)
  const search = nodeSearch(nodeId, defaultNode)
  const base = { ...search, view: SessionView.Trace, trace: SessionTrace.Steps }
  const select = (uid: string) =>
    void navigate({ search: (previous) => ({ ...previous, step: uid }), replace: true, resetScroll: false })

  const scopeBar = (
    <div className="run-steps-scope">
      <p>
        {scope.turnsFailed ? (
          <>
            The sections did not load, so every step of the session shows.
            <button
              type="button"
              className="run-action"
              disabled={scope.turnsQuery.isFetching}
              onClick={() => void scope.turnsQuery.refetch()}
            >
              {scope.turnsQuery.isFetching ? 'Loading the sections…' : 'Load the sections again'}
            </button>
          </>
        ) : scope.phase ? (
          <>
            Steps of <strong>{scope.name ?? 'one section'}</strong>
            <span className="run-steps-range">
              {' '}
              (parts {formatNumber(scope.phase.firstN)} to {formatNumber(scope.phase.lastN)})
            </span>
            <Link
              className="run-steps-clear"
              to="/session/$id"
              params={{ id: routeId }}
              search={{ ...base, ...(scope.failed ? { only: StepFilter.Failed } : {}) }}
              aria-label="Show the steps of the whole session"
            >
              <X aria-hidden="true" />
              Whole session
            </Link>
          </>
        ) : scope.section !== undefined && scope.ready ? (
          <>The section in the link is not in this session now. Every step of the session shows.</>
        ) : (
          <>Every step of the session</>
        )}
      </p>
      <nav className="run-view-switch run-steps-filter" aria-label="Which steps">
        <Link
          to="/session/$id"
          params={{ id: routeId }}
          search={{ ...base, ...(scope.section !== undefined ? { section: scope.section } : {}) }}
          replace
          aria-current={scope.failed ? undefined : 'page'}
        >
          All steps
        </Link>
        <Link
          to="/session/$id"
          params={{ id: routeId }}
          search={{
            ...base,
            ...(scope.section !== undefined ? { section: scope.section } : {}),
            only: StepFilter.Failed,
          }}
          replace
          aria-current={scope.failed ? 'page' : undefined}
        >
          Failed only
        </Link>
      </nav>
    </div>
  )

  if (query.error) {
    return (
      <>
        {scopeBar}
        <TraceFailure
          message={`The recorded steps did not load. ${query.error.message}`}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </>
    )
  }
  if (!scope.ready || query.isPending || query.isPlaceholderData)
    return (
      <>
        {scopeBar}
        <p role="status">Loading recorded steps…</p>
      </>
    )
  if (!parsed.success)
    return (
      <>
        {scopeBar}
        <p role="alert">Could not read the recorded steps.</p>
      </>
    )
  if (!selected)
    return (
      <>
        {scopeBar}
        <p>{scope.failed ? 'No tool call failed here.' : 'No tool calls or reasoning steps were recorded here.'}</p>
      </>
    )
  return (
    <>
      {scopeBar}
      <p className="run-steps-count">
        {formatNumber(total)} {scope.failed ? 'failed' : 'recorded'} {total === 1 ? 'step' : 'steps'},{' '}
        {stepDuration(range)} from the first to the last event.
        {paged
          ? ` The time scale shows the steps of this page: ${stepDuration(pageRange)} from ${formatTime(rows[0]?.ts ?? '')}.`
          : ''}
      </p>
      <div className="run-trace-layout">
        <div className="run-trace-chart" style={traceStyle(axis)}>
          <div className="run-chart-key">
            <span data-kind="reasoning">Reasoning</span>
            <span data-kind="tool">Tool call</span>
            <span data-kind="agent">Agent call</span>
            <span data-kind="failed">Failed</span>
          </div>
          <StepAxis axis={axis} />
          <div className="run-trace-list" role="group" aria-label="Select a recorded step">
            {rows.map((step) => {
              const kind = stepKind(step)
              const Icon = kind.icon
              const ms = elapsed(step)
              const left = pageRange ? ((step.start_ms - pageStart) * 100) / pageRange : 0
              const width = pageRange && ms !== null ? Math.min(100 - left, (ms * 100) / pageRange) : 0
              const failed = isFailed(step)
              return (
                <button
                  key={step.uid}
                  type="button"
                  aria-pressed={step.uid === selected.uid}
                  data-kind={failed ? 'failed' : kind.color}
                  onClick={() => select(step.uid)}
                  title={stepName(step)}
                >
                  <span className="run-step-name">
                    <Icon aria-hidden="true" />
                    <span>{stepName(step)}</span>
                  </span>
                  <span className="run-step-track" aria-hidden="true">
                    <i style={{ left: `${left}%`, width: `${width}%` }} />
                  </span>
                  <span className="run-step-time">{failed ? 'Failed' : ms === null ? '' : formatMs(ms)}</span>
                </button>
              )
            })}
          </div>
          {total > STEPS_PAGE && (
            <nav className="run-trace-pages" aria-label="Trace pages">
              <button
                type="button"
                disabled={page === 0}
                aria-label="Previous trace page"
                onClick={() => setPaging({ key: scopeKey, page: page - 1 })}
              >
                <ChevronLeft />
              </button>
              <span>
                {formatNumber(page * STEPS_PAGE + 1)}–{formatNumber(Math.min(total, (page + 1) * STEPS_PAGE))} of{' '}
                {formatNumber(total)}
              </span>
              <button
                type="button"
                disabled={(page + 1) * STEPS_PAGE >= total}
                aria-label="Next trace page"
                onClick={() => setPaging({ key: scopeKey, page: page + 1 })}
              >
                <ChevronRight />
              </button>
            </nav>
          )}
        </div>
        <Inspector
          step={selected}
          transcript={
            <Link to="/session/$id" params={{ id: routeId }} search={{ ...search, part: selected.uid }}>
              Open in transcript <ArrowUpRight aria-hidden="true" />
            </Link>
          }
        />
      </div>
    </>
  )
}

/**
 * The run trace of one session node.
 * - Default: the overview ({@link RunSections}): the time map, then one card for each section with its request, its reply and its facts.
 * - `steps`: every recorded step ({@link RunSteps}), for the whole session or for one section. The switch in the header is two links, so each view has its own URL (`trace=steps`). The Overview link keeps `?section=`, so the open card stays open. "Every step" shows the whole session: a card's own link shows one section.
 */
export function RunTrace({ nodeId, routeId, defaultNode, nodes, treeButton, lineage, steps = false }: RunTraceProps) {
  const { section } = sessionRoute.useSearch()
  const search = {
    ...nodeSearch(nodeId, defaultNode),
    view: SessionView.Trace,
    ...(section !== undefined ? { section } : {}),
  }
  return (
    <section className="run-trace" aria-labelledby="run-trace-heading">
      <header className="run-trace-head">
        <h2 id="run-trace-heading">Run trace</h2>
        {treeButton}
        <nav className="run-view-switch" aria-label="Run trace detail">
          <Link
            to="/session/$id"
            params={{ id: routeId }}
            search={search}
            activeOptions={EXACT_SEARCH}
            viewTransition={viewSwitchTransition()}
            aria-current={steps ? undefined : 'page'}
          >
            Overview
          </Link>
          <Link
            to="/session/$id"
            params={{ id: routeId }}
            search={{ ...nodeSearch(nodeId, defaultNode), view: SessionView.Trace, trace: SessionTrace.Steps }}
            activeOptions={EXACT_SEARCH}
            viewTransition={viewSwitchTransition()}
            aria-current={steps ? 'page' : undefined}
          >
            Every step
          </Link>
        </nav>
      </header>
      {lineage}
      {steps ? (
        <RunSteps nodeId={nodeId} routeId={routeId} defaultNode={defaultNode} nodes={nodes} />
      ) : (
        <RunSections nodeId={nodeId} routeId={routeId} defaultNode={defaultNode} nodes={nodes} />
      )}
    </section>
  )
}
