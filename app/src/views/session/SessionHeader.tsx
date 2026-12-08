import type { CSSProperties, ReactNode } from 'react'
import { formatCompact, formatNumber, formatRate, formatSeconds, formatTime, parseTime, prUrl } from '../../data/format'
import { GlossaryTerm } from '../../data/glossary'
import { freshTokens, sumTokenParts, TOKEN_PARTS, type TokenParts } from '../../data/token-parts'
import { harnessLabel } from '../../gallery/format'
import { usePhone } from '../../shell/phone'
import { Tip } from '../../shell/tip/Tip'
import { OriginChip } from '../../shell/tokens/tokens'
import { LinearTicketLink } from '../../shell/linear/LinearTicket'
import { linearTicketId } from '../../data/linear'
import { ticketUrl, useProjectSettings } from '../../data/project-links'
import { countOf } from './plural'
import {
  countsLabel,
  distinct,
  durationSeconds,
  isLinkedSession,
  NodeKind,
  nodeCounts,
  type TreeNode,
} from './tree-model'

/** Chips shown before the rest folds into "N more", in the details list. */
const CHIPS_SHOWN = 8
/** Chips of each kind shown in the compact chip row under the title. */
const HEADER_CHIPS_SHOWN = 4
/** Chips shown on a phone before "N more", tickets and pull requests together (mobile/MOBILE.md "Session page" item 1). */
const PHONE_CHIPS_SHOWN = 2

function Chips({
  values,
  link,
  shown = CHIPS_SHOWN,
  ticket = false,
}: {
  values: readonly string[]
  link?: (value: string) => string | null
  shown?: number
  ticket?: boolean
}) {
  const chip = (value: string) => {
    const url = link?.(value)
    if (ticket && (!url || linearTicketId(url)))
      return (
        <LinearTicketLink
          key={value}
          identifier={value}
          href={url ?? undefined}
          className="chip"
          target="_blank"
          rel="noreferrer noopener"
        >
          {value}
        </LinearTicketLink>
      )
    return url ? (
      <a key={value} className="chip" href={url} target="_blank" rel="noreferrer noopener">
        {value}
      </a>
    ) : (
      <span key={value} className="chip">
        {value}
      </span>
    )
  }
  if (values.length <= shown) return <>{values.map(chip)}</>
  return (
    <>
      {values.slice(0, shown).map(chip)}
      <details className="more-chips">
        <summary>{formatNumber(values.length - shown)} more</summary>
        {values.slice(shown).map(chip)}
      </details>
    </>
  )
}

function Item({ term, tip, children }: { term: string; tip?: string; children: ReactNode }) {
  const empty = children === '' || children === null || children === undefined
  return (
    <div>
      <dt>
        {term}
        {tip ? (
          <>
            {' '}
            <Tip term={tip} />
          </>
        ) : null}
      </dt>
      <dd>{empty ? <span className="t-muted">None</span> : children}</dd>
    </div>
  )
}

/** A share as "5.1%", and "<0.1%" for a part that is not 0 but rounds to it. */
const share = (fraction: number): string => (fraction > 0 && fraction < 0.001 ? '<0.1%' : formatRate(fraction))

