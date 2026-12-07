import { describe, expect, it } from 'vitest'
import { type JobSnapshot, type OwnerStatus, type Report, statusSchema, type UpdateRequest } from '../../data/update'
import {
  Block,
  dialog,
  DialogAction,
  type DialogBlock,
  EMPTY_MEMORY,
  FetchResult,
  hoverCard,
  impactLines,
  JobState,
  postDisabled,
  railButton,
  RailState,
  reasonText,
  ReasonCode,
  refetchMs,
  remember,
  ReportState,
  RequestState,
  settingsCard,
  stepChanges,
  steps,
  StepState,
  UpdateAction,
  type UpdateMemory,
  UpdateStep,
  UpdateText,
  withRequest,
} from './update-model'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const MINUTE = 60_000
const CONNECT_MS = 90_000
const CONNECTING = 'The app restarts now. This page connects again by itself.'
const NO_ANSWER_AFTER_CONNECT = 'The app does not answer. Run ./intellagents status in a terminal.'

const report = (over: Partial<Report> = {}): Report => ({
  fetchedAt: NOW - 5 * MINUTE,
  fetchError: null,
  state: ReportState.Available,
  reasonCode: null,
  branch: 'main',
  upstream: 'origin/main',
  current: { sha: 'aaaaaaa1111', date: '2026-12-01T10:00:00Z' },
  latest: { sha: 'bbbbbbb2222', date: '2026-12-04T12:00:00Z' },
  ahead: 0,
  changes: 5,
  conflicts: [],
  highlights: [
    {
      title: 'Add the updater',
      parts: ['app', 'install'],
      items: [{ title: 'Rail button', text: 'The rail shows the update.' }],
    },
    { title: 'Faster sweep', parts: ['collector'], items: [] },
    { title: 'Fix a view', parts: ['database'], items: [] },
    { title: 'New area', parts: ['future-part'], items: [] },
  ],
  authors: 2,
  compareUrl: 'https://github.com/acme/tool/compare/aaaaaaa...bbbbbbb',
  impact: { app: true, database: true, views: ['parts', 'media'], storedLines: 1200, collector: null },
  ...over,
})

const job = (over: Partial<JobSnapshot> = {}): JobSnapshot => ({
  id: 'job-1',
  state: JobState.Running,
  steps: {},
  error: null,
  logTail: [],
  ...over,
})

const request = (over: Partial<UpdateRequest> = {}): UpdateRequest => ({
  id: 'job-1',
  kind: UpdateAction.Update,
  state: RequestState.Pending,
  ...over,
})

const OFFLINE = { online: false }

const status = (over: Partial<OwnerStatus> = {}): OwnerStatus => ({
  canUpdate: true,
  report: report(),
  updater: { online: true },
  job: null,
  request: null,
  ...over,
})

const seen = (value: OwnerStatus, memory: UpdateMemory = EMPTY_MEMORY, now = NOW): UpdateMemory =>
  remember(memory, { result: FetchResult.Owner, status: value }, now)
const failed = (memory: UpdateMemory, now = NOW) => remember(memory, { result: FetchResult.Failed }, now)
const noUpdate = (memory: UpdateMemory, now = NOW) => remember(memory, { result: FetchResult.NoUpdate }, now)
const signedOut = (memory: UpdateMemory, now = NOW) => remember(memory, { result: FetchResult.SignedOut }, now)

/** A memory whose first `Status` had no job. */
const fresh = (value: OwnerStatus) => seen(value, seen(status()))
/** The rail state of a `Status` that the page saw first with no job. */
const railState = (value: OwnerStatus) => railButton(fresh(value))?.state ?? null
const noticeOf = (memory: UpdateMemory, now = NOW) => dialog(memory, now, false).notice

const blocksOf = (memory: UpdateMemory, now = NOW) => dialog(memory, now, false).blocks
const textsOf = (blocks: readonly DialogBlock[]) =>
  blocks.flatMap((block) =>
    block.kind === Block.Text || block.kind === Block.Failure
      ? [block.text]
      : block.kind === Block.Command
        ? [block.command]
        : [],
  )
const controlsOf = (blocks: readonly DialogBlock[]) =>
  blocks.flatMap((block) => (block.kind === Block.Controls ? block.buttons : []))

