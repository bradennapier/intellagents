import './agents.css'
import { Link } from '@tanstack/react-router'
import { createContext, type ReactNode, useContext, useId, useState } from 'react'
import { flushSync } from 'react-dom'
import { formatCompact, formatNumber, formatSeconds } from '../../data/format'
import { type SessionCard, StarterKind } from '../../data/session-cards'
import { SessionLink } from '../../data/session-links'
import {
  HoverCard,
  HoverCardContent,
  type HoverCardContentProps,
  type HoverFoot,
  hoverTrigger,
  openHoverCardSheet,
} from '../hovercard/HoverCard'
import { DetailsTooltip } from '../hovercard/DetailsTooltip'
import { useHoverCards } from '../phone'
import {
  type AgentSegment,
  agentSegments,
  agentsTitle,
  type AgentsSegment,
  mainText,
  programName,
  runSeconds,
  SegmentKind,
  segmentName,
  shortModel,
  unusualProvider,
  workflowsText,
  workflowsTitle,
} from './agent-line-model'
import { HarnessMark, ModelMark, WorkflowMark } from './AgentMarks'

/** The most run blocks of the workflow card (2, as the prototype: a hover card gets only the space below its anchor, and more runs cut off its footer). The card ends with "N more". */
const RUNS_MAX = 2

/** Where a click on a segment goes: the session, or for the workflows the newest run as a tree node (`?node=wf_…`). */
interface SegmentTarget {
  sessionId: string
  node?: string
}

interface SegmentCard {
  content: HoverCardContentProps
  /** The body for the sheet: the hover body plus a link to {@link SegmentTarget}. The hover card holds nothing clickable. */
  sheetBody: () => ReactNode
  foot: HoverFoot
  target: SegmentTarget
}

const SESSION_FOOT: HoverFoot = { pointer: 'Click to open the session', keyboard: 'Enter to open the session' }
const RUN_FOOT: HoverFoot = { pointer: 'Click to open the newest run', keyboard: 'Enter to open the newest run' }

/** A model name as the card shows it: the short name, "Synthetic message" for `<synthetic>`, "No model name" for `''`. */
const cardModel = (model: string): string => (model === '' ? 'No model name' : shortModel(model))

