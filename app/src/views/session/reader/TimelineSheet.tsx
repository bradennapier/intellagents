import { InfoIcon, ListOrderedIcon, RotateCwIcon } from 'lucide-react'
import { type CSSProperties, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatNumber, LOCALE, oneLine, parseTime } from '../../../data/format'
import { Sheet, SheetSize } from '../../../shell/sheet/Sheet'
import { countOf } from '../plural'
import { isWorkflow, spawnMap, type TreeNode } from '../tree-model'
import { loadEvents, loadTurns, loadTurnTexts } from './Timeline'
import { EventBody, MarkKey, TextState, TurnBody } from './TimelineCards'
import {
  collapseRuns,
  EventKind,
  type EventRow,
  ListRowKind,
  listRows,
  loadedRange,
  MARK_LOOK,
  MarkKind,
  railColors,
  RailScope,
  type TurnRow,
  type TurnText,
} from './timeline-model'
import { PAGE_SIZE, pageCount, type TranscriptWindow } from './transcript-model'

/** The list's colors: the rail's `--tl-<kind>` tokens, so the swatches match the rail and the anatomy legend. */
const LIST_STYLE = railColors() as CSSProperties

const time = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' })
const dayTime = new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The clock time of `ts`, with the date when it is not the day of `start` (a session can run for days). */
function clockText(ts: string, start: number): string {
  const at = parseTime(ts)
  if (!Number.isFinite(at)) return ''
  return Number.isFinite(start) && new Date(at).toDateString() === new Date(start).toDateString()
    ? time.format(at)
    : dayTime.format(at)
}

/** The card that the sheet shows in place of the list (second level, with a back button). */
type Detail =
  | { kind: typeof ListRowKind.Turn; index: number }
  | { kind: typeof ListRowKind.Compaction; event: EventRow }
  | null

export interface TimelineSheetProps {
  node: TreeNode
  nodes: readonly TreeNode[]
  /** The reader's loaded pages: the "Loaded pages" scope and the current-turn mark. */
  loaded: TranscriptWindow
  /** The reader's part jump: loads the page when needed, scrolls, focuses and pulses the part. The rail's marks use the same jump. */
  goToN: (n: number) => unknown
  /** The part at the top of the transcript now. The sheet marks its turn and scrolls it into view on open. */
  readingN: () => number
}

/**
 * The timeline on touch screens and windows under 900 px (mobile/MOBILE.md "Session page" item 4): a "Timeline" button in the reader bar that opens the rail's model as a list in the sheet.
 * - One row per turn (number, time, prompt start, counts of tool calls, errors, commits and subagents), with each compaction as a divider ({@link listRows}).
 * - A tap on a row closes the sheet and jumps with the reader's `goToN`, as a click on a rail mark does, also to a page that is not loaded.
 * - The info button of a row shows the rail card's content ({@link TurnBody}, {@link EventBody}) as a second level of the sheet.
 * - The legend and the "Whole session" or "Loaded pages" choice are at the top.
 *
 * <agent>
 * - No new data: the turns, events and texts come from the rail's loaders (`Timeline.tsx`), which share cached queries with the rail and the anatomy chart.
 * - Nothing loads before the first open. The turn texts (`texts=1`) are a large read, so they load on open, and the rows show without a prompt until then.
 * - The jump runs after the dialog's `close` event: the sheet returns focus to this button in that event, and the jump must then move focus to the part.
 * - The reader renders this only where the rail does not render (`useRailFits`), so the desktop with a rail never shows it.
 * </agent>
 */