describe('the rail button', () => {
  it('follows the 6 rules in order', () => {
    const running = job({
      steps: { [UpdateStep.Fetch]: { state: StepState.Done }, [UpdateStep.Build]: { state: StepState.Running } },
    })
    expect(railButton(fresh(status({ job: running })))?.label).toBe('Updating…')
    expect(railButton(fresh(status({ job: running })))?.ariaLabel).toBe('Updating: Build and restart the app')
    expect(railButton(fresh(status({ request: request() })))?.label).toBe('Updating…')
    expect(railButton(fresh(status({ request: request({ state: RequestState.Delivered }) })))?.label).toBe('Updating…')
    expect(railButton(fresh(status({ request: request({ state: RequestState.Expired }) })))?.label).toBe(
      'Update did not start',
    )
    expect(railButton(fresh(status({ job: job({ state: JobState.Done }) })))?.label).toBe('Reload to finish')
    expect(
      railButton(
        fresh(status({ report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 1 }) })),
      )?.label,
    ).toBe('Update')
    expect(
      railButton(
        fresh(status({ report: report({ state: ReportState.Current }), job: job({ state: JobState.Failed }) })),
      )?.label,
    ).toBe('Update failed')
    expect(railButton(fresh(status()))?.label).toBe('Update')
  })

  it('takes the first rule when 2 rules are true at once, and shows a blocked report over a failed job', () => {
    expect(railState(status({ job: job(), report: report() }))).toBe(RailState.Updating)
    expect(railState(status({ job: job({ state: JobState.Failed }), report: report() }))).toBe(RailState.Failed)
    expect(
      railState(
        status({ request: request({ state: RequestState.Expired }), report: report({ state: ReportState.Blocked }) }),
      ),
    ).toBe(RailState.NotStarted)
    const blocked = status({
      report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Conflicts }),
      job: job({ state: JobState.Failed, error: 'git pull failed. The git output says why.' }),
    })
    expect(railState(blocked)).toBe(RailState.Blocked)
  })

  it('gives the compact rail the count only, and keeps the full label in aria-label', () => {
    expect(railButton(fresh(status()))).toMatchObject({ compact: '5', ariaLabel: 'Update available, 5 changes' })
    expect(railButton(fresh(status({ report: report({ changes: 1 }) })))).toMatchObject({
      label: 'Update',
      ariaLabel: 'Update available, 1 change',
    })
    for (const value of [
      status({ job: job() }),
      status({ request: request({ state: RequestState.Expired }) }),
      status({ job: job({ state: JobState.Done }) }),
      status({ job: job({ state: JobState.Failed }), report: report({ state: ReportState.Current }) }),
    ])
      expect(railButton(fresh(value))?.compact).toBeNull()
  })

  it('is hidden for current, unavailable and { canUpdate: false }', () => {
    expect(railButton(fresh(status({ report: report({ state: ReportState.Current }) })))).toBeNull()
    expect(
      railButton(fresh(status({ report: report({ state: ReportState.Unavailable, reasonCode: ReasonCode.NotGit }) }))),
    ).toBeNull()
    expect(railButton(noUpdate(EMPTY_MEMORY))).toBeNull()
    expect(railButton(EMPTY_MEMORY)).toBeNull()
  })

  it('shows "Reload to finish" for a job that the page saw running or did not see at its first Status', () => {
    const done = status({
      job: job({ id: 'job-old', state: JobState.Done }),
      report: report({ state: ReportState.Current }),
    })
    expect(railButton(seen(done))).toBeNull()
    expect(railButton(seen(done, seen(done)))).toBeNull()
    const other = status({
      job: job({ id: 'job-new', state: JobState.Done }),
      report: report({ state: ReportState.Current }),
    })
    expect(railButton(seen(other, seen(done)))?.label).toBe('Reload to finish')
    const first = seen(status({ job: job({ id: 'job-old' }) }))
    expect(railButton(seen(done, first))?.label).toBe('Reload to finish')
  })

  it('leaves the rail button as it is for a check request', () => {
    const check = request({ id: 'check-1', kind: UpdateAction.Check })
    expect(railButton(fresh(status({ report: report({ state: ReportState.Current }), request: check })))).toBeNull()
    expect(railButton(fresh(status({ request: check })))?.state).toBe(RailState.Available)
    expect(railButton(fresh(status({ request: { ...check, state: RequestState.Expired } })))?.state).toBe(
      RailState.Available,
    )
  })

  it('keeps a done job and a failed job after the updater restarts', () => {
    const running = seen(status({ job: job() }), seen(status()))
    const restarting = failed(running)
    const done = status({
      job: job({ state: JobState.Done, steps: { [UpdateStep.Fetch]: { state: StepState.Done, to: 'ccccccc' } } }),
    })
    expect(railButton(seen(done, seen(done, restarting)))?.label).toBe('Reload to finish')
    const lost = status({
      job: job({ state: JobState.Failed, error: 'The updater stopped during the update.' }),
      report: report({ state: ReportState.Current }),
    })
    expect(railButton(seen(lost, seen(lost, restarting)))?.label).toBe('Update failed')
  })
})