function MainBody({ card }: { card: SessionCard }) {
  return (
    <table className="agent-table">
      <thead>
        <tr>
          <th scope="col">Model</th>
          <th scope="col" className="num">
            Requests
          </th>
          <th scope="col" className="num">
            Fresh tokens
          </th>
        </tr>
      </thead>
      <tbody>
        {card.main.models.map((use) => (
          <tr key={use.model}>
            <th scope="row">
              <ModelMark harness={card.main.harness} model={use.model} /> {cardModel(use.model)}
            </th>
            <td className="num">{formatNumber(use.requests)}</td>
            <td className="num">{formatCompact(use.fresh_tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ProgramMarks({ programs }: Pick<AgentsSegment, 'programs'>) {
  return (
    <span className="agent-mark-stack" aria-hidden="true">
      {programs.map(({ harness, model }) => (
        <span key={harness}>
          <HarnessMark harness={harness} model={model} />
        </span>
      ))}
    </span>
  )
}

function AgentsBody({ card, segment }: { card: SessionCard; segment: AgentsSegment }) {
  return (
    <>
      <dl className="agent-program-counts">
        {segment.programs.map(({ harness, nodes, model }) => (
          <div key={harness}>
            <dt>
              <HarnessMark harness={harness} model={model} /> {programName(harness)}
            </dt>
            <dd>{formatNumber(nodes)}</dd>
          </div>
        ))}
      </dl>
      {card.child_model_usage?.length ? (
        <table className="agent-table">
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">Provider</th>
              <th scope="col">Model</th>
              <th scope="col" className="num">
                Requests
              </th>
            </tr>
          </thead>
          <tbody>
            {card.child_model_usage.map((use) => (
              <tr key={JSON.stringify([use.harness, use.provider, use.model])}>
                <th scope="row">{programName(use.harness)}</th>
                <td>{use.provider || 'Unknown'}</td>
                <td title={use.model}>
                  <ModelMark harness={use.harness} model={use.model} /> {shortModel(use.model)}
                </td>
                <td className="num">{formatNumber(use.requests)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="agent-more">No model requests recorded.</p>
      )}
    </>
  )
}

function WorkflowsBody({ runs }: { runs: readonly SessionCard['workflows'][number][] }) {
  return (
    <ul className="agent-runs">
      {runs.slice(0, RUNS_MAX).map((run) => {
        const seconds = runSeconds(run)
        return (
          <li key={run.run_id}>
            <p className="agent-run-name">{run.name || run.run_id}</p>
            <dl className="agent-run-dl">
              <dt>Agents</dt>
              <dd>
                {formatNumber(run.agents)}
                {run.failed_agents > 0 ? (
                  <span className="agent-failed">, {formatNumber(run.failed_agents)} failed</span>
                ) : null}
              </dd>
              <dt>Fresh tokens</dt>
              <dd>{formatCompact(run.fresh_tokens)}</dd>
              {seconds > 0 ? (
                <>
                  <dt>Duration</dt>
                  <dd>{formatSeconds(seconds)}</dd>
                </>
              ) : null}
              {run.models.length ? (
                <>
                  <dt>Models</dt>
                  <dd>
                    {run.models
                      .map(
                        (use) =>
                          `${use.model === '(none)' ? 'no requests' : shortModel(use.model)} (${formatNumber(use.agents)})`,
                      )
                      .join(', ')}
                  </dd>
                </>
              ) : null}
              {run.phases.length ? (
                <>
                  <dt>Phases</dt>
                  <dd>{run.phases.join(', ')}</dd>
                </>
              ) : null}
            </dl>
          </li>
        )
      })}
    </ul>
  )
}

/** One summary pair of a card: the value, then its label ("66 agents"). `alert`: a failure count above 0. */
interface SummaryPair {
  value: string
  label: string
  alert?: boolean
}

/**
 * The body of every agent card (spec v01 section 5): the summary pairs as a `<dl>`, the content, and a footer line.
 * - Each pair keeps `dt` before `dd` in the source (the `<dl>` rule); CSS shows the value first.
 * - `link` is set only in the sheet: the hover card holds nothing clickable, and its own footer says what a click does.
 */
function CardBody({
  pairs,
  children,
  foot,
  link,
}: {
  pairs: readonly SummaryPair[]
  children: ReactNode
  foot?: string | undefined
  link?: ReactNode
}) {
  return (
    <div className="agent-card">
      <dl className="agent-sum">
        {pairs.map((pair) => (
          <div key={pair.label} {...(pair.alert ? { 'data-alert': '' } : {})}>
            <dt>{pair.label}</dt>
            <dd>{pair.value}</dd>
          </div>
        ))}
      </dl>
      {children}
      {foot || link ? (
        <footer className="agent-foot">
          {foot}
          {foot && link ? ' ' : null}
          {link}
        </footer>
      ) : null}
    </div>
  )
}

/** The text of the sheet link: what {@link SegmentTarget} opens. */
function SheetLink({ target }: { target: SegmentTarget }) {
  return (
    <Link
      to="/session/$id"
      params={{ id: target.sessionId }}
      search={target.node ? { node: target.node } : {}}
      className="agent-sheet-link"
    >
      {target.node ? 'Open the newest run' : 'Open the session'}
    </Link>
  )
}

/** The card of one segment: the same content for the hover card and the sheet. The summary pairs replace the card's stat row. */
export function segmentCard(card: SessionCard, segment: AgentSegment): SegmentCard {
  const sessionId = card.session_id
  const buildCard = (
    title: string,
    pairs: SummaryPair[],
    content: () => ReactNode,
    target: SegmentTarget,
    foot: HoverFoot,
    more?: string,
    meta?: string,
  ): SegmentCard => ({
    content: {
      title,
      icon:
        segment.kind === SegmentKind.Workflows ? (
          <WorkflowMark />
        ) : segment.kind === SegmentKind.Agents ? (
          <ProgramMarks programs={segment.programs} />
        ) : (
          <HarnessMark harness={segment.harness} model={segment.models[0]?.model ?? ''} />
        ),
      ...(meta ? { meta } : {}),
      body: () => (
        <CardBody pairs={pairs} foot={more}>
          {content()}
        </CardBody>
      ),
    },
    sheetBody: () => (
      <CardBody pairs={pairs} foot={more} link={<SheetLink target={target} />}>
        {content()}
      </CardBody>
    ),
    foot,
    target,
  })
  if (segment.kind === SegmentKind.Main) {
    const provider = unusualProvider(segment.harness, card.main.provider)
    const requests = card.main.models.reduce((total, use) => total + use.requests, 0)
    const fresh = card.main.models.reduce((total, use) => total + use.fresh_tokens, 0)
    return buildCard(
      `Main agent: ${programName(segment.harness)}`,
      [
        { value: formatNumber(requests), label: requests === 1 ? 'request' : 'requests' },
        { value: formatCompact(fresh), label: 'fresh tokens' },
      ],
      () => (card.main.models.length ? <MainBody card={card} /> : <p className="agent-more">No stored request.</p>),
      { sessionId },
      SESSION_FOOT,
      undefined,
      provider ? `Through ${provider}` : undefined,
    )
  }
  if (segment.kind === SegmentKind.Agents) {
    return buildCard(
      agentsTitle(segment),
      [{ value: formatCompact(segment.fresh_tokens), label: 'fresh tokens' }],
      () => <AgentsBody segment={segment} card={card} />,
      { sessionId },
      SESSION_FOOT,
    )
  }
  const agents = segment.runs.reduce((total, run) => total + run.agents, 0)
  const failed = segment.runs.reduce((total, run) => total + run.failed_agents, 0)
  const fresh = segment.runs.reduce((total, run) => total + run.fresh_tokens, 0)
  const newest = segment.runs[0]?.run_id
  const moreRuns = segment.runs.length - RUNS_MAX
  return buildCard(
    workflowsTitle(segment.runs.length),
    [
      { value: formatNumber(agents), label: agents === 1 ? 'agent' : 'agents' },
      { value: formatCompact(fresh), label: 'fresh tokens' },
      ...(failed > 0 ? [{ value: formatNumber(failed), label: 'failed', alert: true }] : []),
    ],
    () => <WorkflowsBody runs={segment.runs} />,
    newest ? { sessionId, node: newest } : { sessionId },
    newest ? RUN_FOOT : SESSION_FOOT,
    moreRuns > 0 ? `${formatNumber(moreRuns)} more ${moreRuns === 1 ? 'run' : 'runs'}.` : undefined,
  )
}

interface AgentCardsValue {
  /** The id of the one shared hover card, or `''` where hover cards do not render. */
  cardId: string
}

const AgentCards = createContext<AgentCardsValue>({ cardId: '' })

/** The data attributes that tell the shared card which segment has interest. */
const SESSION_ATTR = 'data-agent-session'
const SEGMENT_ATTR = 'data-agent-segment'

/**
 * One shared hover card for every agent line inside it (the `onInterest` pattern of `HoverCard.tsx`), so a page of 100 rows has one popover, not 300.
 * - `cards` is the map of {@link useSessionCards}. A trigger whose card is not loaded keeps the card closed.
 * - Where hover cards do not render (touch), it renders only its children: each segment then opens the sheet.
 * <agent>Each segment trigger carries `data-agent-session` (the card key) and `data-agent-segment` (the index in {@link agentSegments}). Keep them in step with {@link AgentLine}.</agent>
 */
export function AgentCardHost({
  cards,
  children,
}: {
  cards: ReadonlyMap<string, SessionCard> | undefined
  children: ReactNode
}) {
  const hover = useHoverCards()
  const id = useId()
  const [subject, setSubject] = useState<SegmentCard | null>(null)
  const cardId = hover ? `agent-card-${id}` : ''
  return (
    <AgentCards.Provider value={{ cardId }}>
      {children}
      {hover ? (
        <HoverCard
          id={cardId}
          title={subject?.content.title ?? ''}
          icon={subject?.content.icon}
          {...(subject?.content.meta ? { meta: subject.content.meta } : {})}
          stats={subject?.content.stats ?? []}
          {...(subject?.content.body ? { body: subject.content.body } : {})}
          foot={subject?.foot ?? SESSION_FOOT}
          onInterest={(source, event) => {
            const card = cards?.get(source.getAttribute(SESSION_ATTR) ?? '')
            const segment = card ? agentSegments(card)[Number(source.getAttribute(SEGMENT_ATTR))] : undefined
            if (!card || !segment) {
              event.preventDefault()
              return
            }
            flushSync(() => setSubject(segmentCard(card, segment)))
          }}
        />
      ) : null}
    </AgentCards.Provider>
  )
}

/** The visible content of one item: the mark, then the model, the combined subagent count, or the workflow count. */
function SegmentText({ segment }: { segment: AgentSegment }) {
  if (segment.kind === SegmentKind.Main) {
    const { model, more } = mainText(segment)
    return (
      <>
        {segment.models.length > 0 ? <span className="agent-seg-program">{programName(segment.harness)}</span> : null}
        <span className="agent-seg-model">{model}</span>
        {more > 0 ? <span className="agent-seg-more">+{more}</span> : null}
      </>
    )
  }
  if (segment.kind === SegmentKind.Agents) {
    return (
      <>
        <ProgramMarks programs={segment.programs} />
        <span>{agentsTitle(segment)}</span>
      </>
    )
  }
  return (
    <>
      <WorkflowMark />
      <span>{workflowsText(segment.runs.length)}</span>
    </>
  )
}

/**
 * The agent line of a session row (spec v05 section 2): items of mark and text with no box, that read "who led, then who did the work", then "started by" and the starter's title.
 * - With a pointer that hovers, each segment is a link (the session, or the newest workflow run) that opens the shared card of {@link AgentCardHost} on hover and focus.
 * - On touch each segment is a button that opens the same content in the sheet, with the link at its end.
 * - `card` undefined: the cards still load. The line keeps its height with an empty block.
 */
export function AgentLine({ card }: { card: SessionCard | undefined }) {
  const { cardId } = useContext(AgentCards)
  if (!card) return <div className="agent-line" data-pending="" aria-hidden="true" />
  const segments = agentSegments(card)
  const starter = card.started_by
  return (
    <div className="agent-line">
      <span className="agent-segs">
        {segments.map((segment, index) => {
          const name = segmentName(segment)
          const props = { className: 'agent-seg', 'data-kind': segment.kind, 'aria-label': name }
          if (cardId) {
            const { target, content, foot } = segmentCard(card, segment)
            const native = segment.kind !== SegmentKind.Agents && 'interestForElement' in HTMLButtonElement.prototype
            const trigger = (
              <Link
                key={segment.kind}
                to="/session/$id"
                params={{ id: target.sessionId }}
                search={target.node ? { node: target.node } : {}}
                {...props}
                {...(native ? hoverTrigger(cardId, false) : {})}
                {...{ [SESSION_ATTR]: card.session_id, [SEGMENT_ATTR]: String(index) }}
              >
                <SegmentText segment={segment} />
              </Link>
            )
            return native ? (
              trigger
            ) : (
              <DetailsTooltip key={segment.kind} trigger={trigger}>
                <HoverCardContent {...content} inertBody={false} footer={foot.pointer} />
              </DetailsTooltip>
            )
          }
          return (
            <button
              key={index}
              type="button"
              aria-haspopup="dialog"
              {...props}
              onClick={() => {
                const { content, sheetBody } = segmentCard(card, segment)
                openHoverCardSheet({ ...content, body: sheetBody })
              }}
            >
              <SegmentText segment={segment} />
            </button>
          )
        })}
      </span>
      {starter ? (
        <span className="agent-starter">
          <span>{starter.kind === StarterKind.Continuation ? 'continued from' : 'started by'}</span>
          <SessionLink
            sessionId={starter.root_session_id || starter.session_id}
            className="agent-starter-link"
            title={starter.title}
          />
        </span>
      ) : null}
    </div>
  )
}