export function TimelineButton({ node, nodes, loaded, goToN, readingN }: TimelineSheetProps) {
  const [open, setOpen] = useState(false)
  /** True from the first open on: the list mounts (and loads) only then. */
  const [wanted, setWanted] = useState(false)
  const [detail, setDetail] = useState<Detail>(null)
  const [reading, setReading] = useState(0)
  const data = useTimelineData(node, wanted)
  const subagents = useMemo(() => spawnMap(nodes), [nodes])
  const start = parseTime(node.first_ts)
  const turn = detail?.kind === ListRowKind.Turn ? data.turns?.[detail.index] : undefined

  const onOpen = () => {
    setReading(readingN())
    setDetail(null)
    setWanted(true)
    setOpen(true)
  }
  /** Closes the sheet, then jumps once the dialog has closed and returned focus. */
  const jumpTo = (n: number, event: MouseEvent<HTMLElement>) => {
    const dialog = event.currentTarget.closest('dialog')
    if (dialog) dialog.addEventListener('close', () => void goToN(n), { once: true })
    setOpen(false)
    if (!dialog) void goToN(n)
  }

  const title = turn
    ? `Turn ${formatNumber(turn.turn)}`
    : detail?.kind === ListRowKind.Compaction
      ? MARK_LOOK[MarkKind.Compaction].text
      : 'Timeline'
  return (
    <>
      <button
        type="button"
        className="icon-button timeline-button"
        aria-label="Timeline"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      >
        <ListOrderedIcon aria-hidden />
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        size={SheetSize.Full}
        className="timeline-sheet"
        onBack={detail ? () => setDetail(null) : undefined}
      >
        {!wanted ? null : detail ? (
          <div className="tls-detail" style={LIST_STYLE}>
            {turn ? (
              <TurnBody
                row={turn}
                start={start}
                text={data.texts?.get(turn.turn)}
                textState={data.textState}
                subagents={subagents}
                inSheet
              />
            ) : null}
            {detail.kind === ListRowKind.Compaction ? (
              <EventBody
                mark={{
                  key: `c${detail.event.n}`,
                  kind: EventKind.Compaction,
                  events: [detail.event],
                  n: detail.event.n,
                  last: detail.event.n,
                  start: 0,
                  end: 0,
                }}
                total={data.total || node.parts}
                start={start}
                inSheet
              />
            ) : null}
            <button
              type="button"
              className="text-button tls-go"
              onClick={(event) =>
                jumpTo(turn ? turn.n : detail.kind === ListRowKind.Compaction ? detail.event.n : 1, event)
              }
            >
              {turn ? `Go to turn ${formatNumber(turn.turn)}` : 'Go to the compaction'}
            </button>
          </div>
        ) : (
          <TimelineList
            loaded={loaded}
            data={data}
            reading={reading}
            start={start}
            subagents={subagents}
            onJump={jumpTo}
            onDetail={setDetail}
          />
        )}
      </Sheet>
    </>
  )
}

interface ListData {
  turns: TurnRow[] | null
  events: EventRow[]
  total: number
  failed: boolean
  retry: () => void
  texts: ReadonlyMap<number, TurnText> | null
  textState: TextState
}

