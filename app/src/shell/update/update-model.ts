/**
 * @packageDocumentation What the update controls show (spec in-app-updater, M6): pure functions of the `Status` of `GET /api/update` and the page memory.
 * - `UpdateButton.tsx`, `UpdateDialog.tsx` and `views/settings/UpdateSettings.tsx` render only what these functions return.
 * - An unknown step, part, state or code from another version of the server shows its raw name or a general text.
 * <agent>The server answer: `explorer/lib/updates.mjs` (`status()`). The schema and the fetch: `data/update.ts`. Each fetch result goes through {@link remember}.</agent>
 */
import { formatAgo, formatDate, formatNumber } from '../../data/format'
import type { JobSnapshot, OwnerStatus, Report, StepSnapshot, UpdateRequest } from '../../data/update'

/** The steps of `up` and `update` in run order (spec C1). The same values as the Python class `Step` in `intellagents`. */
export const UpdateStep = {
  Fetch: 'fetch',
  /** The app restarts in this step. */
  Build: 'build',
  Migrate: 'migrate',
  Collector: 'collector',
  Rebuild: 'rebuild',
} as const
export type UpdateStep = (typeof UpdateStep)[keyof typeof UpdateStep]

/** The state of one step (spec C1). The same values as the Python class `StepState`. */
export const StepState = { Running: 'running', Done: 'done', Failed: 'failed', Skipped: 'skipped' } as const
export type StepState = (typeof StepState)[keyof typeof StepState]

/** `JobSnapshot.state` (spec C2). */
export const JobState = { Running: 'running', Done: 'done', Failed: 'failed' } as const

/** `Request.kind`, and the `action` of `POST /api/update` (spec C2). */
export const UpdateAction = { Update: 'update', Check: 'check' } as const
export type UpdateAction = (typeof UpdateAction)[keyof typeof UpdateAction]

/** `Request.state` (spec C2). A request that no job and no report answers within 90 s becomes `expired`. */
export const RequestState = { Pending: 'pending', Delivered: 'delivered', Expired: 'expired' } as const

/** `Report.state` (spec C3). */
export const ReportState = {
  Current: 'current',
  Available: 'available',
  Blocked: 'blocked',
  Unavailable: 'unavailable',
} as const

/** `Report.reasonCode` (spec C3). The report holds no text: {@link reasonText} gives the text of each code. */
export const ReasonCode = {
  NotGit: 'not-git',
  Detached: 'detached',
  NoUpstream: 'no-upstream',
  Ahead: 'ahead',
  Conflicts: 'conflicts',
} as const

/** The state of the rail button. {@link railState} gives it. */
export const RailState = {
  Updating: 'updating',
  NotStarted: 'not-started',
  Reload: 'reload',
  Blocked: 'blocked',
  Failed: 'failed',
  Available: 'available',
} as const
export type RailState = (typeof RailState)[keyof typeof RailState]

/** The result of one fetch of `GET /api/update` (`fetchStatus` in `data/update.ts`). */
export const FetchResult = {
  /** A `Status` with `canUpdate: true`. */
  Owner: 'owner',
  /** `{ canUpdate: false }`: another account, or no poll of the updater since the app started. */
  NoUpdate: 'no-update',
  /** No answer within 10 s, an answer other than 2xx and 401, or an answer that fails the schema. */
  Failed: 'failed',
  /** 401: the sign-in ended. */
  SignedOut: 'signed-out',
} as const
export type FetchResult = (typeof FetchResult)[keyof typeof FetchResult]

/** A button of the dialog or the Settings card. */
export const DialogAction = {
  UpdateNow: 'update-now',
  TryAgain: 'try-again',
  Check: 'check',
  Reload: 'reload',
} as const
export type DialogAction = (typeof DialogAction)[keyof typeof DialogAction]

