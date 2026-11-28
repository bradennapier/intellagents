/** @packageDocumentation Groups the turns of a session for the run trace: the long runs where the agent and its subagents worked with no prompt from the user, and the steering between them. */
import { z } from 'zod'
import { oneLine, parseTime } from '../../data/format'
import { type EventRow, EventKind, turnRowSchema } from './reader/timeline-model'
import { isWorkflow, nodeName, spawnMap, type TreeNode, typeKey } from './tree-model'

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const strings = z
  .array(z.string())
  .nullish()
  .transform((values) => values ?? [])
const counts = z
  .array(z.coerce.number())
  .nullish()
  .transform((values) => values ?? [])
const maybes = z
  .array(z.union([z.null(), z.coerce.number()]))
  .nullish()
  .transform((values) => values ?? [])

/**
 * One row of `queries/session_turns.sql` with the columns that only the run trace reads.
 * - The reader's timeline rail parses the same rows with {@link turnRowSchema} and drops these columns.
 * - Each column is empty on a server whose query is older, so the cards show less, never wrong facts.
 */
export const sectionTurnSchema = turnRowSchema.extend({
  /**
   * The time of the turn's last part from the agent or a tool: where the measured work of the turn ends.
   * - Texts from outside the agent after it (a `/compact` command, a compaction summary, hook feedback) are waiting before the next prompt, not work of this turn.
   * - Empty on an older server: the turn then ends at `last_ts`.
   */
  work_end_ts: text,
  /** The `part_uid` of the prompt, else of the turn's first part: a link target that does not move when parts are added (`?part=`). */
  prompt_uid: text,
  /** The first model of an assistant part in the turn. */
  model: text,
  /** At most 4 tool names of the turn, most calls first, with their counts in {@link SectionTurn.tool_uses}. */
  tools: strings,
  tool_uses: counts,
  /** At most 5 failed tool calls of the turn, in part order: the `part_uid` of each call, with its tool, its command or file, and its exit code at the same index. */
  failed_uids: strings,
  failed_tools: strings,
  failed_labels: strings,
  failed_codes: maybes,
})
export type SectionTurn = z.infer<typeof sectionTurnSchema>

/**
 * The limits that decide what is a run, what is steering, and where a period ends.
 * <agent>
 * - These are rules of thumb on times, not facts in the data: no column says "run" or "steering". Keep the wording in the view honest and say the floor that the view chose.
 * - `run-sections-model.test.ts` pins each limit at its edge.
 * </agent>
 */
export const RunLimit = {
  /**
   * The floors that the view can choose, in minutes: a stretch with at least the chosen floor of work is a run ({@link pickRunFloor}).
   * - Round numbers, so the rule reads in one sentence: "a run is 10 minutes or more of work with no prompt".
   */
  RunFloorsMin: [1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60, 90, 120],
  /** The floor that the view tries first: 5 minutes with no prompt is real work on the agent's own. */
  RunFloorMs: 5 * 60_000,
  /** The runs must hold at least this share of the work. With less, the view lowers the floor: most of the work is then in shorter stretches. */
  RunShare: 0.5,
  /** The view never raises the floor to one that leaves fewer runs than this. */
  MinRuns: 3,
  /**
   * With more runs than this, the view raises the floor, so a long session reads as a few chapters, not as one line for each prompt.
   * - A goal, not a limit: {@link RunLimit.RunShare} stops the raise. A session of 163 prompts keeps 14 runs of 10 minutes or more (53 % of its work), not 8 runs of 15 minutes (38 %).
   */
  MaxRuns: 12,
  /**
   * A prompt that comes at most 10 s after the agent's last part came while the agent worked.
   * - A person cannot read a reply and type a new prompt in 10 s, so the user redirected the work that ran.
   */
  SteerGapMs: 10_000,
  /** A wait of 30 min or more between two stretches ends a period: the user left and came back. */
  PeriodGapMs: 30 * 60_000,
  /** A wait of 2 min or more is no activity. A shorter wait is the time to read and type: it is part of the steering. */
  IdleMs: 2 * 60_000,
} as const

/** What a phase is. `run-sections.css` gives each kind its color and its fill through `data-kind`. */
export const PhaseKind = {
  /** One stretch that reached the floor: the agent and its subagents worked with no prompt from the user. */
  Run: 'run',
  /** Every stretch between two runs, as one section: the user and the agent went back and forth. */
  Steering: 'steering',
} as const
export type PhaseKind = (typeof PhaseKind)[keyof typeof PhaseKind]