/** The rail's turns and events of `node`, then the turn texts, from the first time `enabled` is true. */
function useTimelineData(node: TreeNode, enabled: boolean): ListData {
  const [rows, setRows] = useState<{ turns: TurnRow[]; events: EventRow[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [texts, setTexts] = useState<ReadonlyMap<number, TurnText> | null>(null)
  const [textState, setTextState] = useState<TextState>(TextState.Idle)
  const nodeId = node.session_id
  useEffect(() => {
    if (!enabled) return
    let live = true
    setFailed(false)
    Promise.all([loadTurns(nodeId), loadEvents(nodeId)]).then(
      ([turns, events]) => live && setRows({ turns, events }),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [enabled, nodeId, attempt])
  useEffect(() => {
    if (!enabled || textState !== TextState.Idle) return
    setTextState(TextState.Loading)
    loadTurnTexts(nodeId).then(
      (map) => {
        setTexts(map)
        setTextState(TextState.Ready)
      },
      () => setTextState(TextState.Failed),
    )
  }, [enabled, nodeId, textState])
  return {
    turns: rows?.turns ?? null,
    events: rows?.events ?? [],
    total: rows?.turns[0]?.total || rows?.events[0]?.total || node.parts,
    failed,
    retry: () => setAttempt((count) => count + 1),
    texts,
    textState,
  }
}

interface TimelineListProps {
  loaded: TranscriptWindow
  data: ListData
  /** The part at the top of the transcript when the sheet opened. */
  reading: number
  start: number
  subagents: ReadonlyMap<string, TreeNode>
  onJump: (n: number, event: MouseEvent<HTMLElement>) => void
  onDetail: (detail: Detail) => void
}

function TimelineList({ loaded, data, reading, start, subagents, onJump, onDetail }: TimelineListProps) {
  const [scope, setScope] = useState<RailScope>(RailScope.Session)
  const listRef = useRef<HTMLOListElement>(null)
  const total = Math.max(1, data.total)
  const pages = pageCount(total)
  const hasWindow = loaded.first >= 0
  const window_ = hasWindow ? loadedRange(loaded.first, loaded.last, PAGE_SIZE, total) : { from: 1, to: total }
  const narrow = scope === RailScope.Loaded && pages > 1 && hasWindow
  const range = narrow ? window_ : { from: 1, to: total }
  /** One Workflow call per run, as on the rail, so a resumed run counts once. */
  const events = useMemo(
    () =>
      collapseRuns(data.events, (call) => {
        const child = subagents.get(call)
        return child && isWorkflow(child) ? child.session_id : undefined
      }),
    [data.events, subagents],
  )
  const rows = useMemo(
    () => (data.turns ? listRows(data.turns, events, range) : []),
    [data.turns, events, range.from, range.to],
  )
  /** The turn that holds the part at the top of the transcript. */
  const current = data.turns?.findLast((row) => row.first_n <= reading)?.turn

  /**
   * On open and on a scope change: the current turn comes to the middle of the list.
   * - Scrolls only the sheet body. `scrollIntoView` also scrolled the dialog box (its `overflow: hidden` still scrolls by script), and the title row left the screen.
   */
  useLayoutEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>('[aria-current]')
    const body = row?.closest<HTMLElement>('.sheet-body')
    if (!row || !body) return
    body.scrollTop +=
      row.getBoundingClientRect().top - body.getBoundingClientRect().top - (body.clientHeight - row.offsetHeight) / 2
  }, [rows.length > 0, scope])

  if (data.failed) {
    return (
      <div className="sheet-pad">
        <p>The timeline did not load.</p>
        <button type="button" className="text-button" onClick={data.retry}>
          <RotateCwIcon aria-hidden />
          Load it again
        </button>
      </div>
    )
  }
  const windowText = `parts ${formatNumber(window_.from)} to ${formatNumber(window_.to)}`
  return (
    <div className="tls" style={LIST_STYLE}>
      <div className="tls-top">
        {pages > 1 ? (
          <div className="tls-scope" role="group" aria-label="The list shows">
            <button type="button" aria-pressed={!narrow} onClick={() => setScope(RailScope.Session)}>
              Whole session
            </button>
            <button
              type="button"
              aria-pressed={narrow}
              disabled={!hasWindow}
              onClick={() => setScope(RailScope.Loaded)}
            >
              Loaded pages
            </button>
          </div>
        ) : null}
        <p className="tls-note">
          {narrow
            ? `The loaded pages, ${windowText} of ${formatNumber(total)}.`
            : `The whole session, ${formatNumber(total)} parts${pages > 1 ? ` on ${formatNumber(pages)} pages` : ''}.`}{' '}
          Select a turn to go to it.
        </p>
        <ul className="tls-legend" aria-label="Legend">
          <li>
            <MarkKey kind={MarkKind.Compaction} />
            {MARK_LOOK[MarkKind.Compaction].text}
          </li>
          <li>
            <MarkKey kind={MarkKind.Error} />
            {MARK_LOOK[MarkKind.Error].text}
          </li>
          <li>
            <MarkKey kind={MarkKind.Commit} />
            {MARK_LOOK[MarkKind.Commit].text}
          </li>
          <li>
            <MarkKey kind={MarkKind.Spawn} />
            Subagent
          </li>
          <li>
            <MarkKey kind={MarkKind.Workflow} />
            {MARK_LOOK[MarkKind.Workflow].text}
          </li>
        </ul>
        {data.textState === TextState.Loading ? (
          <p className="tls-note">Loading the prompts.</p>
        ) : data.textState === TextState.Failed ? (
          <p className="tls-note">The prompts did not load.</p>
        ) : null}
      </div>
      {data.turns === null ? (
        <p className="sheet-pad t-muted">Loading the timeline.</p>
      ) : rows.length === 0 ? (
        <p className="sheet-pad t-muted">This transcript has no turns.</p>
      ) : (
        <ol ref={listRef} className="tls-list">
          {rows.map((item) =>
            item.kind === ListRowKind.Compaction ? (
              <li key={`c${item.event.n}`} className="tls-divider">
                <button type="button" className="tls-jump" onClick={(event) => onJump(item.event.n, event)}>
                  <MarkKey kind={MarkKind.Compaction} />
                  <span className="tls-divider-text">
                    {MARK_LOOK[MarkKind.Compaction].text}, part {formatNumber(item.event.n)}
                    {item.event.ts ? `, ${clockText(item.event.ts, start)}` : ''}
                  </span>
                </button>
                {item.event.text ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Details of the compaction at part ${formatNumber(item.event.n)}`}
                    onClick={() => onDetail({ kind: ListRowKind.Compaction, event: item.event })}
                  >
                    <InfoIcon aria-hidden />
                  </button>
                ) : null}
              </li>
            ) : (
              <li
                key={`t${item.index}`}
                className="tls-row"
                aria-current={item.row.turn === current ? 'location' : undefined}
              >
                <button type="button" className="tls-jump" onClick={(event) => onJump(item.row.n, event)}>
                  <span className="tls-num">{formatNumber(item.row.turn)}</span>
                  <span className="tls-main">
                    <span className="tls-time">
                      <span className="visually-hidden">Turn {formatNumber(item.row.turn)}, </span>
                      {clockText(item.row.ts, start)}
                    </span>
                    {data.texts?.get(item.row.turn)?.prompt ? (
                      <span className="tls-prompt">{oneLine(data.texts.get(item.row.turn)!.prompt, 240)}</span>
                    ) : null}
                    <span className="tls-counts">
                      <span>{countOf(item.row.tool_calls, 'tool call', 'tool calls')}</span>
                      {item.row.errors ? (
                        <span data-kind={EventKind.Error}>
                          <MarkKey kind={MarkKind.Error} />
                          {countOf(item.row.errors, 'error', 'errors')}
                        </span>
                      ) : null}
                      {item.commits ? (
                        <span>
                          <MarkKey kind={MarkKind.Commit} />
                          {countOf(item.commits, 'commit', 'commits')}
                        </span>
                      ) : null}
                      {item.subagents ? (
                        <span>
                          <MarkKey kind={MarkKind.Spawn} />
                          {countOf(item.subagents, 'subagent', 'subagents')}
                        </span>
                      ) : null}
                      {item.workflows ? (
                        <span>
                          <MarkKey kind={MarkKind.Workflow} />
                          {countOf(item.workflows, 'workflow run', 'workflow runs')}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Details of turn ${formatNumber(item.row.turn)}`}
                  onClick={() => onDetail({ kind: ListRowKind.Turn, index: item.index })}
                >
                  <InfoIcon aria-hidden />
                </button>
              </li>
            ),
          )}
        </ol>
      )}
    </div>
  )
}