/** The kind of one part of the dialog content ({@link DialogBlock}). */
export const Block = {
  Text: 'text',
  /** A sentence in the error color. */
  Failure: 'failure',
  /** A list of sentences, for example the impact lines. */
  Lines: 'lines',
  Steps: 'steps',
  Highlights: 'highlights',
  /** Repository paths of the report. They show only as plain text in a list, never in a command. */
  Paths: 'paths',
  /** One fixed git command in a code block. */
  Command: 'command',
  /** The log tail of the job in a disclosure. */
  Log: 'log',
  /** A row of buttons and an optional link. */
  Controls: 'controls',
} as const

/** The texts that more than one place shows. */
export const UpdateText = {
  NotRunning: 'The updater on this computer is not running. Run ./intellagents up once.',
  NoAnswer: 'The app does not answer. This page tries again.',
  SignedOut: 'Your sign-in ended. Reload the page to sign in again.',
  NotStarted: 'The updater did not start the update.',
  LastFailed: 'The last update failed.',
  UpdateAvailable: 'Update available',
  Update: 'Update',
} as const

/** Connecting ends this long after it started (page clock). The app rebuild and restart must fit in it. */
const CONNECT_MS = 90_000

/**
 * The page memory: the `Status` that the screen shows, and what the page saw before it.
 * <agent>Change it only through {@link remember} and {@link withRequest}. `useUpdateStatus()` stores it as the query data.</agent>
 */
export interface UpdateMemory {
  /**
   * The newest `Status` with `canUpdate: true`.
   * - It stays through failed fetches during connecting and after it, so the steps stay on screen while the app restarts.
   * - `null` before the first one, and after `{ canUpdate: false }` outside connecting. The update controls are then hidden.
   */
  status: OwnerStatus | null
  /** The result of the last fetch. `null` before the first fetch ends. */
  last: FetchResult | null
  /** True after the first `Status` with `canUpdate: true` of this page. */
  ownerSeen: boolean
  /** The job id of the first `Status` with `canUpdate: true`. A done job with this id shows "Reload to finish" only when this page saw it running. */
  firstJobId: string | null
  /** The job ids that this page saw in state `running`. */
  seenRunning: readonly string[]
  /** The page time at which connecting started: a fetch failed, or answered `{ canUpdate: false }`, while an update was in flight. */
  connectingSince: number | null
  /** True after connecting ended by time. Connecting does not start again until a fetch brings `canUpdate: true`. */
  connectLost: boolean
}

export const EMPTY_MEMORY: UpdateMemory = {
  status: null,
  last: null,
  ownerSeen: false,
  firstJobId: null,
  seenRunning: [],
  connectingSince: null,
  connectLost: false,
}

/** One fetch result for {@link remember}. Only {@link FetchResult.Owner} carries a `Status`. */
export type Fetched =
  | { result: typeof FetchResult.Owner; status: OwnerStatus }
  | { result: typeof FetchResult.NoUpdate | typeof FetchResult.Failed | typeof FetchResult.SignedOut }

export interface StepView {
  /** The step name of the job, also an unknown one. */
  step: string
  label: string
  /** The newest state of the step, or `null` while it waits. */
  state: string | null
  stateLabel: string
  /** "40%" while the rebuild runs, else `null`. */
  percent: string | null
  /** The `message` of the newest event, for example the view-key note of a skipped rebuild. */
  message: string | null
}

export interface HighlightView {
  chips: readonly string[]
  title: string
  items: readonly { title: string; text: string }[]
}

export interface ControlButton {
  action: DialogAction
  label: string
  disabled: boolean
  /** "The check did not start. Try again." after an expired check, else `null`. */
  note: string | null
}

export interface ControlLink {
  href: string
  label: string
}

export type DialogBlock =
  | { kind: typeof Block.Text | typeof Block.Failure; text: string }
  | { kind: typeof Block.Lines | typeof Block.Paths | typeof Block.Log; lines: readonly string[] }
  | { kind: typeof Block.Command; command: string }
  | { kind: typeof Block.Steps; steps: readonly StepView[] }
  | { kind: typeof Block.Highlights; highlights: readonly HighlightView[] }
  | { kind: typeof Block.Controls; buttons: readonly ControlButton[]; link: ControlLink | null }