/** What a piece of the time map shows. */
export const SegmentKind = {
  /** A run: solid. */
  Run: 'run',
  /** Steering: prompts, short answers, and the time to read and type between them. */
  Steering: 'steering',
  /** {@link RunLimit.IdleMs} or more with no part. */
  Idle: 'idle',
} as const
export type SegmentKind = (typeof SegmentKind)[keyof typeof SegmentKind]

/** One tool name of a phase with its number of calls. */
export interface SectionTool {
  name: string
  uses: number
}

/** One failed tool call of a phase: the target of an "Inspect" link into the step inspector. */
export interface SectionFailure {
  /** The `part_uid` of the call: the `step` of the inspector. */
  uid: string
  tool: string
  /** The shell command or the file of the call, on one line. Empty when the call has neither. */
  label: string
  exitCode: number | null
  /** The turn of the call: its section. */
  turn: number
}

/** The most failed calls that a phase lists. The count of all errors is {@link Phase.errors}. */
export const FAILURES_MAX = 8
/** The most tool names that a phase lists. */
export const TOOLS_MAX = 5

/** One file that a phase changed. */
export interface SectionFile {
  path: string
  edits: number
}

/** One subagent or Workflow run that a stretch started. */
export interface CrewMember {
  /** The session id of the node. */
  id: string
  /** {@link nodeName}: the description of the Agent call, else the agent type. */
  name: string
  /** {@link typeKey}: the key of the agent type color. */
  type: string
  workflow: boolean
  /** The time that it ran inside the stretch: its time range, cut to the stretch. 0 when a time is missing. */
  ms: number
  /** From its first part to its last part. More than {@link CrewMember.ms} when it ran on after the next prompt. */
  totalMs: number
}

/**
 * One stretch: from a prompt of the user to the next prompt (one turn of `session_turns.sql`).
 * - Inside a stretch the agent and its subagents work with no new instruction. So a stretch is the unit of "work with no steering".
 */
export interface Stretch {
  /** Stable in one session: `t<turn>`. */
  id: string
  turn: SectionTurn
  /** False when the prompt has no valid time: the stretch then starts where the one before it ended. */
  timed: boolean
  /** The transcript part of the prompt (`session_transcript.n`): the jump target. */
  n: number
  /** The time of the prompt, as the query returned it. */
  startTs: string
  startMs: number
  /**
   * Measured: where the work of the stretch ends. The last part of the agent or a tool (`work_end_ts`), or the end of a subagent of the stretch when that is later.
   * - Texts from outside the agent after it (a compaction notice before the next prompt) are waiting between two stretches, so no figure counts them twice.
   * - From {@link Stretch.startMs} to here is the measured length of the stretch: {@link Stretch.workMs} plus {@link Stretch.pausedMs}.
   */
  workEndMs: number
  /** The time of the last part of the turn, also a text from outside the agent. Only the wall time of the session ends here. */
  lastPartMs: number
  /** {@link turnAgentMs}: the time that the main agent worked. */
  agentMs: number
  /** The time inside the stretch that one of its subagents ran: the union of their time ranges, cut to the stretch. */
  crewMs: number
  /**
   * The work of the stretch: {@link Stretch.agentMs}, or {@link Stretch.crewMs} when that is longer. Never more than the measured length of the stretch.
   * - A subagent in the background leaves the main agent silent. The query counts a long silence as waiting, so the main agent's time alone is too short there.
   * - This is a floor: the main agent can also work while no subagent runs, and the query gives the length of a silence, not its place.
   */
  workMs: number
  /** The silent time inside the measured length of the stretch that no work explains: from {@link Stretch.startMs} to {@link Stretch.workEndMs}, less {@link Stretch.workMs}. It is waiting. */
  pausedMs: number
  /** Measured: from the agent's last output before the prompt ({@link Stretch.workEndMs} of the stretch before) to the prompt. Null for the first stretch of the session. */
  gapBeforeMs: number | null
  /** The prompt came at most {@link RunLimit.SteerGapMs} after the agent's last output: the user redirected the work that ran. Never true for the first stretch of a period. */
  redirect: boolean
  /** True when the stretch starts a period ({@link RunLimit.PeriodGapMs}). */
  opensPeriod: boolean
  crew: readonly CrewMember[]
  /** The Workflow runs that the stretch started or resumed. A run with several calls counts once when the session tree lists it. */
  workflows: number
  commits: number
  compactions: number
}