describe('the hover card', () => {
  it('shows the update, its impact, 3 highlights and the rest of the changes', () => {
    const card = hoverCard(fresh(status()), NOW)
    expect(card).toMatchObject({
      title: 'Update available',
      meta: 'main · bbbbbbb · 2 days ago · 5 changes by 2 people',
      lines: [
        'Rebuild and restart the app. The app is not available for a short time.',
        'Apply database changes.',
        'Rebuild 2 views (parts, media) from 1,200 stored lines. Pages that use them show partial data until this ends.',
      ],
      more: '+2 more changes',
    })
    expect(card?.highlights.map(({ chips, title }) => [chips, title])).toEqual([
      [['App', 'Install'], 'Add the updater'],
      [['Collector'], 'Faster sweep'],
      [['Database'], 'Fix a view'],
    ])
  })

  it('uses the singular in the meta line and the "more" line', () => {
    const single = report({ changes: 1, authors: 1, highlights: [] })
    expect(hoverCard(fresh(status({ report: single })), NOW)).toMatchObject({
      meta: 'main · bbbbbbb · 2 days ago · 1 change by 1 person',
      more: '+1 more change',
    })
    expect(hoverCard(fresh(status({ report: report({ changes: 3 }) })), NOW)?.more).toBeNull()
  })

  it('shows the reason text in place of the impact lines for a blocked report', () => {
    const blocked = report({ state: ReportState.Blocked, reasonCode: ReasonCode.Conflicts, conflicts: ['app/x.ts'] })
    expect(hoverCard(fresh(status({ report: blocked })), NOW)?.lines).toEqual([
      'Local edits change files that the update also changes.',
    ])
  })

  it('shows the button label and one line in the other states', () => {
    const rebuild = job({
      steps: { [UpdateStep.Rebuild]: { state: StepState.Running, done: 2, total: 5 } },
    })
    expect(hoverCard(fresh(status({ job: rebuild })), NOW)).toEqual({
      title: 'Updating…',
      meta: null,
      lines: ['Rebuild changed views: 40%'],
      highlights: [],
      more: null,
    })
    expect(
      hoverCard(fresh(status({ job: job({ steps: { [UpdateStep.Fetch]: { state: StepState.Running } } }) })), NOW)
        ?.lines,
    ).toEqual(['Get the new code'])
    expect(hoverCard(fresh(status({ request: request() })), NOW)?.lines).toEqual(['The update starts now.'])
    expect(hoverCard(fresh(status({ request: request({ state: RequestState.Expired }) })), NOW)?.lines).toEqual([
      'The updater did not start the update.',
    ])
    const done = job({ state: JobState.Done, steps: { [UpdateStep.Fetch]: { state: StepState.Done, to: 'ccccccc' } } })
    expect(hoverCard(fresh(status({ job: done })), NOW)).toMatchObject({
      title: 'Reload to finish',
      lines: ['Updated to ccccccc. Reload the page to use it.'],
    })
    const broken = job({ state: JobState.Failed, error: 'Build and restart the app failed: no space left.' })
    expect(
      hoverCard(fresh(status({ job: broken, report: report({ state: ReportState.Current }) })), NOW),
    ).toMatchObject({
      title: 'Update failed',
      lines: ['Build and restart the app failed: no space left.'],
    })
  })
})

describe('the impact lines', () => {
  it('gives one line for each true fact, in order', () => {
    expect(
      impactLines(
        report({
          impact: {
            app: true,
            database: true,
            views: ['parts'],
            storedLines: 1,
            collector: { from: '0.5.0', to: '0.6.0' },
          },
        }),
      ),
    ).toEqual([
      'Rebuild and restart the app. The app is not available for a short time.',
      'Apply database changes.',
      'Rebuild 1 view (parts) from 1 stored line. Pages that use them show partial data until this ends.',
      'Update the collector from 0.5.0 to 0.6.0. It then reads all history once.',
    ])
    expect(
      impactLines(
        report({
          impact: { app: false, database: false, views: [], storedLines: 0, collector: { from: null, to: '0.6.0' } },
        }),
      ),
    ).toEqual(['Install the collector 0.6.0. It then reads all history once.'])
  })

  it('has no view line for [] and the "finds the views" line for null', () => {
    const base = { app: false, database: false, collector: null }
    expect(impactLines(report({ impact: { ...base, views: [], storedLines: 50 } }))).toEqual([])
    const unknown = ['The update finds the views to rebuild when it runs.']
    expect(impactLines(report({ impact: { ...base, views: null, storedLines: 50 } }))).toEqual(unknown)
    expect(impactLines(report({ impact: { ...base, views: [], storedLines: null } }))).toEqual(unknown)
  })
})