interface RailButtonView {
  state: RailState
  label: string
  /** The full label also in the compact rail. */
  ariaLabel: string
  /** The change count in a badge at the end of the button (under the icon in the compact rail), else `null`. The label alone is too wide for the rail with the count in it. */
  compact: string | null
}

export interface HoverCardView {
  title: string
  meta: string | null
  /** The impact lines, the reason text of a blocked report, or the one line of another state. */
  lines: readonly string[]
  /** At most 3 highlights. The card shows their chips and titles only. */
  highlights: readonly HighlightView[]
  /** "+N more changes" when the report has more changes than the card shows, else `null`. */
  more: string | null
}

interface DialogView {
  title: string
  meta: string | null
  /** The connecting or fetch text, shown before the content. */
  notice: string | null
  blocks: readonly DialogBlock[]
}

interface SettingsCardView {
  notice: string | null
  /** {@link UpdateText.NotRunning} while `online` is false, else `null`. */
  offline: string | null
  lines: readonly string[]
  /** True when the card has the button "Open update details". */
  openDetails: boolean
  check: ControlButton
}

const STEP_LABEL: Readonly<Record<UpdateStep, string>> = {
  [UpdateStep.Fetch]: 'Get the new code',
  [UpdateStep.Build]: 'Build and restart the app',
  [UpdateStep.Migrate]: 'Apply database changes',
  [UpdateStep.Collector]: 'Update the collector',
  [UpdateStep.Rebuild]: 'Rebuild changed views',
}

const STATE_LABEL: Readonly<Record<StepState, string>> = {
  [StepState.Running]: 'Running',
  [StepState.Done]: 'Done',
  [StepState.Failed]: 'Failed',
  [StepState.Skipped]: 'Skipped',
}

/** The label of each `Highlight.parts` value (spec C3). */
const PART_LABEL: Readonly<Record<string, string>> = {
  collector: 'Collector',
  database: 'Database',
  app: 'App',
  install: 'Install',
  docs: 'Docs',
}

const ACTION_LABEL: Readonly<Record<DialogAction, string>> = {
  [DialogAction.UpdateNow]: 'Update now',
  [DialogAction.TryAgain]: 'Try again',
  [DialogAction.Check]: 'Check for updates',
  [DialogAction.Reload]: 'Reload the page',
}

/** The `POST` action of each control. "Reload the page" sends none. */
export const ACTION_POST: Readonly<Record<DialogAction, UpdateAction | null>> = {
  [DialogAction.UpdateNow]: UpdateAction.Update,
  [DialogAction.TryAgain]: UpdateAction.Update,
  [DialogAction.Check]: UpdateAction.Check,
  [DialogAction.Reload]: null,
}

const STEP_ORDER: readonly string[] = Object.values(UpdateStep)

/** The label of a known value, or the raw value for an unknown one. */
const labelOf = <Key extends string>(labels: Readonly<Record<Key, string>>, value: string): string =>
  Object.hasOwn(labels, value) ? labels[value as Key] : value

/** "1 change", "2 changes", "1,234 changes". */
const counted = (value: number, one: string, many: string): string =>
  `${formatNumber(value)} ${value === 1 ? one : many}`

const shortSha = (sha: string): string => sha.slice(0, 7)

const isOpenRequest = (request: UpdateRequest | null): boolean =>
  request !== null && (request.state === RequestState.Pending || request.state === RequestState.Delivered)

/** The `update` request of the `Status`. A `check` request never changes the rail button. */
const updateRequest = (status: OwnerStatus): UpdateRequest | null =>
  status.request?.kind === UpdateAction.Update ? status.request : null

/** The job that the steps describe: `null` while an `update` request exists that no job has the id of. */
function stepsJob(status: OwnerStatus): JobSnapshot | null {
  const request = updateRequest(status)
  return request && status.job?.id !== request.id ? null : status.job
}

/** The 5 known steps in run order, then each unknown step of the job. */
function jobSteps(job: JobSnapshot | null): [string, StepSnapshot | undefined][] {
  const steps = job?.steps ?? {}
  const unknown = Object.keys(steps).filter((name) => !STEP_ORDER.includes(name))
  return [...STEP_ORDER, ...unknown].map((name) => [name, steps[name]])
}