/** One phase of the run trace: a run, or the steering between two runs. */
export interface Phase {
  /** `r<number>` for a run, `g<first turn>` for steering. */
  id: string
  kind: PhaseKind
  /** The number of a run among the runs of the session, from 1. 0 for steering. */
  run: number
  /** A run has 1 stretch. Steering has 1 or more. */
  stretches: readonly Stretch[]
  /** The transcript part of the first prompt: the jump target when {@link Phase.promptUid} is empty. */
  n: number
  /** The `part_uid` of the first prompt: the stable jump target (`?part=`). Empty on an older server. */
  promptUid: string
  /** The turn of the first prompt. The section of the run trace in the URL (`?section=`). */
  firstTurn: number
  lastTurn: number
  /** The part range of the phase (`session_transcript.n`): the range of the step inspector for this section. */
  firstN: number
  lastN: number
  startTs: string
  startMs: number
  /** Measured: where the work of the last stretch ends ({@link Stretch.workEndMs}). From {@link Phase.startMs} to here is {@link Phase.clockMs}. */
  endMs: number
  /** Measured: from the first prompt to the last output of the agent, a tool or a subagent of the phase. The duration on its card. */
  clockMs: number
  /** Measured: from the start of the session (its first prompt) to the first prompt of the phase. */
  offsetMs: number
  /** The sum of the stretches' {@link Stretch.workMs}. */
  workMs: number
  /**
   * The length of the phase's work pieces on the time map.
   * - A run: its {@link Phase.workMs}.
   * - Steering: its work, plus each wait and silence under {@link RunLimit.IdleMs} around its prompts (the user reads and types).
   * - A silence of {@link RunLimit.IdleMs} or more is a piece of no activity of its own, not in this length.
   */
  spanMs: number
  /** The waits of {@link RunLimit.IdleMs} or more between the stretches of the phase. Always 0 for a run. The silences inside a stretch are {@link Stretch.pausedMs}. */
  idleMs: number
  /** Measured: no activity before the phase, in its period. The wait before its first prompt when that is {@link RunLimit.IdleMs} or more, else 0. */
  idleBeforeMs: number
  /** A run whose prompt came while the agent worked ({@link Stretch.redirect}). */
  redirect: boolean
  toolCalls: number
  /** Tool calls that read: files, searches, the web. */
  reads: number
  /** Tool calls that changed files. */
  edits: number
  /** Shell commands. */
  commands: number
  /** Every other tool call, also the calls that start a subagent. */
  otherTools: number
  /** Thinking parts. */
  thinking: number
  /** The Agent and Task calls of the phase: the subagents that it started. */
  subagents: number
  /** The sum of the stretches' {@link Stretch.workflows}. */
  workflows: number
  errors: number
  /** Input, cache writes and output of the model requests that ended in the phase. Never the cache reads. */
  freshTokens: number
  /** At most 3 files, most edits first. */
  files: readonly SectionFile[]
  /** The sum of the stretches' file counts. A file that 2 stretches changed counts twice. */
  fileCount: number
  /** Shell `git commit` and `gh pr create` calls that ended with exit code 0. */
  commits: number
  /** Times that Claude Code summarized the conversation in the phase. */
  compactions: number
  /** The subagents and Workflow runs that the phase started and that the session tree lists, longest first. Empty while the tree loads. */
  crew: readonly CrewMember[]
  /** The tool names of the phase, most calls first, at most {@link TOOLS_MAX}. Built from each turn's top 4, so a name can miss a few calls. */
  tools: readonly SectionTool[]
  /** Failed tool calls in part order, at most {@link FAILURES_MAX}. Each turn lists at most 5. */
  failures: readonly SectionFailure[]
  /** The models of the phase, in the order they first answered. */
  models: readonly string[]
}

/** One piece of the time map of a period, in time order. */
export interface MapSegment {
  kind: SegmentKind
  ms: number
  /** The phase of the piece. Empty for no activity between two phases. */
  phaseId: string
  /** The transcript part where the piece starts. 0 for no activity. */
  n: number
}