describe('the steps', () => {
  it('labels each step state, and a state that the page does not know by its raw name', () => {
    const value = job({
      steps: {
        [UpdateStep.Fetch]: { state: StepState.Done, to: 'ccccccc' },
        [UpdateStep.Build]: { state: StepState.Running },
        [UpdateStep.Migrate]: { state: 'paused' },
        [UpdateStep.Collector]: { state: StepState.Skipped },
        [UpdateStep.Rebuild]: { state: StepState.Failed, message: 'The rebuild of parts failed.' },
      },
    })
    expect(steps(status({ job: value })).map((step) => [step.label, step.stateLabel, step.message])).toEqual([
      ['Get the new code', 'Done', null],
      ['Build and restart the app', 'Running', null],
      ['Apply database changes', 'paused', null],
      ['Update the collector', 'Skipped', null],
      ['Rebuild changed views', 'Failed', 'The rebuild of parts failed.'],
    ])
  })

  it('shows "Waiting" for all 5 steps while no job has the request id', () => {
    const waiting = ['Waiting', 'Waiting', 'Waiting', 'Waiting', 'Waiting']
    expect(steps(status({ request: request() })).map((step) => step.stateLabel)).toEqual(waiting)
    const old = job({ id: 'job-0', state: JobState.Done, steps: { [UpdateStep.Fetch]: { state: StepState.Done } } })
    expect(
      steps(status({ job: old, request: request({ state: RequestState.Expired }) })).map((step) => step.stateLabel),
    ).toEqual(waiting)
  })

  it('shows the percent of a running rebuild, and the message of a skipped rebuild', () => {
    const running = job({
      steps: { [UpdateStep.Rebuild]: { state: StepState.Running, done: 3, total: 4 } },
    })
    expect(steps(status({ job: running })).at(-1)?.percent).toBe('75%')
    const empty = job({ steps: { [UpdateStep.Rebuild]: { state: StepState.Running, done: 0, total: 0 } } })
    expect(steps(status({ job: empty })).at(-1)?.percent).toBe('100%')
    const note = 'The view keys could not be computed: Code: 62. Run ./intellagents rebuild after a change to a view.'
    const skipped = job({
      state: JobState.Done,
      steps: { [UpdateStep.Rebuild]: { state: StepState.Skipped, message: note } },
    })
    expect(steps(status({ job: skipped })).at(-1)).toMatchObject({
      stateLabel: 'Skipped',
      percent: null,
      message: note,
    })
  })

  it('adds an unknown step after the 5 known steps, with its raw name', () => {
    const value = job({ steps: { verify: { state: StepState.Done } } })
    expect(steps(status({ job: value })).at(-1)?.label).toBe('verify')
  })

  it('says each change of a step state, but not a change of the percent', () => {
    const before = steps(
      status({ job: job({ steps: { [UpdateStep.Rebuild]: { state: StepState.Running, done: 1, total: 4 } } }) }),
    )
    const later = steps(
      status({ job: job({ steps: { [UpdateStep.Rebuild]: { state: StepState.Running, done: 3, total: 4 } } }) }),
    )
    expect(stepChanges(before, later)).toBe('')
    const waiting = steps(status({ request: request() }))
    const started = steps(
      status({
        job: job({
          steps: { [UpdateStep.Fetch]: { state: StepState.Done }, [UpdateStep.Build]: { state: StepState.Running } },
        }),
      }),
    )
    expect(stepChanges(waiting, started)).toBe('Get the new code: Done. Build and restart the app: Running.')
  })
})