function runningStep(job: JobSnapshot | null): [string, StepSnapshot] | null {
  for (const [name, step] of jobSteps(job)) if (step?.state === StepState.Running) return [name, step]
  return null
}

/** "40%" for a running rebuild with `done` and `total`, else `null`. A `total` of 0 is 100%. */
function stepPercent(name: string, step: StepSnapshot): string | null {
  if (name !== UpdateStep.Rebuild || step.state !== StepState.Running) return null
  if (step.done === undefined || step.total === undefined) return null
  return `${step.total > 0 ? Math.min(100, Math.floor((step.done / step.total) * 100)) : 100}%`
}

/** `to` of the fetch step, else the short commit of the report. */
function updatedTo(status: OwnerStatus): string | null {
  const to = status.job?.steps[UpdateStep.Fetch]?.to
  if (to) return to
  return status.report?.current ? shortSha(status.report.current.sha) : null
}

/**
 * Adds one fetch result to the page memory.
 * - `Owner`: the new `Status` shows, and connecting ends.
 * - `NoUpdate` or `Failed` while an update is in flight (the job runs, or an `update` request is open): connecting starts, and the last `Status` stays. The app restart of the update causes these results.
 * - `NoUpdate` outside connecting and its end: the update controls hide.
 * - `SignedOut` (401) never starts connecting.
 * - Connecting ends 90 s after it started. It does not start again until a fetch brings `canUpdate: true`.
 */
export function remember(memory: UpdateMemory, fetched: Fetched, now: number): UpdateMemory {
  const timedOut = memory.connectingSince !== null && now - memory.connectingSince >= CONNECT_MS
  const base: UpdateMemory = timedOut ? { ...memory, connectingSince: null, connectLost: true } : memory
  if (fetched.result === FetchResult.Owner) {
    const { job } = fetched.status
    const firstRunning = job?.state === JobState.Running && !base.seenRunning.includes(job.id)
    return {
      status: fetched.status,
      last: FetchResult.Owner,
      ownerSeen: true,
      firstJobId: base.ownerSeen ? base.firstJobId : (job?.id ?? null),
      seenRunning: firstRunning ? [...base.seenRunning, job.id] : base.seenRunning,
      connectingSince: null,
      connectLost: false,
    }
  }
  if (fetched.result === FetchResult.SignedOut) return { ...base, last: fetched.result }
  const status = base.status
  const inFlight = status !== null && (status.job?.state === JobState.Running || isOpenRequest(updateRequest(status)))
  const starts = base.connectingSince === null && !base.connectLost && inFlight
  const keep = starts || base.connectingSince !== null || base.connectLost
  return {
    ...base,
    last: fetched.result,
    status: fetched.result === FetchResult.NoUpdate && !keep ? null : status,
    connectingSince: starts ? now : base.connectingSince,
  }
}

/** Puts the `request` of a 200 `POST` answer into the shown `Status`, before the refetch brings it. */
export function withRequest(memory: UpdateMemory, request: UpdateRequest): UpdateMemory {
  return memory.status ? { ...memory, status: { ...memory.status, request } } : memory
}

const isConnecting = (memory: UpdateMemory, now: number): boolean =>
  memory.connectingSince !== null && now - memory.connectingSince < CONNECT_MS

/** True after connecting ended by time, until a fetch brings `canUpdate: true`. */
const connectEnded = (memory: UpdateMemory, now: number): boolean =>
  memory.connectLost || (memory.connectingSince !== null && !isConnecting(memory, now))

/** The time until the next fetch of `GET /api/update`. */
export function refetchMs(memory: UpdateMemory, now: number): number {
  if (isConnecting(memory, now)) return 2_000
  if (connectEnded(memory, now)) return 10_000
  const status = memory.status
  if (status && (isOpenRequest(status.request) || status.job?.state === JobState.Running)) return 2_000
  if (status && status.report === null) return 5_000
  return 60_000
}

