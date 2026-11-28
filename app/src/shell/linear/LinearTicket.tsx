/**
 * Shares ticket previews between transcript links, session chips, and project settings.
 * @packageDocumentation
 */
import './linear-ticket.css'
import {
  ArrowUpRightIcon,
  CircleDashedIcon,
  FlagIcon,
  FolderIcon,
  InfoIcon,
  LayersIcon,
  UserRoundIcon,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useId, useState } from 'react'
import { DetailsTooltip } from '../hovercard/DetailsTooltip'
import { differentLinearWorkspace, linearTicketId, useLinearIssue } from '../../data/linear'
import { safeHttpUrl, ticketUrl, useProjectSettings } from '../../data/project-links'
import { hoverTrigger, useInterest } from '../hovercard/HoverCard'
import { useHoverCards } from '../phone'
import { openSheet } from '../sheet/Sheet'

function Detail({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <span className="linear-ticket-detail">
      {icon}
      <span className="linear-ticket-detail-label">{label}</span>
      <span>{children}</span>
    </span>
  )
}

function TicketContent({
  identifier,
  href,
  inSheet = false,
}: {
  identifier: string
  href?: string | undefined
  inSheet?: boolean
}) {
  const query = useLinearIssue(identifier, true)
  const result = query.data
  const candidate = !query.isError && result?.status === 'available' ? result.issue : null
  const otherWorkspace = candidate && differentLinearWorkspace(href, candidate.url)
  const issue = otherWorkspace ? null : candidate
  const pending = query.isPending
  const explanation = pending
    ? 'Loading ticket details…'
    : query.isError
      ? 'The ticket preview is not available. Open the ticket to read it.'
      : result?.status === 'disconnected'
        ? 'Connect Linear in intelligents Settings to see ticket details.'
        : otherWorkspace || result?.status === 'not_found'
          ? 'This ticket is missing, or your Linear account cannot read it.'
          : 'Linear could not load this ticket. Try again later.'
  return (
    <span className="linear-ticket-content" aria-busy={pending}>
      <span className="linear-ticket-eyebrow">
        <LayersIcon aria-hidden />
        <span>Linear</span>
        <span className="linear-ticket-identifier">{issue?.identifier ?? identifier}</span>
      </span>
      {issue ? (
        <>
          <strong className="linear-ticket-title">{issue.title}</strong>
          <span className="linear-ticket-details">
            {issue.status ? (
              <Detail icon={<CircleDashedIcon aria-hidden />} label="Status">
                {issue.status.name}
              </Detail>
            ) : null}
            {issue.priority ? (
              <Detail icon={<FlagIcon aria-hidden />} label="Priority">
                {issue.priority.label}
              </Detail>
            ) : null}
            {issue.assignee ? (
              <Detail icon={<UserRoundIcon aria-hidden />} label="Assigned to">
                {issue.assignee.name}
              </Detail>
            ) : null}
            {issue.project ? (
              <Detail icon={<FolderIcon aria-hidden />} label="Project">
                {issue.project.name}
              </Detail>
            ) : null}
            {issue.team ? (
              <Detail icon={<LayersIcon aria-hidden />} label="Team">
                {issue.team.name}
              </Detail>
            ) : null}
          </span>
          {inSheet && safeHttpUrl(issue.url) ? (
            <a className="linear-ticket-open" href={issue.url} target="_blank" rel="noreferrer noopener">
              Open in Linear <ArrowUpRightIcon aria-hidden />
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          ) : null}
        </>
      ) : (
        <span className="linear-ticket-message">{explanation}</span>
      )}
    </span>
  )
}

function TicketCardBody({ identifier, href }: { identifier: string; href?: string | undefined }) {
  return (
    <span className="hc-card">
      <TicketContent identifier={identifier} href={href} />
      <span className="linear-ticket-foot">
        Open the ticket for the full details <ArrowUpRightIcon aria-hidden />
      </span>
    </span>
  )
}