describe('connecting', () => {
  const running = seen(
    status({ job: job({ steps: { [UpdateStep.Build]: { state: StepState.Running } } }) }),
    seen(status()),
  )

  it('starts when a fetch fails or answers { canUpdate: false } after a running job, and keeps the last Status', () => {
    for (const memory of [failed(running), noUpdate(running)]) {
      expect(noticeOf(memory)).toBe(CONNECTING)
      expect(memory.status).toBe(running.status)
      expect(railButton(memory)?.ariaLabel).toBe('Updating: Build and restart the app')
    }
  })

  it('starts from a kept update request after a tab switch', () => {
    const kept = seen(status({ request: request({ state: RequestState.Delivered }) }), seen(status()))
    expect(noticeOf(failed(kept, NOW + 5 * MINUTE), NOW + 5 * MINUTE)).toBe(CONNECTING)
  })

  it('does not start on a 401', () => {
    const memory = signedOut(running)
    expect(memory.connectingSince).toBeNull()
    expect(noticeOf(memory)).toBe('Your sign-in ended. Reload the page to sign in again.')
  })

  it('ends when a fetch brings canUpdate: true', () => {
    const back = seen(status({ job: job({ state: JobState.Done }) }), failed(running), NOW + 30_000)
    expect(railButton(back)?.label).toBe('Reload to finish')
    expect(noticeOf(back, NOW + 30_000)).toBeNull()
  })

  it('ends after 90 s with the text for the result of the last fetch, and keeps the last Status', () => {
    const later = NOW + CONNECT_MS
    expect(noticeOf(failed(failed(running), later), later)).toBe(NO_ANSWER_AFTER_CONNECT)
    expect(noticeOf(failed(running), later)).toBe(NO_ANSWER_AFTER_CONNECT)
    const noUpdater = noUpdate(noUpdate(running), later)
    expect(noticeOf(noUpdater, later)).toBe(UpdateText.NotRunning)
    expect(noUpdater.status).not.toBeNull()
  })

  it('does not start again until a fetch brings canUpdate: true', () => {
    const later = NOW + CONNECT_MS + 1
    const lost = failed(failed(running), later)
    expect(failed(lost, later + 5000).connectingSince).toBeNull()
    expect(noticeOf(failed(lost, later + 5000), later + 5000)).toBe(NO_ANSWER_AFTER_CONNECT)
    const back = seen(running.status as OwnerStatus, lost, later + 10_000)
    expect(noticeOf(failed(back, later + 12_000), later + 12_000)).toBe(CONNECTING)
  })

  it('shows "The updater on this computer is not running." while online is false', () => {
    expect(noticeOf(fresh(status({ updater: OFFLINE })))).toBe(UpdateText.NotRunning)
  })

  it('hides the controls after { canUpdate: false } with no update in flight', () => {
    const memory = noUpdate(fresh(status()))
    expect(memory.status).toBeNull()
    expect(railButton(memory)).toBeNull()
    expect(settingsCard(memory, NOW, false)).toBeNull()
    expect(dialog(memory, NOW, false)).toEqual({
      title: 'Update',
      meta: null,
      notice: null,
      blocks: [{ kind: Block.Text, text: 'The updater did not answer since the app restarted.' }],
    })
  })
})

describe('the refetch interval', () => {
  it.each([
    ['{ canUpdate: false }', noUpdate(EMPTY_MEMORY), 60_000],
    ['the owner with nothing to do', fresh(status()), 60_000],
    ['a pending update request', fresh(status({ request: request() })), 2_000],
    [
      'a delivered check request',
      fresh(status({ request: request({ kind: UpdateAction.Check, state: RequestState.Delivered }) })),
      2_000,
    ],
    ['an expired request', fresh(status({ request: request({ state: RequestState.Expired }) })), 60_000],
    ['a running job', fresh(status({ job: job() })), 2_000],
    ['no report yet', fresh(status({ report: null })), 5_000],
    ['connecting', failed(fresh(status({ job: job() }))), 2_000],
  ])('is right for %s', (_name, memory, expected) => {
    expect(refetchMs(memory, NOW)).toBe(expected)
  })

  it('is 10 s after 90 s of connecting', () => {
    const memory = failed(fresh(status({ job: job() })))
    expect(refetchMs(memory, NOW + CONNECT_MS)).toBe(10_000)
  })
})

describe('the rule for the 3 buttons that send a POST', () => {
  it('allows the retry after a failed job', () => {
    const ready = fresh(
      status({ job: job({ state: JobState.Failed }), report: report({ state: ReportState.Current }) }),
    )
    expect(controlsOf(blocksOf(ready))).toEqual([
      { action: DialogAction.TryAgain, label: 'Try again', disabled: false, note: null },
    ])
  })

  it('disables each button while a POST runs, a request is open, the job runs, the updater is offline or the last fetch failed', () => {
    const cases: UpdateMemory[] = [
      fresh(status({ request: request() })),
      fresh(status({ request: request({ kind: UpdateAction.Check, state: RequestState.Delivered }) })),
      fresh(status({ job: job() })),
      fresh(status({ updater: OFFLINE })),
      failed(fresh(status())),
      signedOut(fresh(status())),
    ]
    for (const memory of cases) {
      expect(postDisabled(memory, UpdateAction.Update, false)).toBe(true)
      expect(postDisabled(memory, UpdateAction.Check, false)).toBe(true)
    }
    expect(postDisabled(fresh(status()), UpdateAction.Check, true)).toBe(true)
    expect(postDisabled(EMPTY_MEMORY, UpdateAction.Check, false)).toBe(true)
  })

  it('disables "Update now" and "Try again" while the report is blocked, but not "Check for updates"', () => {
    const blocked = fresh(
      status({ report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 2 }) }),
    )
    expect(postDisabled(blocked, UpdateAction.Update, false)).toBe(true)
    expect(postDisabled(blocked, UpdateAction.Check, false)).toBe(false)
  })

  it('shows the fetch text in the dialog and the card while the last fetch failed', () => {
    const memory = failed(fresh(status()))
    expect(noticeOf(memory)).toBe(UpdateText.NoAnswer)
    expect(settingsCard(memory, NOW, false)?.notice).toBe(UpdateText.NoAnswer)
    expect(settingsCard(signedOut(fresh(status())), NOW, false)?.notice).toBe(UpdateText.SignedOut)
  })
})