/**
 * The state of the rail button, or `null` when it is hidden. The first rule that matches wins.
 * - A blocked report wins over a failed job: "Try again" cannot succeed while local commits or edits block the pull.
 * - A done job shows "Reload to finish" only when this page saw it running, or when it is not the job of the first `Status` of this page.
 */
function railState(memory: UpdateMemory): RailState | null {
  const status = memory.status
  if (!status) return null
  const { job, report } = status
  const request = updateRequest(status)
  if (job?.state === JobState.Running || isOpenRequest(request)) return RailState.Updating
  if (request?.state === RequestState.Expired) return RailState.NotStarted
  if (job?.state === JobState.Done && (job.id !== memory.firstJobId || memory.seenRunning.includes(job.id)))
    return RailState.Reload
  if (report?.state === ReportState.Blocked) return RailState.Blocked
  if (job?.state === JobState.Failed) return RailState.Failed
  if (report?.state === ReportState.Available) return RailState.Available
  return null
}

/** The rail button and the "More" row, or `null` when they are hidden. */
export function railButton(memory: UpdateMemory): RailButtonView | null {
  const state = railState(memory)
  const status = memory.status
  if (state === null || status === null) return null
  const plain = (label: string): RailButtonView => ({ state, label, ariaLabel: label, compact: null })
  switch (state) {
    case RailState.Updating: {
      const running = runningStep(stepsJob(status))
      // The rail is too narrow for the step name; the hover card and the dialog show it.
      return {
        ...plain('Updating…'),
        ariaLabel: running ? `Updating: ${labelOf(STEP_LABEL, running[0])}` : 'Updating…',
      }
    }
    case RailState.NotStarted:
      return plain('Update did not start')
    case RailState.Reload:
      return plain('Reload to finish')
    case RailState.Failed:
      return plain('Update failed')
    case RailState.Blocked:
    case RailState.Available: {
      const changes = status.report?.changes ?? 0
      return {
        state,
        label: UpdateText.Update,
        ariaLabel: `${UpdateText.UpdateAvailable}, ${counted(changes, 'change', 'changes')}`,
        compact: formatNumber(changes),
      }
    }
  }
}

/** The text of a `reasonCode`. An unknown code, or a code without the name that its text needs, gets the general text. */
export function reasonText(report: Report): string {
  switch (report.reasonCode) {
    case ReasonCode.NotGit:
      return 'This folder is not a git checkout.'
    case ReasonCode.Detached:
      return 'This checkout is not on a branch.'
    case ReasonCode.NoUpstream:
      if (report.branch !== null) return `The branch ${report.branch} has no upstream branch.`
      break
    case ReasonCode.Ahead:
      if (report.upstream !== null)
        return `This checkout has ${counted(report.ahead, 'commit', 'commits')} that ${report.ahead === 1 ? 'is' : 'are'} not on ${report.upstream}.`
      break
    case ReasonCode.Conflicts:
      return 'Local edits change files that the update also changes.'
  }
  return 'The updater cannot update this checkout.'
}

/** "<branch> · <short sha of latest> · <age> · <changes> changes by <authors> people". A part with no value is left out. */
function metaLine(report: Report, now: number): string | null {
  const parts = [
    report.branch,
    report.latest ? shortSha(report.latest.sha) : null,
    report.latest ? formatAgo(report.latest.date, now) : null,
    report.changes > 0
      ? `${counted(report.changes, 'change', 'changes')} by ${counted(report.authors, 'person', 'people')}`
      : null,
  ].filter((part): part is string => part !== null && part !== '')
  return parts.length ? parts.join(' · ') : null
}

/** What the update does on this computer: one line for each true fact. */
export function impactLines(report: Report): string[] {
  const { impact } = report
  const lines: string[] = []
  if (impact.app) lines.push('Rebuild and restart the app. The app is not available for a short time.')
  if (impact.database) lines.push('Apply database changes.')
  if (impact.views === null || impact.storedLines === null)
    lines.push('The update finds the views to rebuild when it runs.')
  else if (impact.views.length > 0)
    lines.push(
      `Rebuild ${counted(impact.views.length, 'view', 'views')} (${impact.views.join(', ')}) from ${counted(impact.storedLines, 'stored line', 'stored lines')}. Pages that use them show partial data until this ends.`,
    )
  if (impact.collector)
    lines.push(
      impact.collector.from === null
        ? `Install the collector ${impact.collector.to}. It then reads all history once.`
        : `Update the collector from ${impact.collector.from} to ${impact.collector.to}. It then reads all history once.`,
    )
  return lines
}