/** A run of phases with no wait of {@link RunLimit.PeriodGapMs} or more between them: one sitting of the user. */
export interface RunPeriod {
  /** `p<index>`, from 1. */
  id: string
  index: number
  phases: readonly Phase[]
  /** The time map of the period: its phases and the gaps of no activity, in time order. */
  segments: readonly MapSegment[]
  /** The transcript part of the first prompt. */
  n: number
  startTs: string
  endTs: string
  startMs: number
  /** Measured: the end of its last phase ({@link Phase.endMs}). */
  endMs: number
  /** The sum of the phases' {@link Phase.workMs}. */
  workMs: number
  /** The work of the runs. */
  runMs: number
  /** The {@link Phase.spanMs} of the steering phases. */
  steerMs: number
  /** The no-activity pieces of {@link RunPeriod.segments}: the waits between its stretches and the silences inside them. */
  idleMs: number
  prompts: number
  /** Measured: the wait before the period, from the agent's last output to its first prompt. Null for the first period. */
  waitBeforeMs: number | null
}

/** The totals of a run trace, for the stat strip and the lead sentence. */
export interface RunSummary {
  /** The time of the first prompt: the zero of every offset. */
  startMs: number
  /** From the first prompt to the last part. */
  wallMs: number
  /** Measured: the sum of the phases' {@link Phase.clockMs}. */
  withinMs: number
  /**
   * Measured: `wallMs - withinMs`. Never below 0.
   * - The waits from one phase's end ({@link Phase.endMs}) to the next phase's first prompt, and the texts from outside the agent after the last phase.
   * - The no-activity lines of the view show the waits of {@link RunLimit.IdleMs} or more of this time.
   */
  betweenMs: number
  /** The number of phases: the sections of the overview. */
  sections: number
  /** Stretches whose prompt has no valid time. Above 0, the times of the view are partly estimated from the parts before. */
  untimed: number
  /** The work of every stretch: the agent and its subagents. */
  workMs: number
  /** The work of the runs: the agent on its own. */
  runMs: number
  /** The {@link Phase.spanMs} of the steering phases. */
  steerMs: number
  /** `wallMs - runMs - steerMs`: nobody worked. Never below 0. */
  idleMs: number
  /** One for each stretch. */
  prompts: number
  runs: number
  steerings: number
  /** The floor that the view chose ({@link pickRunFloor}). Null when no stretch reached the lowest floor. */
  floorMs: number | null
  toolCalls: number
  subagents: number
  errors: number
  freshTokens: number
  /** The largest {@link Phase.clockMs}: the scale of the duration bars of the cards. */
  longestMs: number
  /** The run with the largest {@link Phase.clockMs}, the measure of the duration on its card, or null with fewer than 2 runs. The view marks it "Longest run". */
  longestId: string | null
}

export interface Run {
  periods: readonly RunPeriod[]
  summary: RunSummary
}

const total = <Item>(items: readonly Item[], pick: (item: Item) => number): number =>
  items.reduce((value, item) => value + pick(item), 0)

/** A parsed time, or `fallback` when the text is not a time. */
const timeOr = (value: string, fallback: number): number => {
  const ms = parseTime(value)
  return Number.isFinite(ms) ? ms : fallback
}

/**
 * The time that the main agent worked in a turn.
 * - `active_ms` of the query, when the server has it: the gaps between the turn's parts, without the silent gaps that a text from outside the agent ended.
 * - Else the time from the prompt to the turn's last part, 0 when a time is missing. This counts a silent gap as work.
 */
export function turnAgentMs(turn: Pick<SectionTurn, 'active_ms' | 'ts' | 'last_ts'>): number {
  if (turn.active_ms !== null) return Math.max(0, turn.active_ms)
  const start = parseTime(turn.ts)
  const end = parseTime(turn.last_ts)
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0
}

/**
 * Markdown text as plain text on one line, cut at `max` characters with an ellipsis: for the one-line result of a run.
 * - Removes code marks, star emphasis, heading marks and the URL of a link.
 * - An underscore stays: in a reply it is part of a name (`ACCOUNT_ROUTE_OK`) far more often than emphasis.
 */