/** The token row of the header: a stacked bar of the four parts, then each value with its share. The exact count is in each value's tooltip. */
function TokenRow({ parts, label }: { parts: TokenParts; label: string }) {
  const sum = TOKEN_PARTS.reduce((total, part) => total + parts[part.key], 0)
  return (
    <div className="token-row">
      <span className="token-row-label">{label}</span>
      <span className="tok-bar token-row-bar" aria-hidden="true">
        {TOKEN_PARTS.map((part) => (
          <span
            key={part.key}
            className="tok-seg"
            style={
              { '--w': `${sum ? (parts[part.key] / sum) * 100 : 0}%`, '--c': `var(${part.color})` } as CSSProperties
            }
          />
        ))}
      </span>
      <ul className="token-row-values" aria-label={label}>
        {TOKEN_PARTS.map((part) => (
          <li
            key={part.key}
            style={{ '--c': `var(${part.color})` } as CSSProperties}
            title={`${part.text}: ${formatNumber(parts[part.key])} tokens`}
          >
            <span className="tok-swatch" aria-hidden="true" />
            <span className="token-row-name">{part.text}</span>
            <span className="token-row-value">{formatCompact(parts[part.key])}</span>
            {sum ? <span className="token-row-share">{share(parts[part.key] / sum)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The header of a Workflow run node: one line under the title with the main session, the agents, the phases and the duration (trace F6).
 * - No token row: the run's Gantt is the content, and it must start high on the page.
 */
export function WorkflowHeader({ run, mainLink }: { run: TreeNode; mainLink: ReactNode }) {
  const duration = durationSeconds(run)
  return (
    <div className="session-head">
      <ul className="session-facts workflow-facts">
        <li>In {mainLink}</li>
        <li>{countOf(run.agents, 'agent', 'agents')}</li>
        {run.phases.length ? <li>{countOf(run.phases.length, 'phase', 'phases')}</li> : null}
        {duration !== null ? <li>Duration {formatSeconds(duration)}</li> : null}
      </ul>
    </div>
  )
}

/**
 * The session header (the old `renderSessionHead`, `explorer/public/reader.js:96`), compact (spec unified-explorer U9, reader audit R1 and R16). It describes the node on screen:
 * - the main session: chips, facts and tokens of the whole tree. The token label says that subagents are included;
 * - any other node (subagent, workflow agent, linked session): that node's own chips, facts and tokens. The main session is a link in the page's breadcrumb;
 * - on a phone: the first 2 chips of tickets and pull requests together, then "N more";
 * - one facts line with the harness, model, elapsed time, the agents below the main session (main session only), tool calls and errors;
 * - the token breakdown and secondary metadata in "Session details".
 * <agent>A Workflow run node uses {@link WorkflowHeader} instead. `SessionPage` picks one.</agent>
 */
export function SessionHeader({ node, nodes }: { node: TreeNode; nodes: readonly TreeNode[] }) {
  const { settingsFor, labelFor } = useProjectSettings()
  const project = labelFor(node.project)
  const ticketLink = (value: string) => ticketUrl(settingsFor(node.project), value) ?? null
  const isTop = !node.tree_parent
  const scope = isTop ? nodes : [node]
  const sum = (pick: (item: TreeNode) => number) => scope.reduce((total, item) => total + pick(item), 0)
  const counts = nodeCounts(scope)
  const below = counts.subagents + counts.workflows + counts.sessions
  const first = scope.reduce((min, item) => (item.first_ts && item.first_ts < min ? item.first_ts : min), node.first_ts)
  const last = scope.reduce((max, item) => (item.last_ts > max ? item.last_ts : max), node.last_ts)
  const tickets = distinct(scope, (item) => item.tickets)
  const mentions = distinct(scope, (item) => item.ticket_mentions).filter((ticket) => !tickets.includes(ticket))
  const prs = distinct(scope, (item) => item.pr_refs)
  const parts = sumTokenParts(scope)
  const requests = sum((item) => item.requests)
  const context = requests ? (parts.input_tokens + parts.cache_read_tokens + parts.cache_write_tokens) / requests : 0
  const elapsed = (parseTime(last) - parseTime(first)) / 1000
  const phone = usePhone()
  const tokenLabel = !isTop
    ? `Tokens of this ${isLinkedSession(node) ? 'session' : node.node_kind === NodeKind.WorkflowAgent ? 'agent' : 'subagent'}`
    : below
      ? `Tokens, with ${countsLabel(counts)} included`
      : 'Tokens'
  const calls = sum((item) => item.tool_calls)
  const errors = sum((item) => item.tool_errors)
  return (
    <div className="session-head">
      <ul className="session-facts">
        {node.harness ? <li>{harnessLabel(node.harness)}</li> : null}
        {node.model ? <li className="session-model">{node.model}</li> : null}
        {Number.isFinite(elapsed) && elapsed > 0 ? <li>{formatSeconds(elapsed)}</li> : null}
        {isTop && below > 0 ? <li className="session-agents">{countsLabel(counts)}</li> : null}
        {calls ? <li>{countOf(calls, 'tool call', 'tool calls')}</li> : null}
        {errors ? <li className="session-error-count">{countOf(errors, 'error', 'errors')}</li> : null}
      </ul>
      <div className="session-chips">
        {node.origin || node.automation ? (
          <span className="session-origin">
            <OriginChip origin={node.origin} automation={node.automation} /> <Tip term={GlossaryTerm.Origin} />
          </span>
        ) : null}
        {phone ? (
          <Chips
            values={[...tickets, ...prs]}
            ticket
            link={(value) => (prs.includes(value) ? prUrl(value) : ticketLink(value))}
            shown={PHONE_CHIPS_SHOWN}
          />
        ) : (
          <>
            <Chips values={tickets} ticket link={ticketLink} shown={HEADER_CHIPS_SHOWN} />
            <Chips values={prs} link={prUrl} shown={HEADER_CHIPS_SHOWN} />
          </>
        )}
      </div>
      <details className="disclose session-details">
        <summary>{isTop ? 'Session details' : 'Details'}</summary>
        <TokenRow parts={parts} label={tokenLabel} />
        <dl className="meta-grid">
          <Item term="Project" tip={GlossaryTerm.Project}>
            {node.project ? <span title={project.title}>{project.text}</span> : ''}
          </Item>
          <Item term="Worktree" tip={GlossaryTerm.Worktree}>
            {node.worktree}
          </Item>
          <Item term="Branch">{node.git_branch}</Item>
          <Item term="Folder">{node.cwd ? <span className="mono">{node.cwd}</span> : ''}</Item>
          <Item term="Host" tip={GlossaryTerm.Host}>
            {node.host}
          </Item>
          <Item term="Harness and client" tip={GlossaryTerm.Client}>
            {[node.harness ? harnessLabel(node.harness) : '', node.client].filter(Boolean).join(', ')}
          </Item>
          <Item term="Model">{node.model}</Item>
          <Item term="Tickets" tip={GlossaryTerm.Ticket}>
            {tickets.length ? <Chips values={tickets} ticket link={ticketLink} /> : ''}
          </Item>
          <Item term="Tickets named in prompts">
            {mentions.length ? <Chips values={mentions} ticket link={ticketLink} /> : ''}
          </Item>
          <Item term="Pull requests" tip={GlossaryTerm.Pr}>
            {prs.length ? <Chips values={prs} link={prUrl} /> : ''}
          </Item>
          <Item term="Started">
            <time dateTime={first}>{formatTime(first)}</time>
          </Item>
          <Item term="Last activity">
            <time dateTime={last}>{formatTime(last)}</time>
            {Number.isFinite(elapsed) ? ` (${formatSeconds(elapsed)} after the start)` : null}
          </Item>
          {isTop ? (
            <Item term="Subagents" tip={GlossaryTerm.Subagents}>
              {formatNumber(counts.subagents)}
            </Item>
          ) : null}
          {counts.workflows ? <Item term="Workflow runs">{formatNumber(counts.workflows)}</Item> : null}
          {counts.sessions ? <Item term="Linked sessions">{formatNumber(counts.sessions)}</Item> : null}
          <Item term="Prompts">{formatNumber(sum((item) => item.prompts))}</Item>
          <Item term="Tool calls" tip={GlossaryTerm.ToolCalls}>
            {formatNumber(sum((item) => item.tool_calls))},{' '}
            {countOf(
              sum((item) => item.tool_errors),
              'error',
              'errors',
            )}
          </Item>
          <Item term="Requests" tip={GlossaryTerm.Requests}>
            {formatNumber(requests)}, average context {formatCompact(context)} tokens
          </Item>
          {TOKEN_PARTS.map((part) => (
            <Item key={part.key} term={`${part.text}, exact`}>
              {formatNumber(parts[part.key])} tokens
            </Item>
          ))}
          <Item term="Fresh tokens" tip={GlossaryTerm.FreshTokens}>
            {formatCompact(freshTokens(parts))}
          </Item>
          <Item term="Session ID">
            <span className="mono">{node.session_id}</span>
          </Item>
        </dl>
      </details>
    </div>
  )
}