const highlightView = (highlight: Report['highlights'][number]): HighlightView => ({
  chips: highlight.parts.map((part) => labelOf(PART_LABEL, part)),
  title: highlight.title,
  items: highlight.items,
})

/** The 5 steps with their states. While no job has the id of the `update` request, all 5 wait. */
export function steps(status: OwnerStatus): StepView[] {
  return jobSteps(stepsJob(status)).map(([name, step]) => ({
    step: name,
    label: labelOf(STEP_LABEL, name),
    state: step?.state ?? null,
    stateLabel: step ? labelOf(STATE_LABEL, step.state) : 'Waiting',
    percent: step ? stepPercent(name, step) : null,
    message: step?.message ?? null,
  }))
}

/** The text of the step live region: "<label>: <state>." for each step whose state changed. A percent change says nothing. */
export function stepChanges(before: readonly StepView[], after: readonly StepView[]): string {
  const previous = new Map(before.map((step) => [step.step, step.state]))
  return after
    .filter((step) => (previous.get(step.step) ?? null) !== step.state)
    .map((step) => `${step.label}: ${step.stateLabel}.`)
    .join(' ')
}

/** The hover card of the rail button, or `null` when the button is hidden. */
export function hoverCard(memory: UpdateMemory, now: number): HoverCardView | null {
  const button = railButton(memory)
  const status = memory.status
  if (!button || !status) return null
  const report = status.report
  if (report && (button.state === RailState.Available || button.state === RailState.Blocked)) {
    const shown = report.highlights.slice(0, 3)
    const rest = report.changes - shown.length
    return {
      title: UpdateText.UpdateAvailable,
      meta: metaLine(report, now),
      lines: button.state === RailState.Blocked ? [reasonText(report)] : impactLines(report),
      highlights: shown.map(highlightView),
      more: rest > 0 ? `+${counted(rest, 'more change', 'more changes')}` : null,
    }
  }
  const line = hoverLine(button.state, status)
  return { title: button.label, meta: null, lines: line ? [line] : [], highlights: [], more: null }
}

/** The one line of the hover card in the states other than "Update available". */
function hoverLine(state: RailState, status: OwnerStatus): string | null {
  switch (state) {
    case RailState.Updating: {
      const job = stepsJob(status)
      if (!job) return 'The update starts now.'
      const running = runningStep(job)
      if (!running) return null
      const label = labelOf(STEP_LABEL, running[0])
      const value = stepPercent(...running)
      return value ? `${label}: ${value}` : label
    }
    case RailState.NotStarted:
      return UpdateText.NotStarted
    case RailState.Reload: {
      const to = updatedTo(status)
      return to ? `Updated to ${to}. Reload the page to use it.` : 'Reload the page to use it.'
    }
    case RailState.Failed:
      return status.job?.error ?? UpdateText.LastFailed
    default:
      return null
  }
}

/**
 * The rule for the 3 buttons that send a `POST` ("Update now", "Try again" and "Check for updates").
 * - Disabled while a `POST` runs, a request is `pending` or `delivered`, the job runs, `online` is false, or the last fetch failed (also a 401).
 * - An `update` is also disabled while the report is `blocked`.
 */
export function postDisabled(memory: UpdateMemory, action: UpdateAction, posting: boolean): boolean {
  const status = memory.status
  if (!status || posting) return true
  if (isOpenRequest(status.request) || status.job?.state === JobState.Running) return true
  if (!status.updater.online) return true
  if (memory.last === FetchResult.Failed || memory.last === FetchResult.SignedOut) return true
  return action === UpdateAction.Update && status.report?.state === ReportState.Blocked
}