export function plainExcerpt(text: string, max: number): string {
  const plain = text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`+/g, '')
    .replace(/\*{1,3}(?=\S)|(?<=\S)\*{1,3}/g, '')
    .replace(/^\s*#{1,6}\s+/gm, '')
  return oneLine(plain, max)
}

/**
 * The floor that makes a stretch a run, for one session: the answer to "how many runs is the right number".
 * - It starts at {@link RunLimit.RunFloorMs}. A stretch with that much work and no prompt is a run.
 * - More than {@link RunLimit.MaxRuns} runs: it goes up the floors until at most that many remain. It never goes up to a floor whose runs hold less than {@link RunLimit.RunShare} of the work, or that leaves fewer than {@link RunLimit.MinRuns} runs.
 * - The runs hold less than {@link RunLimit.RunShare} of the work: it goes down the floors until they hold that share, and never to a floor with more than {@link RunLimit.MaxRuns} runs.
 * - So the number of runs is a goal and the share of the work is a limit: a view where most of the work hides in the steering does not say where the time went.
 * - Null when no stretch reaches the chosen floor: the session is talk only.
 * @param works the {@link Stretch.workMs} of every stretch of the session.
 */
export function pickRunFloor(works: readonly number[]): number | null {
  const floors = RunLimit.RunFloorsMin.map((minutes) => minutes * 60_000)
  const runsAt = (position: number): number[] => works.filter((ms) => ms >= (floors[position] as number))
  const count = (position: number): number => runsAt(position).length
  const enough = total(works, (ms) => ms) * RunLimit.RunShare
  const holds = (position: number): boolean => total(runsAt(position), (ms) => ms) >= enough
  let index = Math.max(0, floors.indexOf(RunLimit.RunFloorMs))
  if (count(index) > RunLimit.MaxRuns) {
    while (
      index + 1 < floors.length &&
      count(index) > RunLimit.MaxRuns &&
      count(index + 1) >= RunLimit.MinRuns &&
      holds(index + 1)
    )
      index += 1
  } else {
    while (index > 0 && !holds(index) && count(index - 1) <= RunLimit.MaxRuns) index -= 1
  }
  return count(index) > 0 ? (floors[index] as number) : null
}

/** The length of the union of time ranges, each cut to `[from, to]`. */
function unionMs(ranges: readonly (readonly [number, number])[], from: number, to: number): number {
  const cut = ranges
    .map(([start, end]) => [Math.max(start, from), Math.min(end, to)] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0])
  let total = 0
  let reach = -Infinity
  for (const [start, end] of cut) {
    if (end <= reach) continue
    total += end - Math.max(start, reach)
    reach = end
  }
  return total
}

/** The tool names of a phase, most calls first, from its turns' top tools. */
function topTools(turns: readonly SectionTurn[]): SectionTool[] {
  const uses = new Map<string, number>()
  for (const turn of turns)
    turn.tools.forEach((name, index) => uses.set(name, (uses.get(name) ?? 0) + (turn.tool_uses[index] ?? 0)))
  return [...uses]
    .map(([name, count]) => ({ name, uses: count }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
    .slice(0, TOOLS_MAX)
}

/** The failed calls of a phase in part order, from its turns' lists. */
function failuresOf(turns: readonly SectionTurn[]): SectionFailure[] {
  return turns
    .flatMap((turn) =>
      turn.failed_uids.map((uid, index): SectionFailure => ({
        uid,
        tool: turn.failed_tools[index] ?? '',
        label: turn.failed_labels[index] ?? '',
        exitCode: turn.failed_codes[index] ?? null,
        turn: turn.turn,
      })),
    )
    .slice(0, FAILURES_MAX)
}

/** The 3 files of a phase with the most edits, from its turns' top files. */
function topFiles(turns: readonly SectionTurn[]): SectionFile[] {
  const edits = new Map<string, number>()
  for (const turn of turns)
    turn.files.forEach((path, index) => edits.set(path, (edits.get(path) ?? 0) + (turn.file_edits[index] ?? 0)))
  return [...edits]
    .map(([path, count]) => ({ path, edits: count }))
    .sort((a, b) => b.edits - a.edits || a.path.localeCompare(b.path))
    .slice(0, 3)
}

/** The stretches of the session, in order: one for each turn, with its work, its crew and its wait before. */
function buildStretches(
  turns: readonly SectionTurn[],
  events: readonly EventRow[],
  nodes: readonly TreeNode[],
): Stretch[] {
  const started = spawnMap(nodes)
  const stretches: Stretch[] = []
  /** The last part of the turn before: the start of a prompt with no valid time. */
  let previousLast: number | null = null
  /** The end of the work of the turn before: the wait before the next prompt starts here. */
  let previousWorkEnd: number | null = null
  for (const turn of turns) {
    const startMs = timeOr(turn.ts, previousLast ?? 0)
    const lastPartMs = Math.max(startMs, timeOr(turn.last_ts, startMs))
    const gapBeforeMs = previousWorkEnd === null ? null : Math.max(0, startMs - previousWorkEnd)
    const opensPeriod = gapBeforeMs === null || gapBeforeMs >= RunLimit.PeriodGapMs

    const inside = events.filter((event) => event.n >= turn.first_n && event.n <= turn.last_n)
    /** The Workflow calls of the turn come from the events: `spawn_ids` of the turn has the Agent and Task calls only. */
    const workflowCalls = inside
      .filter((event) => event.kind === EventKind.Workflow && event.tool_call_id)
      .map((event) => event.tool_call_id)
    const calls = [...turn.spawn_ids, ...workflowCalls]
    const members = [
      ...new Map(
        calls
          .flatMap((call) => (started.has(call) ? [started.get(call) as TreeNode] : []))
          .map((node) => [node.session_id, node]),
      ).values(),
    ]
    const ranges = members
      .map((node) => [parseTime(node.first_ts), parseTime(node.last_ts)] as const)
      .filter(([first, last]) => Number.isFinite(first) && Number.isFinite(last))
    /** A subagent can end after the main agent's last output: the task notice that ends it comes from outside the agent. */
    const crewEnd = Math.max(startMs, ...ranges.map(([, last]) => Math.min(last, lastPartMs)))
    const workEndMs = Math.min(lastPartMs, Math.max(startMs, timeOr(turn.work_end_ts, lastPartMs), crewEnd))
    const crew = members.map((node): CrewMember => {
      const first = parseTime(node.first_ts)
      const last = parseTime(node.last_ts)
      const timed = Number.isFinite(first) && Number.isFinite(last)
      return {
        id: node.session_id,
        name: nodeName(node),
        type: typeKey(node),
        workflow: isWorkflow(node),
        ms: timed ? Math.max(0, Math.min(last, workEndMs) - Math.max(first, startMs)) : 0,
        totalMs: timed ? Math.max(0, last - first) : 0,
      }
    })
    const agentMs = turnAgentMs(turn)
    const crewMs = unionMs(ranges, startMs, workEndMs)
    const workMs = Math.min(workEndMs - startMs, Math.max(agentMs, crewMs))
    stretches.push({
      id: `t${turn.turn}`,
      turn,
      timed: Number.isFinite(parseTime(turn.ts)),
      n: turn.n,
      startTs: turn.ts,
      startMs,
      workEndMs,
      lastPartMs,
      agentMs,
      crewMs,
      workMs,
      pausedMs: workEndMs - startMs - workMs,
      gapBeforeMs,
      redirect: !opensPeriod && gapBeforeMs !== null && gapBeforeMs <= RunLimit.SteerGapMs,
      opensPeriod,
      crew,
      workflows: new Set(workflowCalls.map((call) => started.get(call)?.session_id ?? call)).size,
      commits: inside.filter((event) => event.kind === EventKind.Commit).length,
      compactions: inside.filter((event) => event.kind === EventKind.Compaction).length,
    })
    previousLast = lastPartMs
    previousWorkEnd = workEndMs
  }
  return stretches
}

/** One phase from its stretches. `spanMs`, `idleMs` and `idleBeforeMs` come later, from the time map ({@link buildSegments}). */
function buildPhase(kind: PhaseKind, run: number, stretches: readonly Stretch[]): Phase {
  const first = stretches[0] as Stretch
  const last = stretches.at(-1) as Stretch
  const turns = stretches.map((stretch) => stretch.turn)
  const workMs = total(stretches, (stretch) => stretch.workMs)
  return {
    id: kind === PhaseKind.Run ? `r${run}` : `g${first.turn.turn}`,
    kind,
    run,
    stretches,
    n: first.n,
    promptUid: first.turn.prompt_uid,
    firstTurn: first.turn.turn,
    lastTurn: last.turn.turn,
    firstN: Math.min(...turns.map((turn) => turn.first_n || turn.n)),
    lastN: Math.max(...turns.map((turn) => turn.last_n || turn.n)),
    startTs: first.startTs,
    startMs: first.startMs,
    endMs: last.workEndMs,
    clockMs: Math.max(0, last.workEndMs - first.startMs),
    offsetMs: 0,
    workMs,
    spanMs: workMs,
    idleMs: 0,
    idleBeforeMs: 0,
    redirect: kind === PhaseKind.Run && first.redirect,
    toolCalls: total(turns, (turn) => turn.tool_calls),
    reads: total(turns, (turn) => turn.reads),
    edits: total(turns, (turn) => turn.edits),
    commands: total(turns, (turn) => turn.runs),
    otherTools: total(turns, (turn) => turn.other_tools),
    thinking: total(turns, (turn) => turn.thinking),
    subagents: total(turns, (turn) => turn.spawn_ids.length),
    workflows: total(stretches, (stretch) => stretch.workflows),
    errors: total(turns, (turn) => turn.errors),
    freshTokens: total(turns, (turn) => turn.fresh_tokens),
    files: topFiles(turns),
    fileCount: total(turns, (turn) => turn.file_count),
    commits: total(stretches, (stretch) => stretch.commits),
    compactions: total(stretches, (stretch) => stretch.compactions),
    crew: stretches.flatMap((stretch) => stretch.crew).sort((a, b) => b.ms - a.ms),
    tools: topTools(turns),
    failures: failuresOf(turns),
    models: [...new Set(turns.map((turn) => turn.model).filter(Boolean))],
  }
}

/**
 * The time map of one period, and its phases with their lengths on the map.
 * - A wait of {@link RunLimit.IdleMs} or more before a stretch is a piece of no activity.
 * - A shorter wait is the time to read and type. It joins the steering next to it. Between two runs it is too short to draw.
 * - The silence inside a stretch ({@link Stretch.pausedMs}) follows its work: a piece of no activity from {@link RunLimit.IdleMs}, else the same as a short wait. The query gives its length, not its place.
 * - So a period's pieces add up to its measured length, less the short waits and silences of runs.
 * - The stretches of one steering phase join into one piece, until no activity separates them.
 */
function buildSegments(phases: readonly Phase[]): { phases: Phase[]; segments: MapSegment[] } {
  const segments: MapSegment[] = []
  const out: Phase[] = phases.map((phase) => ({ ...phase, spanMs: 0 }))
  for (const [position, phase] of out.entries()) {
    const before = position > 0 ? (out[position - 1] as Phase) : null
    const piece = (ms: number, n: number): void => {
      phase.spanMs += ms
      const tail = segments.at(-1)
      if (phase.kind === PhaseKind.Steering && tail?.kind === SegmentKind.Steering && tail.phaseId === phase.id)
        tail.ms += ms
      else
        segments.push({
          kind: phase.kind === PhaseKind.Run ? SegmentKind.Run : SegmentKind.Steering,
          ms,
          phaseId: phase.id,
          n,
        })
    }
    for (const [index, stretch] of phase.stretches.entries()) {
      /** The wait before the first stretch of a period is not in its map. */
      const gap = position === 0 && index === 0 ? 0 : (stretch.gapBeforeMs ?? 0)
      const last = segments.at(-1)
      let extra = 0
      if (gap >= RunLimit.IdleMs) {
        /** Inside a phase the gap belongs to it. Before its first stretch the gap stands between two phases. */
        segments.push({ kind: SegmentKind.Idle, ms: gap, phaseId: index > 0 ? phase.id : '', n: 0 })
        if (index > 0) phase.idleMs += gap
        else phase.idleBeforeMs = gap
      } else if (gap > 0) {
        if (phase.kind === PhaseKind.Steering) extra = gap
        else if (before?.kind === PhaseKind.Steering && last?.kind === SegmentKind.Steering) {
          last.ms += gap
          before.spanMs += gap
        }
      }
      const silent = stretch.pausedMs
      const shortSilence = silent < RunLimit.IdleMs && phase.kind === PhaseKind.Steering ? silent : 0
      piece(stretch.workMs + extra + shortSilence, stretch.n)
      if (silent >= RunLimit.IdleMs) segments.push({ kind: SegmentKind.Idle, ms: silent, phaseId: phase.id, n: 0 })
    }
  }
  return { phases: out, segments }
}

/**
 * Groups the turns of one session node into periods of runs and steering.
 * - A stretch is one turn: from a prompt of the user to the next. The agent and its subagents work in it with no new instruction.
 * - A run is a stretch whose work reaches the floor of the session ({@link pickRunFloor}): the long times that the agent worked on its own.
 * - Steering is every stretch between two runs, as one phase. 100 short prompts in 5 minutes are one steering phase, not 100 lines.
 * - A wait of {@link RunLimit.PeriodGapMs} or more starts a new period. Steering never crosses it.
 * - `events` (the rail's `session_events` rows) add the commits, the compactions and the Workflow calls, by part number.
 * - `nodes` (the session tree) add the subagents of each stretch and their time ({@link Stretch.crewMs}). Without them the work is the main agent's time.
 * @param turns the rows of `session_turns.sql`, in turn order.
 */
export function buildRun(
  turns: readonly SectionTurn[],
  events: readonly EventRow[] = [],
  nodes: readonly TreeNode[] = [],
): Run {
  const stretches = buildStretches(turns, events, nodes)
  const floorMs = pickRunFloor(stretches.map((stretch) => stretch.workMs))
  const isRun = (stretch: Stretch): boolean => floorMs !== null && stretch.workMs >= floorMs

  const groups: Stretch[][] = []
  for (const stretch of stretches) {
    const current = groups.at(-1)
    if (current && !stretch.opensPeriod) current.push(stretch)
    else groups.push([stretch])
  }

  let runNumber = 0
  const periods = groups.map((group, index): RunPeriod => {
    const drafts: Phase[] = []
    let talk: Stretch[] = []
    const flush = (): void => {
      if (talk.length) drafts.push(buildPhase(PhaseKind.Steering, 0, talk))
      talk = []
    }
    for (const stretch of group) {
      if (isRun(stretch)) {
        flush()
        runNumber += 1
        drafts.push(buildPhase(PhaseKind.Run, runNumber, [stretch]))
      } else talk.push(stretch)
    }
    flush()
    const { phases, segments } = buildSegments(drafts)
    const first = group[0] as Stretch
    const last = group.at(-1) as Stretch
    return {
      id: `p${index + 1}`,
      index: index + 1,
      phases,
      segments,
      n: first.n,
      startTs: first.startTs,
      endTs: new Date(last.workEndMs).toISOString(),
      startMs: first.startMs,
      endMs: last.workEndMs,
      workMs: total(phases, (phase) => phase.workMs),
      runMs: total(phases, (phase) => (phase.kind === PhaseKind.Run ? phase.workMs : 0)),
      steerMs: total(phases, (phase) => (phase.kind === PhaseKind.Steering ? phase.spanMs : 0)),
      idleMs: total(segments, (segment) => (segment.kind === SegmentKind.Idle ? segment.ms : 0)),
      prompts: group.length,
      waitBeforeMs: index === 0 ? null : first.gapBeforeMs,
    }
  })

  const startMs = stretches[0]?.startMs ?? 0
  for (const period of periods) for (const phase of period.phases) phase.offsetMs = Math.max(0, phase.startMs - startMs)
  const phases = periods.flatMap((period) => period.phases)
  const runs = phases.filter((phase) => phase.kind === PhaseKind.Run)
  const wallMs = stretches.length ? Math.max(0, (stretches.at(-1) as Stretch).lastPartMs - startMs) : 0
  const withinMs = total(phases, (phase) => phase.clockMs)
  const runMs = total(runs, (phase) => phase.workMs)
  const steerMs = total(periods, (period) => period.steerMs)
  const longest = runs.reduce<Phase | null>(
    (best, phase) => (!best || phase.clockMs > best.clockMs ? phase : best),
    null,
  )
  return {
    periods,
    summary: {
      startMs,
      wallMs,
      withinMs,
      betweenMs: Math.max(0, wallMs - withinMs),
      sections: phases.length,
      untimed: stretches.filter((stretch) => !stretch.timed).length,
      workMs: total(stretches, (stretch) => stretch.workMs),
      runMs,
      steerMs,
      idleMs: Math.max(0, wallMs - runMs - steerMs),
      prompts: stretches.length,
      runs: runs.length,
      steerings: phases.length - runs.length,
      floorMs,
      toolCalls: total(phases, (phase) => phase.toolCalls),
      subagents: total(phases, (phase) => phase.subagents),
      errors: total(phases, (phase) => phase.errors),
      freshTokens: total(phases, (phase) => phase.freshTokens),
      longestMs: Math.max(0, ...phases.map((phase) => phase.clockMs)),
      longestId: runs.length >= 2 && longest ? longest.id : null,
    },
  }
}

/**
 * The phase that holds turn `turn`: the section of `?section=`.
 * - The turn is the first turn of a section in a link that the view wrote. A turn inside a section also finds it, so an old link still opens a section after the grouping changed (for example once the session tree loaded).
 * - Null when no phase holds the turn.
 */
export function phaseAtTurn(run: Run, turn: number): Phase | null {
  for (const period of run.periods) {
    for (const phase of period.phases) {
      if (turn >= phase.firstTurn && turn <= phase.lastTurn) return phase
    }
  }
  return null
}

/** `part` as a whole percent of `whole`, for a label: "12%", "Under 1%" for a share that rounds to 0, "0%" for none. */
export function percentText(part: number, whole: number): string {
  if (part <= 0 || whole <= 0) return '0%'
  const percent = (100 * part) / whole
  return percent < 1 ? 'Under 1%' : `${Math.round(Math.min(100, percent))}%`
}