describe('the dialog', () => {
  it('shows the impact, all highlights, "Update now" and the GitHub link for an available update', () => {
    const view = dialog(fresh(status()), NOW, false)
    expect(view.title).toBe('Update available')
    expect(view.meta).toBe('main · bbbbbbb · 2 days ago · 5 changes by 2 people')
    expect(view.blocks.map((block) => block.kind)).toEqual([Block.Lines, Block.Highlights, Block.Controls])
    const highlights = view.blocks[1]
    expect(highlights?.kind === Block.Highlights && highlights.highlights.map((item) => item.title)).toEqual([
      'Add the updater',
      'Faster sweep',
      'Fix a view',
      'New area',
    ])
    expect(highlights?.kind === Block.Highlights && highlights.highlights[0]?.items).toEqual([
      { title: 'Rail button', text: 'The rail shows the update.' },
    ])
    expect(view.blocks[2]).toEqual({
      kind: Block.Controls,
      buttons: [{ action: DialogAction.UpdateNow, label: 'Update now', disabled: false, note: null }],
      link: { href: 'https://github.com/acme/tool/compare/aaaaaaa...bbbbbbb', label: 'See all changes on GitHub' },
    })
    const noLink = blocksOf(fresh(status({ report: report({ compareUrl: null }) }))).at(-1)
    expect(noLink?.kind === Block.Controls && noLink.link).toBeNull()
  })

  it('gives the stash steps for conflicts, with fixed commands that a forged path cannot change', () => {
    const forged = ["it's.txt", 'back\\slash', '$(rm -rf ~)', 'a path with spaces']
    const blocked = report({ state: ReportState.Blocked, reasonCode: ReasonCode.Conflicts, conflicts: forged })
    const blocks = blocksOf(fresh(status({ report: blocked })))
    expect(blocks.map((block) => block.kind)).toEqual([
      Block.Text,
      Block.Paths,
      Block.Text,
      Block.Command,
      Block.Text,
      Block.Command,
      Block.Controls,
      Block.Highlights,
    ])
    expect(blocks[1]).toEqual({ kind: Block.Paths, lines: forged })
    expect(textsOf(blocks)).toEqual([
      'Local edits change files that the update also changes.',
      'This command puts all your local edits aside, not only these files. Run it in a terminal:',
      'git stash push --include-untracked',
      'Then click Check for updates. After the update, get your edits back with the command below, then run ./intellagents up so that they take effect again. It can stop with conflicts in the files above. Fix them before the next update.',
      'git stash pop',
    ])
    expect(controlsOf(blocks).map((button) => button.label)).toEqual(['Check for updates'])
    const unlisted = blocksOf(fresh(status({ report: { ...blocked, conflicts: [] } })))
    expect(unlisted.some((block) => block.kind === Block.Paths)).toBe(false)
    expect(textsOf(unlisted)).toContain('This command puts all your local edits aside. Run it in a terminal:')
  })

  it('gives the rebase step for local commits, and the conflicts too when both apply', () => {
    const ahead = report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 2 })
    expect(textsOf(blocksOf(fresh(status({ report: ahead }))))).toEqual([
      'This checkout has 2 commits that are not on origin/main.',
      'Put your commits on top of origin/main in a terminal with this command:',
      'git pull --rebase --autostash',
      'Then run ./intellagents up.',
    ])
    const both = report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 1, conflicts: ['app/x.ts'] })
    const texts = textsOf(blocksOf(fresh(status({ report: both }))))
    expect(texts[0]).toBe('This checkout has 1 commit that is not on origin/main.')
    expect(texts).toContain('git stash push --include-untracked')
    expect(texts).toContain('git pull --rebase --autostash')
  })

  it('shows the failed job first in a blocked update, with no "Update now" and no "Try again"', () => {
    const blocked = status({
      report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 1 }),
      job: job({
        state: JobState.Failed,
        error: 'git pull failed. The git output says why.',
        logTail: ['fatal: Not possible to fast-forward'],
      }),
    })
    const blocks = blocksOf(fresh(blocked))
    expect(blocks[0]).toEqual({
      kind: Block.Failure,
      text: 'The last update failed: git pull failed. The git output says why.',
    })
    expect(blocks[1]).toEqual({ kind: Block.Log, lines: ['fatal: Not possible to fast-forward'] })
    expect(controlsOf(blocks).map((button) => button.action)).toEqual([DialogAction.Check])
    expect(textsOf(blocks).join(' ')).not.toContain('./intellagents update')
  })

  it('shows the steps while the update runs, did not start, is done or failed, with the content of each state', () => {
    const kinds = (memory: UpdateMemory) => blocksOf(memory).map((block) => block.kind)
    expect(kinds(fresh(status({ job: job() })))).toEqual([Block.Steps])
    const expired = fresh(status({ request: request({ state: RequestState.Expired }) }))
    expect(textsOf(blocksOf(expired))).toEqual(['The updater did not start the update.'])
    expect(controlsOf(blocksOf(expired)).map((button) => button.label)).toEqual(['Try again'])
    const done = fresh(
      status({
        job: job({ state: JobState.Done, steps: { [UpdateStep.Fetch]: { state: StepState.Done, to: 'ccccccc' } } }),
      }),
    )
    expect(textsOf(blocksOf(done))).toEqual(['Updated to ccccccc.'])
    expect(controlsOf(blocksOf(done))).toEqual([
      { action: DialogAction.Reload, label: 'Reload the page', disabled: false, note: null },
    ])
    const broken = fresh(
      status({
        report: report({ state: ReportState.Current }),
        job: job({ state: JobState.Failed, error: 'boom', logTail: ['line 1'] }),
      }),
    )
    expect(kinds(broken)).toEqual([Block.Steps, Block.Failure, Block.Log, Block.Controls])
    expect(dialog(broken, NOW, false).title).toBe('Update failed')
  })

  it('shows the blocked content in place of "Try again" after an expired request', () => {
    const expired = fresh(
      status({
        request: request({ state: RequestState.Expired }),
        report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Conflicts }),
      }),
    )
    const blocks = blocksOf(expired)
    expect(blocks[0]?.kind).toBe(Block.Steps)
    expect(textsOf(blocks)).not.toContain('The updater did not start the update.')
    expect(controlsOf(blocks).map((button) => button.action)).toEqual([DialogAction.Check])
  })

  it('shows the status lines of the card when the rail button is hidden', () => {
    const current = fresh(status({ report: report({ state: ReportState.Current, changes: 0 }) }))
    const view = dialog(current, NOW, false)
    expect(view.title).toBe('Update')
    expect(view.meta).toBe('main · bbbbbbb · 2 days ago')
    expect(textsOf(view.blocks)).toEqual([
      'This checkout is at aaaaaaa from Dec 1, 2026.',
      'It has the latest commits of origin/main.',
      'Last check: 5 minutes ago.',
    ])
    expect(controlsOf(view.blocks)).toEqual([])
  })
})

