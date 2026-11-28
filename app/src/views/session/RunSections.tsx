/** @packageDocumentation The run trace overview: the time map of the session, then one card for each section (a run where the agent worked on its own, or the steering between two runs), with what was asked, what came of it and what the section held. */
import { getRouteApi, Link } from '@tanstack/react-router'
import {
  ArrowUpRightIcon,
  BotIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  HourglassIcon,
  ListTreeIcon,
  type LucideIcon,
  MessagesSquareIcon,
  MoonIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from 'lucide-react'
import {
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { useSavedQuery } from '../../data/client'
import { formatCompact, formatNumber, formatSeconds, formatTime, LOCALE, oneLine } from '../../data/format'
import {
  HoverCard,
  HoverCardSize,
  HoverExcerpt,
  type HoverFoot,
  HoverPlacement,
  HoverSection,
  type HoverStat,
  hoverTrigger,
} from '../../shell/hovercard/HoverCard'
import { useHoverCards } from '../../shell/phone'
import { countOf } from './plural'
import { eventRowSchema, TimelineQuery, type TurnText } from './reader/timeline-model'
import { parseRows } from './reader/transcript-model'
import { Markdown } from './reader/widgets'
import {
  buildRun,
  type CrewMember,
  percentText,
  type Phase,
  phaseAtTurn,
  PhaseKind,
  plainExcerpt,
  type Run,
  RunLimit,
  type RunPeriod,
  type SectionFailure,
  sectionTurnSchema,
  SegmentKind,
  type Stretch,
} from './run-sections-model'
import { SessionTrace, SessionView, StepFilter } from './search'
import { agentTypeColor, nodeSearch, type TreeNode, WORKFLOW_COLOR } from './tree-model'
import './run-sections.css'

const sessionRoute = getRouteApi('/session/$id')

/**
 * The label and the icon of each kind of phase.
 * - `run-sections.css` gives each kind one color and one fill (`data-kind`, `data-state`): solid blue for a run, amber with upright stripes for steering. The stat strip, the time map, the bars and the cards all use them, so one look means one thing.
 */
const KIND_LOOK: Readonly<Record<PhaseKind, { label: string; icon: LucideIcon; tip: string }>> = {
  [PhaseKind.Run]: {
    label: 'Run',
    icon: BotIcon,
    tip: 'Estimate: one prompt and the long stretch of work after it, with no new prompt.',
  },
  [PhaseKind.Steering]: {
    label: 'Steering',
    icon: MessagesSquareIcon,
    tip: 'Estimate: the prompts between two runs and the short answers between them, grouped by their times.',
  },
}

/** The time of day: "10:42 PM". The date is in the head of the period. */
const clock = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' })

/** The day and the time of day: "Nov 16, 8:06 PM". For the end of a period on another day than its start. */
const dayClock = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The end of a period in its head: the time of day, with the day when the period ends on a later day than it starts. */
const periodEnd = (period: RunPeriod): string =>
  (new Date(period.startMs).toDateString() === new Date(period.endMs).toDateString() ? clock : dayClock).format(
    period.endMs,
  )

const duration = (ms: number): string => (ms >= 1000 ? formatSeconds(ms / 1000) : ms > 0 ? 'Under 1 sec' : '0 sec')

/** Where a phase starts in the session, in words: "At the start", or "1 hr 4 min in". */
const offsetText = (ms: number): string => (ms < 1000 ? 'At the start' : `${duration(ms)} in`)

/** What a click does, in the foot of each hover card of the time map. */
const SECTION_FOOT: HoverFoot = {
  pointer: 'Click to show the card of this section',
  keyboard: 'Enter to show the card of this section',
}
const PERIOD_FOOT: HoverFoot = {
  pointer: 'Click to open the transcript at the first prompt of this period',
  keyboard: 'Enter to open the transcript at the first prompt of this period',
}

/**
 * The limit of a one-line text in the page.
 * - CSS cuts a line to its column with an ellipsis, so the text in the page stays whole for search and for assistive technology (modern-web-guidance "single-line-overflow").
 * - This limit only stops a pasted log of many kilobytes from going into every line. It is far past the widest column.
 */
const LINE_TEXT_MAX = 600
/** The limit of the prompt in the `aria-label` of a time map block: a name, not the text. */
const NAME_TEXT_MAX = 120
/** The most subagent icons in the stack of a card. The count after the stack is always the whole number. */
const CREW_ICONS_MAX = 5
/** The prompts of a steering card before "Show all". */
const PROMPTS_SHOWN = 8
/** A text longer than this shows a "Show more" toggle under its clamped preview. */
const CLAMP_FROM_CHARS = 420

/** The DOM id of the card of a phase: the target of a time map block. */
const cardDomId = (phase: Phase): string => `run-section-${phase.firstTurn}`

/** What every part of one view shares. */
interface RunContext {
  run: Run
  /** The name of each phase, by phase id ({@link phaseNames}). */
  names: ReadonlyMap<string, string>
  /** Null while the prompt texts load. */
  texts: ReadonlyMap<number, TurnText> | null
  routeId: string
  /** The node of the page: the base of every link. */
  search: { node?: string }
  /** The id of the shared hover card of the time map, or null where hover cards do not render. */
  cardId: string | null
}

/**
 * The name of every phase of `run`, by phase id.
 * - A run: "Run 3".
 * - Steering: "Steering before run 3" when a run follows it in its period, else "Steering after run 2", else "Steering". So the name says which run the talk led to.
 */
export function phaseNames(run: Run): Map<string, string> {
  const names = new Map<string, string>()
  for (const period of run.periods) {
    period.phases.forEach((phase, index) => {
      if (phase.kind === PhaseKind.Run) return void names.set(phase.id, `Run ${formatNumber(phase.run)}`)
      const next = period.phases[index + 1]
      const before = period.phases[index - 1]
      names.set(
        phase.id,
        next
          ? `Steering before run ${formatNumber(next.run)}`
          : before
            ? `Steering after run ${formatNumber(before.run)}`
            : 'Steering',
      )
    })
  }
  return names
}

/** The prompt of a stretch on one line, or what to show without one. */
function promptLine(stretch: Stretch | undefined, texts: RunContext['texts'], max = LINE_TEXT_MAX): string {
  const prompt = stretch ? texts?.get(stretch.turn.turn)?.prompt : undefined
  if (prompt) return oneLine(prompt, max)
  if (texts === null) return 'Loading the prompt…'
  return stretch?.turn.turn === 1 ? 'Work before the first prompt' : 'A prompt with no text'
}

/** How the prompt of a run arrived: after a wait, or while the agent worked. The redirect is an estimate from the times. */
function arrival(phase: Phase): string {
  const wait = phase.stretches[0]?.gapBeforeMs ?? null
  if (wait === null) return 'It starts at the first prompt of the session.'
  if (phase.redirect)
    return `Its prompt came ${wait < 1000 ? 'less than 1 sec' : duration(wait)} after the agent's last output. From the times alone, the user probably redirected the work that ran.`
  return `Its prompt came ${duration(wait)} after the agent's last output.`
}

/** The kinds of tool call of a phase, with the colors of the reader's timeline rail (read, edit, run, and gray for the rest). */
const MIX = [
  { key: 'reads', one: 'read', many: 'reads', color: 'var(--series-1)' },
  { key: 'edits', one: 'edit', many: 'edits', color: 'var(--series-2)' },
  { key: 'commands', one: 'command', many: 'commands', color: 'var(--series-3)' },
  { key: 'otherTools', one: 'other tool call', many: 'other tool calls', color: 'var(--series-other)' },
] as const satisfies readonly { key: keyof Phase; one: string; many: string; color: string }[]

/** The crew of a phase in words: "3 subagents, 2 workflow runs". Empty with no crew. */
const crewText = (phase: Phase): string =>
  [
    phase.subagents > 0 ? countOf(phase.subagents, 'subagent', 'subagents') : '',
    phase.workflows > 0 ? countOf(phase.workflows, 'workflow run', 'workflow runs') : '',
  ]
    .filter(Boolean)
    .join(', ')

/** The CSS color of a crew member: the workflow blue, else the color of its agent type (the colors of the session tree). */
const crewColor = (member: CrewMember): string => (member.workflow ? WORKFLOW_COLOR : agentTypeColor(member.type))

/** The tool calls of a phase as a bar of their kinds and the counts in words. The bar shows counts, not time. */
function ToolMix({ phase }: { phase: Phase }) {
  const parts = MIX.map((kind) => ({ ...kind, count: phase[kind.key] })).filter((part) => part.count > 0)
  if (parts.length === 0) return null
  return (
    <div className="run-mix">
      <span className="run-mix-bar" aria-hidden="true">
        {parts.map((part) => (
          <span key={part.key} style={{ flexGrow: part.count, '--c': part.color } as CSSProperties} />
        ))}
      </span>
      <ul className="run-mix-key">
        {parts.map((part) => (
          <li key={part.key} style={{ '--c': part.color } as CSSProperties}>
            {countOf(part.count, part.one, part.many)}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The subagents and Workflow runs of a phase: a dot in the color of the agent type, the name, then the time that it ran in the phase. "15 min of 36 min": it ran on after the next prompt. */
function CrewList({ phase, limit }: { phase: Phase; limit: number }) {
  const crewCount = phase.subagents + phase.workflows
  if (crewCount === 0) return null
  const crew = phase.crew.slice(0, limit)
  const more = Math.max(0, crewCount - crew.length)
  return (
    <ul className="run-crew">
      {crew.map((member) => (
        <li key={member.id} style={{ '--c': crewColor(member) } as CSSProperties}>
          <span className="run-crew-name" title={member.name}>
            {member.name}
          </span>
          <span className="run-crew-time">
            {duration(member.ms)}
            {member.totalMs - member.ms >= 60_000 ? ` of ${duration(member.totalMs)}` : ''}
          </span>
        </li>
      ))}
      {more > 0 ? (
        <li className="hc-more">{crew.length ? `And ${formatNumber(more)} more` : crewText(phase)}</li>
      ) : null}
    </ul>
  )
}

/** The content of a hover card of the time map. */
interface CardContent {
  title: string
  icon: ReactNode
  chips: string[]
  meta: string
  stats: HoverStat[]
  body: () => ReactNode
  foot: HoverFoot
}

/** The prompt of a stretch as a hover card excerpt, or a note while the texts load or when the prompt has no text. */
function PromptExcerpt({ stretch, texts }: { stretch: Stretch | undefined; texts: RunContext['texts'] }) {
  const prompt = stretch ? texts?.get(stretch.turn.turn)?.prompt : undefined
  if (prompt) {
    return (
      <HoverExcerpt lines={4}>
        <Markdown text={prompt} breaks />
      </HoverExcerpt>
    )
  }
  if (texts === null) {
    return (
      <HoverExcerpt lines={4} pending>
        <p className="hc-note">Loading the prompt.</p>
      </HoverExcerpt>
    )
  }
  return <p className="hc-note">This prompt has no text.</p>
}

/** The hover card of a section on the time map: a short form of its card below. */
function phaseCard(phase: Phase, context: RunContext): CardContent {
  const { summary } = context.run
  const first = phase.stretches[0]
  const isRun = phase.kind === PhaseKind.Run
  return {
    title: context.names.get(phase.id) ?? KIND_LOOK[phase.kind].label,
    icon: isRun ? (
      <BotIcon aria-hidden className="run-card-icon" data-kind={PhaseKind.Run} />
    ) : (
      <MessagesSquareIcon aria-hidden className="run-card-icon" data-kind={PhaseKind.Steering} />
    ),
    chips: [
      ...(phase.id === summary.longestId ? ['Longest run'] : []),
      ...(phase.redirect ? ['Probably redirected'] : []),
    ],
    meta: `${formatTime(phase.startTs)}, ${offsetText(phase.offsetMs).toLowerCase()} (${percentText(phase.offsetMs, summary.wallMs)} of the session).${isRun ? ` ${arrival(phase)}` : ''}`,
    stats: [
      { value: duration(phase.clockMs), label: 'duration' },
      { value: percentText(phase.clockMs, summary.wallMs), label: 'of the session' },
      { value: formatNumber(phase.toolCalls), label: phase.toolCalls === 1 ? 'tool call' : 'tool calls' },
      { value: formatNumber(phase.errors), label: phase.errors === 1 ? 'error' : 'errors', alert: phase.errors > 0 },
    ],
    body: () => (
      <>
        <HoverSection
          label={
            isRun
              ? 'The prompt that started it'
              : `The first of ${countOf(phase.stretches.length, 'prompt', 'prompts')}`
          }
        >
          <PromptExcerpt stretch={first} texts={context.texts} />
        </HoverSection>
        <HoverSection label="Tool calls">
          {phase.toolCalls > 0 ? <ToolMix phase={phase} /> : <p className="hc-note">No tool call.</p>}
        </HoverSection>
      </>
    ),
    foot: SECTION_FOOT,
  }
}

/** The hover card of a period: when it ran, where its time went (estimate), and its 3 longest runs by measured duration, the figure on their cards. */
function periodCard(period: RunPeriod, context: RunContext): CardContent {
  const runs = period.phases.filter((phase) => phase.kind === PhaseKind.Run)
  const top = [...runs].sort((a, b) => b.clockMs - a.clockMs).slice(0, 3)
  const topMs = top[0]?.clockMs ?? 0
  return {
    title: `Period ${formatNumber(period.index)}`,
    icon: <CalendarClockIcon aria-hidden className="run-card-icon" />,
    chips: [],
    meta: `${formatTime(period.startTs)} to ${formatTime(period.endTs)}. ${period.waitBeforeMs === null ? 'The first period of the session.' : `It started after ${duration(period.waitBeforeMs)} with no activity.`}`,
    stats: [
      { value: duration(period.endMs - period.startMs), label: 'duration' },
      { value: formatNumber(runs.length), label: runs.length === 1 ? 'run' : 'runs' },
      { value: formatNumber(period.prompts), label: period.prompts === 1 ? 'prompt' : 'prompts' },
    ],
    body: () => (
      <>
        <HoverSection label="Where its time went (estimate)">
          <span className="run-split" aria-hidden="true">
            {period.runMs > 0 ? (
              <span className="run-mark" data-state={SegmentKind.Run} style={{ flexGrow: period.runMs }} />
            ) : null}
            {period.steerMs > 0 ? (
              <span className="run-mark" data-state={SegmentKind.Steering} style={{ flexGrow: period.steerMs }} />
            ) : null}
            {period.idleMs > 0 ? (
              <span className="run-mark" data-state={SegmentKind.Idle} style={{ flexGrow: period.idleMs }} />
            ) : null}
          </span>
          <ul className="run-split-key">
            <li>
              <span className="run-mark" data-state={SegmentKind.Run} aria-hidden="true" />
              {duration(period.runMs)} on its own
            </li>
            <li>
              <span className="run-mark" data-state={SegmentKind.Steering} aria-hidden="true" />
              {duration(period.steerMs)} of steering
            </li>
            <li>
              <span className="run-mark" data-state={SegmentKind.Idle} aria-hidden="true" />
              {duration(period.idleMs)} with no activity
            </li>
          </ul>
        </HoverSection>
        {top.length ? (
          <HoverSection label={runs.length > 3 ? 'The 3 longest runs' : runs.length === 1 ? 'The run' : 'The runs'}>
            <ol className="run-top">
              {top.map((phase) => (
                <li key={phase.id}>
                  <span className="run-top-name">{context.names.get(phase.id)}</span>
                  <span className="run-top-title">{promptLine(phase.stretches[0], context.texts)}</span>
                  <span className="run-top-duration">{duration(phase.clockMs)}</span>
                  <span
                    className="run-top-bar run-mark"
                    data-state={SegmentKind.Run}
                    aria-hidden="true"
                    style={{ '--share': topMs > 0 ? phase.clockMs / topMs : 0 } as CSSProperties}
                  />
                </li>
              ))}
            </ol>
          </HoverSection>
        ) : null}
      </>
    ),
    foot: PERIOD_FOOT,
  }
}

/** The attributes that make an element a trigger of the shared hover card for the phase or the period `subject`. Empty where hover cards do not render. */
const cardTrigger = (subject: string, context: RunContext): Record<string, string> =>
  context.cardId
    ? { ...hoverTrigger(context.cardId, false), 'data-subject': subject, 'data-card-placement': HoverPlacement.Below }
    : {}

const PLACEMENTS: ReadonlySet<string> = new Set(Object.values(HoverPlacement))

/**
 * The stat strip: measured times only, from the recorded times with no rule of thumb (Astra's "where the time went").
 * - Within sections: from each section's first prompt to its last event. Between sections: the rest of the wall time.
 * - The estimates of the time map (on its own, steering, no activity) are under the map head, with an "Estimate" label.
 */
function RunStats({ run }: { run: Run }) {
  const { summary } = run
  return (
    <dl className="trace-stats run-stats">
      <div>
        <dt>Wall time</dt>
        <dd>{duration(summary.wallMs)}</dd>
      </div>
      <div title="Measured: from the first prompt of each section to the last output of its agent, tools or subagents, summed over the sections.">
        <dt>Within sections</dt>
        <dd>{duration(summary.withinMs)}</dd>
      </div>
      <div title="Measured: the rest of the wall time. From the last output of a section to the first prompt of the next section, summed. The agent recorded no output in this time.">
        <dt>Between sections</dt>
        <dd>{duration(summary.betweenMs)}</dd>
      </div>
      <div>
        <dt>Sections</dt>
        <dd>{formatNumber(summary.sections)}</dd>
      </div>
      <div>
        <dt>Prompts</dt>
        <dd>{formatNumber(summary.prompts)}</dd>
      </div>
      <div>
        <dt>Tool calls</dt>
        <dd>{formatCompact(summary.toolCalls)}</dd>
      </div>
      <div data-alert={summary.errors > 0 || undefined}>
        <dt>Errors</dt>
        <dd>{formatNumber(summary.errors)}</dd>
      </div>
    </dl>
  )
}

/** The lead: the answer in words, and what a run is in this session. The split of the work is an estimate from the times. */
function RunLead({ run }: { run: Run }) {
  const { summary } = run
  if (summary.floorMs === null || summary.runs === 0) {
    return (
      <p className="run-lead">
        This session has no run: no stretch reached {RunLimit.RunFloorsMin[0]} minute of work with no prompt. The user
        sent {countOf(summary.prompts, 'prompt', 'prompts')}, and the agent worked for about{' '}
        <strong>{duration(summary.workMs)}</strong> in total.
      </p>
    )
  }
  const steering = summary.prompts - summary.runs
  return (
    <p className="run-lead">
      From the recorded times, the agent worked on its own for about <strong>{duration(summary.runMs)}</strong> in{' '}
      <strong>{countOf(summary.runs, 'run', 'runs')}</strong>: {percentText(summary.runMs, summary.workMs)} of its{' '}
      {duration(summary.workMs)} of work.{' '}
      {steering > 0 ? `The other ${countOf(steering, 'prompt is', 'prompts are')} steering between the runs. ` : ''}
      Here a run is {duration(summary.floorMs)} or more of work with no prompt from the user.
    </p>
  )
}

/** What the view could not read, so the reader knows which numbers are incomplete. */
function InputNotes({
  run,
  textsFailed,
  eventsFailed,
  crewMissing,
}: {
  run: Run
  textsFailed: boolean
  eventsFailed: boolean
  crewMissing: boolean
}) {
  const notes = [
    textsFailed ? 'The prompt and reply texts did not load. The times and the counts are complete.' : '',
    eventsFailed
      ? 'The session events did not load, so the commits, the compactions and the workflow runs are not counted.'
      : '',
    crewMissing
      ? 'The session tree does not list the subagents of these sections yet, so their time is not in the estimates.'
      : '',
    run.summary.untimed > 0
      ? `${countOf(run.summary.untimed, 'prompt has', 'prompts have')} no recorded time. Their sections start where the section before them ended.`
      : '',
  ].filter(Boolean)
  if (notes.length === 0) return null
  return (
    <ul className="run-notes" role="status">
      {notes.map((note) => (
        <li key={note}>
          <TriangleAlertIcon aria-hidden />
          {note}
        </li>
      ))}
    </ul>
  )
}

/**
 * The head of the time map: what it shows, the estimated split of the time, and the key.
 * - The strip itself is {@link MapDock}, a separate child of the story, so it can stay at the top while the cards scroll.
 */
function MapHead({ run }: { run: Run }) {
  const { summary } = run
  const headId = useId()
  return (
    <section className="run-map" aria-labelledby={headId}>
      <header className="run-map-head">
        <h3 id={headId}>Where the time went</h3>
        <p className="run-map-note">
          The session in time order. The width of a piece is its time. A wait of {RunLimit.PeriodGapMs / 60_000} minutes
          or more between two sections is cut out.
        </p>
      </header>
      <p className="run-estimate">
        <span
          className="run-estimate-label"
          title="The split comes from rules on the recorded times. No column of the data says run or steering. Open “How this view groups the session” for the rules."
        >
          Estimate
        </span>
        <span>
          <span className="run-mark" data-state={SegmentKind.Run} aria-hidden="true" />
          On its own <strong>{duration(summary.runMs)}</strong>
        </span>
        <span>
          <span className="run-mark" data-state={SegmentKind.Steering} aria-hidden="true" />
          Steering <strong>{duration(summary.steerMs)}</strong>
        </span>
        <span>
          <span className="run-mark" data-state={SegmentKind.Idle} aria-hidden="true" />
          No activity <strong>{duration(summary.idleMs)}</strong>
        </span>
      </p>
      <ul className="run-map-key" aria-label="What the pieces show">
        <li>
          <span className="run-mark" data-state={SegmentKind.Run} aria-hidden="true" />
          Run: the agent worked on its own
        </li>
        <li>
          <span className="run-mark" data-state={SegmentKind.Steering} aria-hidden="true" />
          Steering: prompts and short answers
        </li>
        <li>
          <span className="run-mark" data-state={SegmentKind.Idle} aria-hidden="true" />
          No activity
        </li>
        <li>
          <span className="run-mark" data-state={SegmentKind.Run} data-redirect="" aria-hidden="true" />
          A prompt probably redirected the work
        </li>
        <li>
          <span className="run-mark" data-state={SegmentKind.Run} data-errors="" aria-hidden="true" />
          Tool errors
        </li>
      </ul>
    </section>
  )
}

/**
 * The strip of the time map: one row for the session, in time order. It stays at the top of the page while the cards scroll (`run-sections.css` `.run-map-dock`).
 * - A run or a steering piece is a link that opens its card below and scrolls to it (`?section=`), and a trigger of the hover card. No activity is not a control.
 * - Hover or focus on a piece lights its card, and the reverse ({@link useLinkedHighlight}).
 */
function MapDock({ context, onReveal }: { context: RunContext; onReveal: (phase: Phase) => void }) {
  const { run } = context
  const phases = useMemo(
    () => new Map(run.periods.flatMap((period) => period.phases).map((phase) => [phase.id, phase])),
    [run],
  )
  return (
    <nav className="run-map-dock" aria-label="Sections of the session by time">
      <div className="run-map-dock-inner">
        <div className="run-map-strip">
          {run.periods.map((period) => (
            <div
              key={period.id}
              className="run-map-period"
              style={{ flexGrow: Math.max(1, period.runMs + period.steerMs + period.idleMs) }}
            >
              <div className="run-map-blocks">
                {period.segments.map((segment, index) => {
                  const phase = phases.get(segment.phaseId)
                  const style = { flexGrow: Math.max(1, segment.ms) }
                  if (segment.kind === SegmentKind.Idle || !phase)
                    return (
                      <span
                        key={index}
                        className="run-map-block run-mark"
                        data-state={SegmentKind.Idle}
                        style={style}
                        aria-hidden="true"
                      />
                    )
                  const stretch = phase.stretches.find((candidate) => candidate.n === segment.n) ?? phase.stretches[0]
                  return (
                    <Link
                      key={index}
                      className="run-map-block run-mark"
                      data-phase={phase.id}
                      data-state={segment.kind}
                      data-redirect={phase.redirect || undefined}
                      data-errors={phase.errors > 0 || undefined}
                      style={style}
                      to="/session/$id"
                      params={{ id: context.routeId }}
                      search={{ ...context.search, view: SessionView.Trace, section: phase.firstTurn }}
                      replace
                      resetScroll={false}
                      onClick={() => onReveal(phase)}
                      aria-label={`${context.names.get(phase.id)}, ${duration(phase.clockMs)}: ${promptLine(stretch, context.texts, NAME_TEXT_MAX)}`}
                      {...cardTrigger(phase.id, context)}
                    >
                      {phase.kind === PhaseKind.Run ? (
                        <span className="run-map-number" aria-hidden="true">
                          {formatNumber(phase.run)}
                        </span>
                      ) : null}
                    </Link>
                  )
                })}
              </div>
              <Link
                className="run-map-label"
                to="/session/$id"
                params={{ id: context.routeId }}
                search={{
                  ...context.search,
                  ...(period.phases[0]?.promptUid ? { part: period.phases[0].promptUid } : { n: period.n }),
                }}
                aria-label={`Period ${formatNumber(period.index)}, ${duration(period.endMs - period.startMs)}: open the transcript at its first prompt`}
                {...cardTrigger(period.id, context)}
              >
                <span className="run-map-label-word">Period </span>
                <span className="run-map-label-number">{formatNumber(period.index)}</span>
                <span className="run-map-label-time">{duration(period.endMs - period.startMs)}</span>
              </Link>
            </div>
          ))}
        </div>
      </div>
    </nav>
  )
}

/** The subagents and the Workflow runs of a phase as a stack of icons that overlap a little, each in the color of its agent type, then the count in words. */
function CrewStack({ phase }: { phase: Phase }) {
  if (phase.subagents + phase.workflows === 0) return null
  return (
    <span className="run-crew-stack">
      {phase.crew.length ? (
        <span className="run-crew-icons" aria-hidden="true">
          {phase.crew.slice(0, CREW_ICONS_MAX).map((member) => {
            const Icon = member.workflow ? WorkflowIcon : BotIcon
            return (
              <span key={member.id} style={{ '--c': crewColor(member) } as CSSProperties}>
                <Icon />
              </span>
            )
          })}
        </span>
      ) : null}
      {crewText(phase)}
    </span>
  )
}

/** The key numbers of a phase on one line, under its head: also the whole summary of a closed card. Zero counts drop out. */
function SummaryFacts({ phase, run }: { phase: Phase; run: Run }) {
  const { summary } = run
  const facts: { text: string; tone?: 'error'; tip?: string }[] = [
    {
      text: `${offsetText(phase.offsetMs)} (${percentText(phase.offsetMs, summary.wallMs)})`,
      tip: 'Where the section starts: the time from the first prompt of the session, and its share of the wall time.',
    },
    {
      text: `${percentText(phase.clockMs, summary.wallMs)} of the session`,
      tip: 'The measured duration of the section as a share of the wall time.',
    },
  ]
  if (phase.kind === PhaseKind.Steering) facts.push({ text: countOf(phase.stretches.length, 'prompt', 'prompts') })
  if (phase.toolCalls > 0) facts.push({ text: countOf(phase.toolCalls, 'tool call', 'tool calls') })
  if (phase.errors > 0) facts.push({ text: countOf(phase.errors, 'error', 'errors'), tone: 'error' })
  if (phase.fileCount > 0) facts.push({ text: `${countOf(phase.fileCount, 'file', 'files')} changed` })
  if (phase.freshTokens > 0) facts.push({ text: `${formatCompact(phase.freshTokens)} fresh tokens` })
  if (phase.commits > 0) facts.push({ text: countOf(phase.commits, 'commit', 'commits') })
  return (
    <span className="run-facts">
      {phase.id === summary.longestId ? (
        <span className="trace-flag" title="The run with the longest measured duration in this session.">
          Longest run
        </span>
      ) : null}
      {phase.redirect ? (
        <span
          className="run-redirect"
          title="From the times alone: the prompt came at most 10 seconds after the agent's last output, so the user probably wrote it while the agent worked."
        >
          Probably redirected
        </span>
      ) : null}
      {facts.map((fact) => (
        <span key={fact.text} data-tone={fact.tone} {...(fact.tip ? { title: fact.tip } : {})}>
          {fact.text}
        </span>
      ))}
      <CrewStack phase={phase} />
    </span>
  )
}

/**
 * A text preview in a card: Markdown, cut to a few lines with a fade, and a "Show more" toggle when it is long.
 * - The query returns at most 1,000 characters of a prompt or a reply. The card's "Open in transcript" link has the whole text.
 */
function Preview({ text, breaks = false, lines }: { text: string; breaks?: boolean; lines: number }) {
  const [whole, setWhole] = useState(false)
  const long = text.length > CLAMP_FROM_CHARS || text.split('\n').length > lines
  return (
    <div className="run-preview">
      <div
        className="run-preview-text"
        data-clamp={long && !whole ? '' : undefined}
        style={{ '--lines': lines } as CSSProperties}
      >
        <Markdown text={text} breaks={breaks} readOnly />
      </div>
      {long ? (
        <button type="button" className="run-preview-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {whole ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  )
}

/** The failed calls of a phase: each opens the step inspector at that call, in this section's failed steps. */
function FailureList({ phase, context }: { phase: Phase; context: RunContext }) {
  if (phase.failures.length === 0) return null
  const more = phase.errors - phase.failures.length
  return (
    <ul className="run-failures">
      {phase.failures.map((failure: SectionFailure) => (
        <li key={failure.uid}>
          <Link
            to="/session/$id"
            params={{ id: context.routeId }}
            search={{
              ...context.search,
              view: SessionView.Trace,
              trace: SessionTrace.Steps,
              section: phase.firstTurn,
              only: StepFilter.Failed,
              step: failure.uid,
            }}
            title={[failure.tool, failure.label].filter(Boolean).join('\n')}
          >
            <span className="run-failure-tool">{failure.tool.split('__').at(-1) || 'Tool call'}</span>
            {failure.label ? <code className="run-failure-label">{failure.label}</code> : null}
            {failure.exitCode !== null && failure.exitCode !== 0 ? (
              <span className="run-failure-code">Exit {failure.exitCode}</span>
            ) : null}
            <span className="run-failure-action">Inspect</span>
          </Link>
        </li>
      ))}
      {more > 0 ? (
        <li className="hc-more">And {countOf(more, 'more failed call', 'more failed calls')} in the failed steps</li>
      ) : null}
    </ul>
  )
}

/** The prompts of a steering phase: the time, the prompt on up to 2 lines, and a link to it in the transcript. */
function PromptList({ phase, context }: { phase: Phase; context: RunContext }) {
  const [all, setAll] = useState(false)
  const shown = all ? phase.stretches : phase.stretches.slice(0, PROMPTS_SHOWN)
  const hidden = phase.stretches.length - shown.length
  return (
    <>
      <ol className="run-prompts">
        {shown.map((stretch) => {
          const reply = context.texts?.get(stretch.turn.turn)?.reply
          return (
            <li key={stretch.id}>
              <Link
                to="/session/$id"
                params={{ id: context.routeId }}
                search={{
                  ...context.search,
                  ...(stretch.turn.prompt_uid ? { part: stretch.turn.prompt_uid } : { n: stretch.n }),
                }}
              >
                <time dateTime={stretch.startTs}>{stretch.startMs > 0 ? clock.format(stretch.startMs) : ''}</time>
                <span className="run-prompt-text">{promptLine(stretch, context.texts)}</span>
                {reply ? <span className="run-prompt-reply">{plainExcerpt(reply, LINE_TEXT_MAX)}</span> : null}
              </Link>
            </li>
          )
        })}
      </ol>
      {hidden > 0 ? (
        <button type="button" className="run-preview-more" onClick={() => setAll(true)}>
          Show all {formatNumber(phase.stretches.length)} prompts
        </button>
      ) : null}
    </>
  )
}

/** The facts of a phase as a list of labelled values, in the side column of an open card. */
function SectionFacts({ phase, context }: { phase: Phase; context: RunContext }) {
  const { summary } = context.run
  const isRun = phase.kind === PhaseKind.Run
  const paused = phase.stretches.reduce((sum, stretch) => sum + stretch.pausedMs, 0)
  const notes = [
    phase.thinking > 0 ? countOf(phase.thinking, 'thinking step', 'thinking steps') : '',
    phase.commits > 0 ? countOf(phase.commits, 'commit', 'commits') : '',
    phase.compactions > 0 ? countOf(phase.compactions, 'compaction', 'compactions') : '',
  ].filter(Boolean)
  return (
    <dl className="run-card-facts">
      <div>
        <dt>Started</dt>
        <dd>
          {offsetText(phase.offsetMs)}{' '}
          <span className="run-dim">({percentText(phase.offsetMs, summary.wallMs)} of the session)</span>
          <span className="run-dim run-block">{formatTime(phase.startTs)}</span>
        </dd>
      </div>
      <div>
        <dt>Duration</dt>
        <dd>
          {duration(phase.clockMs)}{' '}
          <span className="run-dim">({percentText(phase.clockMs, summary.wallMs)} of the session)</span>
          <span className="run-dim run-block">
            Measured from the first prompt to the last output of the agent, a tool or a subagent
          </span>
        </dd>
      </div>
      <div
        title={
          isRun
            ? 'Estimate: the time between the parts of the run, with the time of its subagents, without silent waits.'
            : 'Estimate: the work of the agent between the prompts, without the time to read and type.'
        }
      >
        <dt>{isRun ? 'Work on its own' : 'Agent work'}</dt>
        <dd>
          {duration(phase.workMs)}{' '}
          <span className="run-dim">
            (estimate{isRun ? `, ${percentText(phase.workMs, summary.workMs)} of all work` : ''})
          </span>
          {paused > 0 ? <span className="run-dim run-block">Silent for {duration(paused)}</span> : null}
        </dd>
      </div>
      {phase.kind === PhaseKind.Steering ? (
        <div>
          <dt>Prompts</dt>
          <dd>
            {formatNumber(phase.stretches.length)}
            {phase.idleMs > 0 ? (
              <span className="run-dim run-block">No activity for {duration(phase.idleMs)} between them</span>
            ) : null}
          </dd>
        </div>
      ) : null}
      <div>
        <dt>Tool calls</dt>
        <dd>
          {phase.toolCalls > 0 ? (
            <>
              {formatNumber(phase.toolCalls)}
              <ToolMix phase={phase} />
              {phase.tools.length ? (
                <span className="run-tools">
                  {phase.tools.map((tool) => (
                    <span key={tool.name} title={tool.name}>
                      <code>{tool.name.split('__').at(-1)}</code> {formatNumber(tool.uses)}
                    </span>
                  ))}
                </span>
              ) : null}
            </>
          ) : (
            'None'
          )}
        </dd>
      </div>
      <div data-alert={phase.errors > 0 || undefined}>
        <dt>Errors</dt>
        <dd>
          {formatNumber(phase.errors)}
          <FailureList phase={phase} context={context} />
        </dd>
      </div>
      {phase.subagents + phase.workflows > 0 ? (
        <div>
          <dt>Agents</dt>
          <dd>
            {crewText(phase)}
            <CrewList phase={phase} limit={4} />
          </dd>
        </div>
      ) : null}
      {phase.freshTokens > 0 ? (
        <div title="Input, cache writes and output of the model requests that ended in this section. Cache reads are not counted.">
          <dt>Fresh tokens</dt>
          <dd>{formatCompact(phase.freshTokens)}</dd>
        </div>
      ) : null}
      {phase.fileCount > 0 ? (
        <div>
          <dt>Files changed</dt>
          <dd>
            {formatNumber(phase.fileCount)}
            <ul className="run-files">
              {phase.files.map((file) => (
                <li key={file.path} title={file.path}>
                  <code>{file.path.split('/').at(-1)}</code>{' '}
                  <span className="run-dim">{countOf(file.edits, 'edit', 'edits')}</span>
                </li>
              ))}
            </ul>
          </dd>
        </div>
      ) : null}
      {notes.length ? (
        <div>
          <dt>Also</dt>
          <dd>{notes.join(', ')}</dd>
        </div>
      ) : null}
      {phase.models.length ? (
        <div>
          <dt>{phase.models.length === 1 ? 'Model' : 'Models'}</dt>
          <dd>{phase.models.join(', ')}</dd>
        </div>
      ) : null}
    </dl>
  )
}

/**
 * One section as a collapsible event card: a run (blue, strong) or the steering between two runs (amber, quiet).
 * - Closed: the head line (kind, the prompt as the title, the measured duration on a bar, the time of day) and one line of key numbers.
 * - Open: what was asked and what came of it (Astra's request and reply previews), or every prompt of the steering, with the facts in a side column, and the actions: the transcript, every step of the section, the failed steps.
 * - The head stays visible while the body of an open card scrolls by (`run-sections.css`).
 */
function SectionCard({
  phase,
  context,
  open,
  onToggle,
}: {
  phase: Phase
  context: RunContext
  open: boolean
  onToggle: (phase: Phase, open: boolean) => void
}) {
  const look = KIND_LOOK[phase.kind]
  const isRun = phase.kind === PhaseKind.Run
  const { summary } = context.run
  const first = phase.stretches[0]
  const texts = first ? context.texts?.get(first.turn.turn) : undefined
  const reply = isRun ? texts?.reply : context.texts?.get((phase.stretches.at(-1) as Stretch).turn.turn)?.reply
  const share = summary.longestMs > 0 ? Math.min(1, phase.clockMs / summary.longestMs) : 0
  const title = promptLine(first, context.texts)
  const name = context.names.get(phase.id) ?? look.label
  const stepSearch = { ...context.search, view: SessionView.Trace, trace: SessionTrace.Steps, section: phase.firstTurn }
  return (
    <article
      id={cardDomId(phase)}
      className="event run-card"
      data-kind={phase.kind}
      data-phase={phase.id}
      aria-label={name}
      {...(isRun ? { 'data-strong': '' } : {})}
    >
      <details open={open} onToggle={(event) => onToggle(phase, event.currentTarget.open)}>
        <summary className="run-card-head">
          <span className="run-card-head-inner">
            <span className="run-card-line">
              <ChevronRightIcon aria-hidden className="event-chevron" />
              <look.icon aria-hidden className="event-icon" />
              <span className="run-step-kind" title={look.tip}>
                <span className="event-label">
                  {look.label}
                  {isRun ? <span className="run-step-number"> {formatNumber(phase.run)}</span> : null}
                </span>
              </span>
              <span
                className="run-step-title"
                data-pending={context.texts === null || undefined}
                {...(context.texts ? { title } : {})}
              >
                {title}
              </span>
              <span className="run-step-meter">
                <span
                  className="run-step-bar run-mark"
                  data-state={phase.kind}
                  aria-hidden="true"
                  style={{ '--share': share } as CSSProperties}
                />
                <span
                  className="run-step-duration"
                  title="Measured: from the first prompt of the section to the last output of its agent, tools or subagents."
                >
                  {duration(phase.clockMs)}
                </span>
              </span>
              <time className="event-time" dateTime={phase.startTs} title={formatTime(phase.startTs)}>
                {phase.startMs > 0 ? clock.format(phase.startMs) : ''}
              </time>
            </span>
            <SummaryFacts phase={phase} run={context.run} />
          </span>
        </summary>
        {open ? (
          <div className="run-card-body">
            <div className="run-card-grid">
              <div className="run-card-story">
                {isRun ? (
                  <section className="run-card-part">
                    <h4>Request</h4>
                    {texts?.prompt ? (
                      <Preview text={texts.prompt} breaks lines={8} />
                    ) : (
                      <p className="run-dim">{promptLine(first, context.texts)}</p>
                    )}
                  </section>
                ) : (
                  <section className="run-card-part">
                    <h4>
                      {phase.stretches.length === 1 ? 'The prompt' : `${formatNumber(phase.stretches.length)} prompts`}
                    </h4>
                    <PromptList phase={phase} context={context} />
                  </section>
                )}
                {reply ? (
                  <section className="run-card-part">
                    <h4>{isRun ? 'What came of it' : 'The last reply'}</h4>
                    <Preview text={reply} lines={6} />
                  </section>
                ) : null}
                {isRun && phase.redirect ? <p className="run-dim">{arrival(phase)}</p> : null}
              </div>
              <SectionFacts phase={phase} context={context} />
            </div>
            <div className="run-card-actions">
              <Link
                className="run-action"
                to="/session/$id"
                params={{ id: context.routeId }}
                search={{ ...context.search, ...(phase.promptUid ? { part: phase.promptUid } : { n: phase.n }) }}
              >
                Open in transcript <ArrowUpRightIcon aria-hidden />
              </Link>
              <Link className="run-action" to="/session/$id" params={{ id: context.routeId }} search={stepSearch}>
                <ListTreeIcon aria-hidden /> Every step of this section
              </Link>
              {phase.errors > 0 ? (
                <Link
                  className="run-action"
                  data-tone="error"
                  to="/session/$id"
                  params={{ id: context.routeId }}
                  search={{ ...stepSearch, only: StepFilter.Failed }}
                >
                  <TriangleAlertIcon aria-hidden /> Failed steps ({formatNumber(phase.errors)})
                </Link>
              ) : null}
            </div>
          </div>
        ) : null}
      </details>
    </article>
  )
}

/**
 * One period: its head (the time range and the agent's time on its own), then its sections in time order.
 * - The head stays visible under the strip of the time map while the period scrolls by.
 * - A line of no activity stands before a section that started after {@link RunLimit.IdleMs} or more with no part.
 */
function Period({
  period,
  context,
  openIds,
  onToggle,
}: {
  period: RunPeriod
  context: RunContext
  openIds: ReadonlySet<string>
  onToggle: (phase: Phase, open: boolean) => void
}) {
  const headId = `run-period-${period.index}`
  return (
    <section className="run-period" aria-labelledby={headId}>
      {period.waitBeforeMs !== null ? (
        <p className="run-gap">
          <MoonIcon aria-hidden />
          No activity for {duration(period.waitBeforeMs)}
        </p>
      ) : null}
      <header className="run-period-head">
        <div className="run-period-bar">
          <h3 id={headId}>
            <Link
              to="/session/$id"
              params={{ id: context.routeId }}
              search={{
                ...context.search,
                ...(period.phases[0]?.promptUid ? { part: period.phases[0].promptUid } : { n: period.n }),
              }}
              {...cardTrigger(period.id, context)}
            >
              Period {formatNumber(period.index)}
            </Link>
          </h3>
          <p className="run-period-range">
            <time dateTime={period.startTs}>{formatTime(period.startTs)}</time> to{' '}
            <time dateTime={period.endTs}>{periodEnd(period)}</time>
          </p>
          <p className="run-period-share">
            {countOf(period.phases.length, 'section', 'sections')} in{' '}
            <strong>{duration(period.endMs - period.startMs)}</strong>
          </p>
        </div>
      </header>
      <ol className="run-phases">
        {period.phases.map((phase) => (
          <li key={phase.id}>
            {phase.idleBeforeMs > 0 ? (
              <p className="run-wait">
                <HourglassIcon aria-hidden />
                No activity for {duration(phase.idleBeforeMs)}
              </p>
            ) : null}
            <SectionCard phase={phase} context={context} open={openIds.has(phase.id)} onToggle={onToggle} />
          </li>
        ))}
      </ol>
    </section>
  )
}

/**
 * Lights every element of one section at once: its time map piece and its card (`data-hot`), while the pointer or the focus is on one of them.
 * - One listener on the story for each kind of event (delegation). No React state: a hover never renders the cards again.
 */
function useLinkedHighlight() {
  const ref = useRef<HTMLDivElement>(null)
  const hot = useRef<string | null>(null)
  const light = useCallback((id: string | null) => {
    const root = ref.current
    if (!root || hot.current === id) return
    if (hot.current)
      for (const element of root.querySelectorAll(`[data-phase="${CSS.escape(hot.current)}"]`))
        element.removeAttribute('data-hot')
    hot.current = id
    if (id)
      for (const element of root.querySelectorAll(`[data-phase="${CSS.escape(id)}"]`))
        element.setAttribute('data-hot', '')
  }, [])
  const fromEvent = useCallback(
    (event: PointerEvent | FocusEvent) =>
      light((event.target as Element).closest?.('[data-phase]')?.getAttribute('data-phase') ?? null),
    [light],
  )
  const handlers = {
    onPointerOver: fromEvent,
    onPointerLeave: () => light(null),
    onFocus: fromEvent,
    onBlur: (event: FocusEvent) => {
      if (!ref.current?.contains(event.relatedTarget as Node | null)) light(null)
    },
  }
  return { ref, handlers }
}

/** The data of the run trace of one node: the turns, the events and the texts, grouped into periods and phases. The overview and the steps view share it (react-query caches the queries). */
export function useRunModel(nodeId: string, nodes: readonly TreeNode[]) {
  const turnParams = useMemo(() => ({ node: nodeId, texts: 0 }), [nodeId])
  const textParams = useMemo(() => ({ node: nodeId, texts: 1 }), [nodeId])
  const eventParams = useMemo(() => ({ node: nodeId }), [nodeId])
  const turnsQuery = useSavedQuery(TimelineQuery.Turns, { params: turnParams })
  const eventsQuery = useSavedQuery(TimelineQuery.Events, { params: eventParams })
  const textsQuery = useSavedQuery(TimelineQuery.Turns, { params: textParams, staleTime: Infinity })
  const turnRows = turnsQuery.isPlaceholderData ? undefined : turnsQuery.data?.rows
  const eventRows = eventsQuery.isPlaceholderData ? undefined : eventsQuery.data?.rows
  const textRows = textsQuery.isPlaceholderData ? undefined : textsQuery.data?.rows
  const turns = useMemo(() => (turnRows ? parseRows(turnRows, sectionTurnSchema) : null), [turnRows])
  const run = useMemo(
    () => (turns ? buildRun(turns, parseRows(eventRows ?? [], eventRowSchema), nodes) : null),
    [turns, eventRows, nodes],
  )
  /** Null while the texts load. An empty map after a failed load: the cards then say that a prompt has no text. */
  const texts = useMemo<ReadonlyMap<number, TurnText> | null>(() => {
    if (textRows)
      return new Map(
        parseRows(textRows, sectionTurnSchema).map((row) => [row.turn, { prompt: row.prompt, reply: row.reply }]),
      )
    return textsQuery.isError ? new Map() : null
  }, [textRows, textsQuery.isError])
  /** True when the turns started subagents but the session tree gave none of them: the tree has not loaded, or it does not list them. */
  const crewMissing = useMemo(() => {
    const phases = run?.periods.flatMap((period) => period.phases) ?? []
    return phases.some((phase) => phase.subagents > 0) && !phases.some((phase) => phase.crew.length > 0)
  }, [run])
  return { run, texts, turnsQuery, eventsQuery, textsQuery, crewMissing }
}

/**
 * A read of the run trace that failed: what did not load, a "Try again" button, and other ways on (`children`).
 * - The overview and the steps view share it. `session_turns` is the largest read of the trace, so a memory limit of the server can stop it while the steps still load.
 */
export function TraceFailure({
  message,
  retrying,
  onRetry,
  children,
}: {
  message: string
  retrying: boolean
  onRetry: () => void
  children?: ReactNode
}) {
  return (
    <div className="run-load-failure" role="alert">
      <p>
        <TriangleAlertIcon aria-hidden />
        {message}
      </p>
      <div className="run-load-failure-actions">
        <button type="button" className="run-action" disabled={retrying} onClick={onRetry}>
          <RotateCwIcon aria-hidden /> {retrying ? 'Trying again…' : 'Try again'}
        </button>
        {children}
      </div>
    </div>
  )
}

/** True with a reduced-motion preference: a reveal then jumps with no smooth scroll. */
const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The run trace of one session node as an overview: the section list is the first view (decision of the combined explorer, 2026-11-19).
 * - The stat strip shows measured times. The time map and its split (on its own, steering, no activity) are estimates from rules on the times ({@link buildRun}), and say so.
 * - The strip of the time map stays at the top. Its pieces select a section: the card opens and the page scrolls to it. A card's actions open the transcript, every step of the section, or its failed steps.
 * - `?section=` holds the last section that the reader opened or selected, so a link opens the same card (`search.ts`).
 * - The structure comes from `session_turns` with no texts (fast). The prompts and the replies come from the same query with `texts=1`: the cards show first and their titles fill in.
 * - `nodes` is the session tree. It gives the subagents of each run and their time. The view also renders before the tree has loaded, and says so.
 * <agent>
 * - One shared {@link HoverCard} serves the time map: `onInterest` reads `data-subject` (a phase id `r…` or `g…`, or a period id `p…`) from the trigger.
 * - The cards use `data-phase` with the phase id, and so do the map pieces: {@link useLinkedHighlight} lights both.
 * - The reader's timeline rail (`reader/Timeline.tsx`) reads the same `session_turns` rows. A change to the grouping is a change to `run-sections-model.ts` only.
 * </agent>
 */
export function RunSections({
  nodeId,
  routeId,
  defaultNode,
  nodes,
}: {
  nodeId: string
  routeId: string
  defaultNode: string
  nodes: readonly TreeNode[]
}) {
  const { run, texts, turnsQuery, eventsQuery, textsQuery, crewMissing } = useRunModel(nodeId, nodes)
  const { section } = sessionRoute.useSearch()
  const navigate = sessionRoute.useNavigate()
  const names = useMemo(() => (run ? phaseNames(run) : new Map<string, string>()), [run])
  /** Hover cards render for a fine pointer that can hover, in a browser with interest invokers. Elsewhere a tap on a piece selects its section. */
  const cards =
    useHoverCards() && typeof HTMLAnchorElement !== 'undefined' && 'interestForElement' in HTMLAnchorElement.prototype
  const cardId = `run-card-${useId().replace(/[^\w-]/g, '')}`
  const [shown, setShown] = useState<{ id: string; placement: HoverPlacement } | null>(null)
  const onInterest = useCallback((source: HTMLElement) => {
    const id = source.dataset.subject
    const placement = source.dataset.cardPlacement
    if (id)
      flushSync(() =>
        setShown({
          id,
          placement: placement && PLACEMENTS.has(placement) ? (placement as HoverPlacement) : HoverPlacement.Below,
        }),
      )
  }, [])
  const { ref, handlers } = useLinkedHighlight()
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  /** The section whose URL change came from this view's own action (a toggle or a map click): the section effect then does not scroll again. */
  const handled = useRef<number | null>(null)
  /** The token of the last reveal. A newer reveal cancels the focus and the flash of an older one (modern-web-guidance "scroll-completion-effects"). */
  const revealToken = useRef(0)
  const search = nodeSearch(nodeId, defaultNode)

  const reveal = useCallback(async (phase: Phase) => {
    setOpenIds((previous) => (previous.has(phase.id) ? previous : new Set(previous).add(phase.id)))
    const token = ++revealToken.current
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const card = document.getElementById(cardDomId(phase))
    if (!card || token !== revealToken.current) return
    await card.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'instant' : 'smooth' })
    if (token !== revealToken.current) return
    card.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
    card.setAttribute('data-flash', '')
    card.addEventListener('animationend', () => card.removeAttribute('data-flash'), { once: true })
  }, [])

  const onMapReveal = useCallback(
    (phase: Phase) => {
      if (section !== phase.firstTurn) handled.current = phase.firstTurn
      void reveal(phase)
    },
    [reveal, section],
  )

  /** The run of the last render, for the section effect: a new run object (the tree loaded) must not scroll to the section again. */
  const runRef = useRef(run)
  useEffect(() => {
    runRef.current = run
  })
  /** A section in the URL that this view did not write (a link, Back, Forward): open its card and scroll to it. */
  const targetId = run && section ? phaseAtTurn(run, section)?.id : undefined
  useEffect(() => {
    const target = runRef.current && section ? phaseAtTurn(runRef.current, section) : null
    if (!target || section === undefined) return
    if (handled.current === section) {
      handled.current = null
      return
    }
    void reveal(target)
  }, [targetId, section, reveal])

  /** The browser opened or closed a card (a click on its head, or Find in page). The URL keeps the last section that the reader opened. */
  const onToggle = useCallback(
    (phase: Phase, open: boolean) => {
      if (openIds.has(phase.id) === open) return
      setOpenIds((previous) => {
        const next = new Set(previous)
        if (open) next.add(phase.id)
        else next.delete(phase.id)
        return next
      })
      const nextSection = open ? phase.firstTurn : section === phase.firstTurn ? undefined : section
      if (nextSection === section) return
      handled.current = nextSection ?? null
      void navigate({
        search: (previous) => ({ ...previous, section: nextSection }),
        replace: true,
        resetScroll: false,
      })
    },
    [navigate, openIds, section],
  )

  if (turnsQuery.error) {
    return (
      <TraceFailure
        message={`The sections of the run trace did not load. ${turnsQuery.error.message}`}
        retrying={turnsQuery.isFetching}
        onRetry={() => void turnsQuery.refetch()}
      >
        <Link
          className="run-action"
          to="/session/$id"
          params={{ id: routeId }}
          search={{ ...search, view: SessionView.Trace, trace: SessionTrace.Steps }}
        >
          <ListTreeIcon aria-hidden /> Show every step
        </Link>
      </TraceFailure>
    )
  }
  if (!run) return <p role="status">Loading the run trace…</p>
  if (run.periods.length === 0) return <p>This session has no turn.</p>
  const phases = run.periods.flatMap((period) => period.phases)
  const context: RunContext = { run, names, texts, routeId, search, cardId: cards ? cardId : null }
  const period = run.periods.find((candidate) => candidate.id === shown?.id)
  const hovered = phases.find((candidate) => candidate.id === shown?.id) ?? phases[0]
  const card = period ? periodCard(period, context) : hovered ? phaseCard(hovered, context) : null
  const floor = run.summary.floorMs
  const allOpen = openIds.size >= phases.length
  return (
    <div className="run-story" ref={ref} {...handlers}>
      <RunStats run={run} />
      <RunLead run={run} />
      <InputNotes
        run={run}
        textsFailed={textsQuery.isError}
        eventsFailed={eventsQuery.isError}
        crewMissing={crewMissing}
      />
      <MapHead run={run} />
      <MapDock context={context} onReveal={onMapReveal} />
      <details className="disclose run-rules">
        <summary>How this view groups the session</summary>
        <ul>
          <li>
            <strong>Section</strong>: a run, or the steering between two runs. A card's duration is measured: from its
            first prompt to the last recorded output of the agent, a tool or a subagent. A text from outside the agent
            after that, such as a compaction notice, is time between sections.
          </li>
          <li>
            <strong>Stretch</strong>: from one prompt of the user to the next. In a stretch the agent and its subagents
            work with no new instruction.
          </li>
          <li>
            <strong>Run</strong> (estimate): a stretch with{' '}
            {floor === null ? 'enough' : `${duration(floor)} or more of`} work. The view starts at{' '}
            {RunLimit.RunFloorMs / 60_000} minutes. It raises that floor when a session has more than {RunLimit.MaxRuns}{' '}
            runs, and it lowers the floor when the runs hold less than half of the work.
          </li>
          <li>
            <strong>Steering</strong> (estimate): every prompt between two runs, with the short answers of the agent, as
            one section. A wait of less than {RunLimit.IdleMs / 60_000} minutes is part of it: the user reads and types.
          </li>
          <li>
            <strong>Work</strong> (estimate): the time between the parts of a stretch. When subagents ran for longer
            than the main agent was active, their time counts. A silent gap of 5 minutes or more that no subagent
            explains is not work. The record gives the length of such a silence but not its place, so the map draws it
            after the work of its section.
          </li>
          <li>
            <strong>Probably redirected</strong> (estimate): the prompt of a run came at most{' '}
            {RunLimit.SteerGapMs / 1000} seconds after the agent's last output. The user probably wrote it while the
            agent worked. Timing alone cannot show what the user meant.
          </li>
          <li>
            <strong>Period</strong>: sections with less than {RunLimit.PeriodGapMs / 60_000} minutes of no activity
            between them.
          </li>
        </ul>
      </details>
      <div className="run-list-head">
        <p>
          {countOf(phases.length, 'section', 'sections')} in {countOf(run.periods.length, 'period', 'periods')}
        </p>
        <button
          type="button"
          className="run-action"
          onClick={() => setOpenIds(allOpen ? new Set() : new Set(phases.map((phase) => phase.id)))}
        >
          {allOpen ? 'Close all sections' : 'Open all sections'}
        </button>
      </div>
      {run.periods.map((entry) => (
        <Period key={entry.id} period={entry} context={context} openIds={openIds} onToggle={onToggle} />
      ))}
      {cards && card ? (
        <HoverCard
          id={cardId}
          placement={shown?.placement ?? HoverPlacement.Below}
          size={HoverCardSize.Wide}
          title={card.title}
          icon={card.icon}
          chips={card.chips}
          meta={card.meta}
          stats={card.stats}
          body={card.body}
          onInterest={onInterest}
          foot={card.foot}
        />
      ) : null}
    </div>
  )
}