function TicketPopover({
  id,
  identifier,
  href,
  anchor,
  onInterest,
}: {
  id: string
  identifier: string
  href?: string | undefined
  anchor: string
  onInterest: () => void
}) {
  const [card, setCard] = useState<HTMLSpanElement | null>(null)
  const [seen, setSeen] = useState(false)
  useInterest(card, () => {
    setSeen(true)
    onInterest()
  })
  return (
    <span
      ref={setCard}
      id={id}
      popover="hint"
      role="tooltip"
      className="hovercard linear-ticket-card"
      data-placement="below"
      style={{ positionAnchor: anchor }}
      onBeforeToggle={(event) => {
        if (event.newState === 'open') setSeen(true)
      }}
    >
      {seen ? <TicketCardBody identifier={identifier} href={href} /> : <span>Ticket details for {identifier}</span>}
    </span>
  )
}

export type LinearTicketLinkProps = ComponentProps<'a'> & { identifier: string }

/** Keeps a link's destination and click action. A separate touch control opens the same preview in the shared sheet. */
export function LinearTicketLink({
  identifier,
  children,
  href,
  className,
  style,
  onFocus,
  onPointerEnter,
  ...props
}: LinearTicketLinkProps) {
  const unique = useId().replace(/[^\w-]/g, '')
  const id = `linear-ticket-${unique}`
  const anchor = `--${id}`
  const canHover = useHoverCards()
  const hover =
    canHover && typeof HTMLButtonElement !== 'undefined' && 'interestForElement' in HTMLButtonElement.prototype
  const [interested, setInterested] = useState(false)
  // Load details before the card's short opening delay.
  const preview = useLinearIssue(identifier, interested)
  const loadPreview = () => {
    setInterested(true)
    if (interested && !preview.isFetching && Date.now() - preview.dataUpdatedAt >= 60_000) void preview.refetch()
  }
  const open = () =>
    openSheet({
      title: identifier,
      content: (
        <span className="linear-ticket-sheet">
          <TicketContent identifier={identifier} href={href} inSheet />
        </span>
      ),
    })
  const trigger = href ? (
    <a
      {...props}
      href={href}
      className={className}
      style={{ ...style, anchorName: anchor }}
      {...(hover ? hoverTrigger(id) : {})}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        if (event.pointerType !== 'touch') loadPreview()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        loadPreview()
      }}
    >
      {children}
    </a>
  ) : (
    <button
      type="button"
      className={className ? `${className} linear-ticket-plain` : 'linear-ticket-plain'}
      onClick={open}
      style={{ ...style, anchorName: anchor }}
      {...(hover ? hoverTrigger(id) : {})}
      onPointerEnter={loadPreview}
      onFocus={loadPreview}
      aria-label={`Ticket details for ${identifier}`}
      aria-haspopup="dialog"
    >
      {children}
    </button>
  )
  if (canHover && !hover) {
    return (
      <DetailsTooltip trigger={trigger} className="linear-ticket-card">
        <TicketCardBody identifier={identifier} href={href} />
      </DetailsTooltip>
    )
  }
  return (
    <span className="linear-ticket">
      {trigger}
      {hover ? (
        <TicketPopover id={id} identifier={identifier} href={href} anchor={anchor} onInterest={loadPreview} />
      ) : href ? (
        <button
          type="button"
          className="linear-ticket-info"
          tabIndex={props.tabIndex}
          aria-label={`Ticket details for ${identifier}`}
          aria-haspopup="dialog"
          onClick={(event) => {
            event.stopPropagation()
            open()
          }}
        >
          <InfoIcon aria-hidden />
        </button>
      ) : null}
    </span>
  )
}

/** Bare IDs become links only for prefixes with a configured Linear URL. */
export function LinearTicketReference({
  identifier,
  children,
  ...props
}: Pick<LinearTicketLinkProps, 'tabIndex' | 'onClick' | 'className'> & { identifier: string; children?: ReactNode }) {
  const { data } = useProjectSettings()
  const prefix = identifier.split('-')[0]
  const settings = data
    ? [data.defaults, ...data.projects.map((project) => project.effective)].find(
        (item) => item.ticket_prefixes.includes(prefix ?? '') && linearTicketId(ticketUrl(item, identifier)),
      )
    : undefined
  const href = settings ? ticketUrl(settings, identifier) : undefined
  if (!href) return <>{children ?? identifier}</>
  return (
    <LinearTicketLink {...props} identifier={identifier} href={href} target="_blank" rel="noreferrer noopener">
      {children ?? identifier}
    </LinearTicketLink>
  )
}