describe('the Settings card', () => {
  it('still shows the last report while the updater is offline', () => {
    const card = settingsCard(fresh(status({ updater: OFFLINE })), NOW, false)
    expect(card).toMatchObject({
      offline: UpdateText.NotRunning,
      lines: ['This checkout is at aaaaaaa from Dec 1, 2026.', '5 new changes.', 'Last check: 5 minutes ago.'],
      openDetails: true,
    })
    expect(card?.check.disabled).toBe(true)
  })

  it('shows each report state', () => {
    expect(settingsCard(fresh(status({ report: null })), NOW, false)?.lines).toEqual([
      'Waiting for the first report from the updater.',
    ])
    const unavailable = report({
      state: ReportState.Unavailable,
      reasonCode: ReasonCode.Detached,
      current: null,
      latest: null,
    })
    expect(settingsCard(fresh(status({ report: unavailable })), NOW, false)?.lines).toEqual([
      'This checkout is not on a branch.',
      'Last check: 5 minutes ago.',
    ])
    const fetchError = 'fatal: unable to access the remote'
    const current = report({ state: ReportState.Current, fetchedAt: null, fetchError })
    expect(settingsCard(fresh(status({ report: current })), NOW, false)).toMatchObject({
      lines: [
        'This checkout is at aaaaaaa from Dec 1, 2026.',
        'It has the latest commits of origin/main.',
        'Not checked yet.',
        fetchError,
      ],
      openDetails: false,
    })
    expect(settingsCard(fresh(status({ report: report({ changes: 1 }) })), NOW, false)?.lines).toContain(
      '1 new change.',
    )
    const blocked = settingsCard(
      fresh(status({ report: report({ state: ReportState.Blocked, reasonCode: ReasonCode.Ahead, ahead: 1 }) })),
      NOW,
      false,
    )
    expect(blocked).toMatchObject({ openDetails: true })
    expect(blocked?.lines).toContain('5 new changes.')
  })

  it('shows a running update and a failed update', () => {
    expect(settingsCard(fresh(status({ job: job() })), NOW, false)?.lines).toContain('An update runs now.')
    const afterFailure = settingsCard(
      fresh(status({ report: report({ state: ReportState.Current }), job: job({ state: JobState.Failed }) })),
      NOW,
      false,
    )
    expect(afterFailure?.lines).toContain('The last update failed.')
    expect(afterFailure?.openDetails).toBe(true)
  })

  it('labels the check button "Checking…" during a check, and says when the check did not start', () => {
    const check = request({ id: 'check-1', kind: UpdateAction.Check })
    expect(settingsCard(fresh(status({ request: check })), NOW, false)?.check).toEqual({
      action: DialogAction.Check,
      label: 'Checking…',
      disabled: true,
      note: null,
    })
    const expired = { ...check, state: RequestState.Expired }
    expect(settingsCard(fresh(status({ request: expired })), NOW, false)?.check).toEqual({
      action: DialogAction.Check,
      label: 'Check for updates',
      disabled: false,
      note: 'The check did not start. Try again.',
    })
    expect(settingsCard(fresh(status({ request: expired, updater: OFFLINE })), NOW, false)?.check.note).toBeNull()
  })

  it('shows no fetch text during connecting', () => {
    expect(settingsCard(failed(fresh(status({ job: job() }))), NOW, false)?.notice).toBeNull()
  })
})