function control(memory: UpdateMemory, action: DialogAction, posting: boolean): ControlButton {
  const post = ACTION_POST[action]
  const status = memory.status
  const check = action === DialogAction.Check && status?.request?.kind === UpdateAction.Check ? status.request : null
  return {
    action,
    label: check && isOpenRequest(check) ? 'Checking…' : ACTION_LABEL[action],
    disabled: post === null ? false : postDisabled(memory, post, posting),
    note:
      check?.state === RequestState.Expired && status?.updater.online ? 'The check did not start. Try again.' : null,
  }
}

const controls = (buttons: ControlButton[], link: ControlLink | null = null): DialogBlock => ({
  kind: Block.Controls,
  buttons,
  link,
})
const text = (value: string): DialogBlock => ({ kind: Block.Text, text: value })
const command = (value: string): DialogBlock => ({ kind: Block.Command, command: value })
const logBlock = (job: JobSnapshot): DialogBlock[] =>
  job.logTail.length ? [{ kind: Block.Log, lines: job.logTail }] : []
const highlightsBlock = (report: Report): DialogBlock[] =>
  report.highlights.length ? [{ kind: Block.Highlights, highlights: report.highlights.map(highlightView) }] : []

/**
 * The blocked content: the failed job first, the reason, the steps for each cause, "Check for updates", then the highlights.
 * - Each git command is fixed text with no path, so no report text can change a command. A path of `conflicts` shows only in the path list.
 * - `git pull --ff-only` refuses each blocked case, so no text says `./intellagents update`.
 */
function blockedBlocks(memory: UpdateMemory, report: Report, posting: boolean): DialogBlock[] {
  const job = memory.status?.job ?? null
  const blocks: DialogBlock[] = []
  if (job?.state === JobState.Failed) {
    blocks.push({
      kind: Block.Failure,
      text: job.error === null ? UpdateText.LastFailed : `The last update failed: ${job.error}`,
    })
    blocks.push(...logBlock(job))
  }
  blocks.push(text(reasonText(report)))
  if (report.reasonCode === ReasonCode.Conflicts || report.conflicts.length > 0) {
    const listed = report.conflicts.length > 0
    if (listed) blocks.push({ kind: Block.Paths, lines: report.conflicts })
    blocks.push(
      text(
        listed
          ? 'This command puts all your local edits aside, not only these files. Run it in a terminal:'
          : 'This command puts all your local edits aside. Run it in a terminal:',
      ),
      command('git stash push --include-untracked'),
      text(
        `Then click Check for updates. After the update, get your edits back with the command below, then run ./intellagents up so that they take effect again. ${listed ? 'It can stop with conflicts in the files above.' : 'It can stop with conflicts.'} Fix them before the next update.`,
      ),
      command('git stash pop'),
    )
  }
  if (report.ahead > 0)
    blocks.push(
      text(`Put your commits on top of ${report.upstream ?? 'the upstream branch'} in a terminal with this command:`),
      command('git pull --rebase --autostash'),
      text('Then run ./intellagents up.'),
    )
  blocks.push(controls([control(memory, DialogAction.Check, posting)]), ...highlightsBlock(report))
  return blocks
}

/** The connecting or fetch text of the dialog. The first one that applies wins. */
function dialogNotice(memory: UpdateMemory, now: number): string | null {
  if (isConnecting(memory, now)) return 'The app restarts now. This page connects again by itself.'
  if (memory.last === FetchResult.SignedOut) return UpdateText.SignedOut
  if (connectEnded(memory, now))
    return memory.last === FetchResult.NoUpdate
      ? UpdateText.NotRunning
      : 'The app does not answer. Run ./intellagents status in a terminal.'
  if (memory.last === FetchResult.Failed) return UpdateText.NoAnswer
  if (memory.status && !memory.status.updater.online) return UpdateText.NotRunning
  return null
}