describe('the reason texts', () => {
  it.each([
    [ReasonCode.NotGit, {}, 'This folder is not a git checkout.'],
    [ReasonCode.Detached, {}, 'This checkout is not on a branch.'],
    [ReasonCode.NoUpstream, { branch: 'topic' }, 'The branch topic has no upstream branch.'],
    [ReasonCode.Ahead, { ahead: 3 }, 'This checkout has 3 commits that are not on origin/main.'],
    [ReasonCode.Ahead, { ahead: 1 }, 'This checkout has 1 commit that is not on origin/main.'],
    [ReasonCode.Conflicts, {}, 'Local edits change files that the update also changes.'],
    ['future-code', {}, 'The updater cannot update this checkout.'],
    [null, {}, 'The updater cannot update this checkout.'],
  ])('gives the text of %s', (code, over, expected) => {
    expect(reasonText(report({ reasonCode: code, ...over }))).toBe(expected)
  })
})

describe('unknown enum values', () => {
  it('parses a Status with unknown values, and drops a report that fails the schema', () => {
    const raw = {
      canUpdate: true,
      report: { ...report({ state: 'future-state', reasonCode: 'future-code' }), extra: 1 },
      updater: { seenAt: NOW, online: true, collector: null },
      job: job({ state: 'future-job-state', steps: { future: { state: 'future-step-state' } } }),
      request: request({ kind: 'future-kind', state: 'future-request-state' }),
    }
    const parsed = statusSchema.parse(raw)
    expect(parsed.canUpdate && parsed.report?.state).toBe('future-state')
    const broken = statusSchema.parse({ ...raw, report: { state: ReportState.Available } })
    expect(broken.canUpdate && broken.report).toBeNull()
    expect(broken.canUpdate && broken.updater.online).toBe(true)
    expect(statusSchema.parse({ canUpdate: false })).toEqual({ canUpdate: false })
  })

  it('maps unknown values to their raw names or fallbacks', () => {
    expect(railButton(fresh(status({ report: report({ state: 'future-state' }) })))).toBeNull()
    expect(railButton(fresh(status({ request: request({ kind: 'future-kind' }) })))?.state).toBe(RailState.Available)
    const card = hoverCard(
      fresh(status({ report: report({ changes: 4, highlights: report().highlights.slice(3) }) })),
      NOW,
    )
    expect(card?.highlights.map((highlight) => highlight.chips)).toEqual([['future-part']])
    expect(
      railButton(
        fresh(status({ job: job({ state: 'future-job-state' }), report: report({ state: ReportState.Current }) })),
      ),
    ).toBeNull()
  })
})

describe('the page memory', () => {
  it('puts the request of a 200 POST into the shown Status', () => {
    const memory = withRequest(fresh(status()), request())
    expect(memory.status?.request).toEqual(request())
    expect(railButton(memory)?.label).toBe('Updating…')
    expect(withRequest(EMPTY_MEMORY, request())).toBe(EMPTY_MEMORY)
  })
})