function dialogBlocks(memory: UpdateMemory, now: number, posting: boolean): DialogBlock[] {
  const status = memory.status
  if (!status)
    return memory.last === FetchResult.NoUpdate ? [text('The updater did not answer since the app restarted.')] : []
  const { report, job } = status
  const stepsBlock: DialogBlock = { kind: Block.Steps, steps: steps(status) }
  switch (railState(memory)) {
    case RailState.Available: {
      if (!report) return []
      const link = report.compareUrl ? { href: report.compareUrl, label: 'See all changes on GitHub' } : null
      return [
        { kind: Block.Lines, lines: impactLines(report) },
        ...highlightsBlock(report),
        controls([control(memory, DialogAction.UpdateNow, posting)], link),
      ]
    }
    case RailState.Blocked:
      return report ? blockedBlocks(memory, report, posting) : []
    case RailState.Updating:
      return [stepsBlock]
    case RailState.NotStarted:
      return [
        stepsBlock,
        ...(report?.state === ReportState.Blocked
          ? blockedBlocks(memory, report, posting)
          : [text(UpdateText.NotStarted), controls([control(memory, DialogAction.TryAgain, posting)])]),
      ]
    case RailState.Reload: {
      const to = updatedTo(status)
      return [
        stepsBlock,
        ...(to ? [text(`Updated to ${to}.`)] : []),
        controls([control(memory, DialogAction.Reload, posting)]),
      ]
    }
    case RailState.Failed:
      return [
        stepsBlock,
        { kind: Block.Failure, text: job?.error ?? UpdateText.LastFailed },
        ...(job ? logBlock(job) : []),
        controls([control(memory, DialogAction.TryAgain, posting)]),
      ]
    case null:
      return cardLines(memory, now).map(text)
  }
}

/** The dialog on wide screens and the sheet content on a phone. It stays open when the rail button hides. */
export function dialog(memory: UpdateMemory, now: number, posting: boolean): DialogView {
  const button = railButton(memory)
  const report = memory.status?.report ?? null
  const available = button?.state === RailState.Available || button?.state === RailState.Blocked
  return {
    title: available ? UpdateText.UpdateAvailable : (button?.label ?? UpdateText.Update),
    meta: report ? metaLine(report, now) : null,
    notice: dialogNotice(memory, now),
    blocks: dialogBlocks(memory, now, posting),
  }
}

/** The status lines of the Settings card. The dialog shows them too while the rail button is hidden. */
function cardLines(memory: UpdateMemory, now: number): string[] {
  const status = memory.status
  if (!status) return []
  const { report, job } = status
  const lines: string[] = []
  if (!report) lines.push('Waiting for the first report from the updater.')
  else if (report.state === ReportState.Unavailable) lines.push(reasonText(report))
  else {
    if (report.current)
      lines.push(`This checkout is at ${shortSha(report.current.sha)} from ${formatDate(report.current.date)}.`)
    if (report.state === ReportState.Current && report.upstream !== null)
      lines.push(`It has the latest commits of ${report.upstream}.`)
    else if (report.state === ReportState.Available || report.state === ReportState.Blocked)
      lines.push(`${counted(report.changes, 'new change', 'new changes')}.`)
  }
  if (job?.state === JobState.Running) lines.push('An update runs now.')
  else if (job?.state === JobState.Failed) lines.push(UpdateText.LastFailed)
  if (report) {
    lines.push(
      report.fetchedAt === null
        ? 'Not checked yet.'
        : `Last check: ${formatAgo(new Date(report.fetchedAt).toISOString(), now)}.`,
    )
    if (report.fetchError !== null) lines.push(report.fetchError)
  }
  return lines
}

/** The Settings card "Updates", or `null` when it is hidden. "Open update details" shows whenever the rail button shows. */
export function settingsCard(memory: UpdateMemory, now: number, posting: boolean): SettingsCardView | null {
  const status = memory.status
  if (!status) return null
  const failed = memory.last === FetchResult.Failed && !isConnecting(memory, now)
  return {
    notice: memory.last === FetchResult.SignedOut ? UpdateText.SignedOut : failed ? UpdateText.NoAnswer : null,
    offline: status.updater.online ? null : UpdateText.NotRunning,
    lines: cardLines(memory, now),
    openDetails: railState(memory) !== null,
    check: control(memory, DialogAction.Check, posting),
  }
}
