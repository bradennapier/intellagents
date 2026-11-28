import { Link } from '@tanstack/react-router'
import { ArrowUpRightIcon } from 'lucide-react'
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { formatNumber } from '../../data/format'
import { type ProjectLinkSettings, prLabel, prUrl, ticketUrl } from '../../data/project-links'
import { useHoverCards } from '../../shell/phone'
import { closeSheet, openSheet } from '../../shell/sheet/Sheet'
import { fitCount, pullRequestValue } from './context-line-model'
import { EmptyValue } from '../../shell/results/EmptyValue'
import { LinearTicketLink } from '../../shell/linear/LinearTicket'
import { linearTicketId } from '../../data/linear'

/** The links of a session, from its card. */
export interface SessionLinks {
  tickets: readonly string[]
  /** The tickets come from the prompts, not from the branch: a weaker chip. */
  promptTickets: boolean
  /** Own repository pull requests (`owner/repo#123`), newest first, 5 at most. */
  prRefs: readonly string[]
  prCount: number
  /** Pull requests of other repositories, 10 at most. */
  otherRefs: readonly string[]
  otherCount: number
  tags: readonly string[]
  settings: ProjectLinkSettings
  /** `owner/name` or a URL of the project repository, for {@link prLabel}. */
  projectRepo: string
}

/** The group that a panel lists: the full list behind the "+N" of one value, or the links to other repositories. */
const PanelGroup = {
  Tickets: 'tickets',
  PullRequests: 'pull-requests',
  Tags: 'tags',
  Others: 'others',
} as const
type PanelGroup = (typeof PanelGroup)[keyof typeof PanelGroup]

const PANEL_TITLE: Readonly<Record<PanelGroup, string>> = {
  [PanelGroup.Tickets]: 'Tickets',
  [PanelGroup.PullRequests]: 'Pull requests',
  [PanelGroup.Tags]: 'Tags',
  [PanelGroup.Others]: 'Links to other repositories',
}

const NEW_TAB = <span className="visually-hidden"> (opens in a new tab)</span>

/** One external link of the panel, or plain text when the helper gave no URL. */
function PanelLink({ href, label, onPick }: { href: string | undefined; label: string; onPick: () => void }) {
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" onClick={onPick}>
      {label}
      {NEW_TAB}
    </a>
  ) : (
    <span>{label}</span>
  )
}

/**
 * The full list of one group: the same content in the popover (mouse) and in the sheet (touch).
 * - The pull request group also lists the links to other repositories, because its "+N" counts them.
 * - `onPick` closes the popover or the sheet: a tag link changes only the search, which does not close the sheet.
 */
function LinksPanel({ links, group, onPick }: { links: SessionLinks; group: PanelGroup; onPick: () => void }) {
  const section = (label: string | null, items: ReactNode[], note?: string) =>
    items.length ? (
      <section className="sr-links-section">
        {label ? <h4>{label}</h4> : null}
        <ul>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
        {note ? <p className="sr-links-note">{note}</p> : null}
      </section>
    ) : null
  const older = (count: number, shown: number) =>
    count > shown ? `${formatNumber(count - shown)} older ones are in the session.` : undefined
  const others = (label: string | null) =>
    section(
      label,
      links.otherRefs.map((ref) => <PanelLink key={ref} href={prUrl(ref)} label={ref} onPick={onPick} />),
      older(links.otherCount, links.otherRefs.length),
    )
  return (
    <div className="sr-links">
      <h3 className="sr-links-title">{PANEL_TITLE[group]}</h3>
      {group === PanelGroup.Tickets
        ? section(
            null,
            links.tickets.map((ticket) => (
              <TicketChip key={ticket} href={ticketUrl(links.settings, ticket)} label={ticket} onClick={onPick} panel />
            )),
            links.promptTickets ? 'A prompt names these tickets, not the branch.' : undefined,
          )
        : null}
      {group === PanelGroup.PullRequests ? (
        <>
          {section(
            null,
            links.prRefs.map((ref) => (
              <PanelLink key={ref} href={prUrl(ref)} label={prLabel(ref, links.projectRepo)} onPick={onPick} />
            )),
            older(links.prCount, links.prRefs.length),
          )}
          {others('Links to other repositories')}
        </>
      ) : null}
      {group === PanelGroup.Tags
        ? section(
            null,
            links.tags.map((tag) => (
              <Link key={tag} to="/sessions" search={{ tag }} onClick={onPick}>
                #{tag}
              </Link>
            )),
          )
        : null}
      {group === PanelGroup.Others ? others(null) : null}
    </div>
  )
}

/** A ticket or pull request chip: one quiet border, a link in a new tab when the helper gave a URL. */
function LinkChip({
  href,
  label,
  title,
  weak = false,
}: {
  href: string | undefined
  label: string
  title?: string
  weak?: boolean
}) {
  const mark = weak ? { 'data-weak': '' } : {}
  if (!href) {
    return (
      <span className="chip sr-chip" title={title} {...mark}>
        {label}
      </span>
    )
  }
  return (
    <a className="chip sr-chip" href={href} target="_blank" rel="noreferrer" title={title} {...mark}>
      {label}
      <ArrowUpRightIcon className="sr-chip-arrow" aria-hidden />
      {NEW_TAB}
    </a>
  )
}

function TicketChip({
  href,
  label,
  title,
  weak = false,
  panel = false,
  onClick,
}: {
  href: string | undefined
  label: string
  title?: string
  weak?: boolean
  panel?: boolean
  onClick?: () => void
}) {
  if (href && !linearTicketId(href))
    return panel ? (
      <PanelLink href={href} label={label} onPick={onClick ?? (() => {})} />
    ) : (
      <LinkChip href={href} label={label} {...(title ? { title } : {})} weak={weak} />
    )
  return (
    <LinearTicketLink
      identifier={label}
      href={href}
      className={panel ? undefined : 'chip sr-chip'}
      target="_blank"
      rel="noreferrer noopener"
      title={title}
      data-weak={weak ? '' : undefined}
      onClick={onClick}
    >
      {label}
      {href ? NEW_TAB : null}
    </LinearTicketLink>
  )
}

/** One item of a list value: its key, its node, and how many links it stands for in "+N" when it hides. */
interface ListItem {
  key: string
  node: ReactNode
  links: number
}

/**
 * How many items of a list value fit on its one line with "+N" ({@link fitCount}).
 * - The item widths are measured once per set of items, before paint. A width change of the value recounts from those widths, so the row never changes height.
 */
function useFitCount(ref: RefObject<HTMLElement | null>, itemsKey: string, total: number, moreAlways: boolean): number {
  const widths = useRef<{ key: string; list: number[] } | null>(null)
  const [fit, setFit] = useState<{ key: string; count: number } | null>(null)
  const recount = useCallback(() => {
    const element = ref.current
    if (!element || widths.current?.key !== itemsKey) return
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const count = fitCount(widths.current.list, {
      width: element.clientWidth,
      used: 0,
      gap: parseFloat(getComputedStyle(element).columnGap) || 0,
      lines: 1,
      more: 2 * rem,
      moreAlways,
    })
    setFit((previous) => (previous?.key === itemsKey && previous.count === count ? previous : { key: itemsKey, count }))
  }, [ref, itemsKey, moreAlways])

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    if (widths.current?.key !== itemsKey) {
      widths.current = {
        key: itemsKey,
        list: [...element.querySelectorAll<HTMLElement>(':scope > [data-item]')].map((item) => item.offsetWidth),
      }
    }
    recount()
  }, [ref, itemsKey, recount])

  useEffect(() => {
    const element = ref.current
    if (!element) return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      recount()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, recount])

  return fit?.key === itemsKey ? fit.count : total
}

/** The trigger props of a control that opens a panel: the popover with a mouse, the sheet on touch. */
type OpenPanel = (group: PanelGroup, anchor: string) => Record<string, unknown>

/** The value of a list pair: the items that fit, then "+N" for the rest and for `extra` links that have no item. The empty value ({@link EmptyValue}) when there is nothing. */
function ListValue({
  items,
  extra,
  group,
  open,
}: {
  items: readonly ListItem[]
  extra: number
  group: PanelGroup
  open: OpenPanel
}) {
  const ref = useRef<HTMLElement>(null)
  const anchor = `--more-${useId().replace(/[^\w-]/g, '')}`
  const itemsKey = items.map((item) => item.key).join('\n')
  const shown = useFitCount(ref, itemsKey, items.length, extra > 0)
  const hidden = items.slice(shown).reduce((total, item) => total + item.links, 0) + extra
  return (
    <dd ref={ref} className="sr-list">
      {items.length === 0 && extra === 0 ? <EmptyValue /> : null}
      {items.map((item, index) => (
        <span key={item.key} className="sr-item" data-item="" hidden={index >= shown}>
          {item.node}
        </span>
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          className="sr-more"
          aria-label={`${formatNumber(hidden)} more: ${PANEL_TITLE[group]}`}
          {...open(group, anchor)}
        >
          +{formatNumber(hidden)}
        </button>
      ) : null}
    </dd>
  )
}

/** One pair of the list: the label and its value. */
function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="results-prop">
      <dt>{label}</dt>
      {children}
    </div>
  )
}

export interface SessionPropertiesProps {
  /** The project value: the filter link and the repository mark, or the empty value. From the list row. */
  project: ReactNode
  branch: string
  host: string
  /** `null` while the cards load: the list values show a quiet placeholder. */
  links: SessionLinks | null
}

/** "3 links to other repositories": the Pull requests value of a session that links only to other repositories. It cuts with an ellipsis; the full text is in its `title`. */
const othersText = (count: number): string =>
  `${formatNumber(count)} ${count === 1 ? 'link' : 'links'} to other repositories`

const PLACEHOLDER = (
  <dd className="sr-list">
    <span className="sr-placeholder" aria-hidden="true" />
  </dd>
)

/**
 * The properties of a session as a definition list (spec v01 section 3): Project, Branch, Host, then Tickets, Pull requests, Tags.
 * - Each pair is a subgrid of the list, so a label column takes the width of its longest label and the values of a column start at one x (session-result.css).
 * - Project, Branch and Host come from the list row and show at once. The list values wait for the card with a placeholder of the same height.
 * - A list value shows what fits on its line, then "+N" (modern-web-guidance "declarative-dialog-popover-control"): a popover with a mouse, the sheet on touch. One popover per row serves the three values.
 * <agent>Each list item is a direct child of its `<dd class="sr-list">` with `data-item`; `fitCount` assumes that and the CSS column gap of the `dd`.</agent>
 */
export function SessionProperties({ project, branch, host, links }: SessionPropertiesProps) {
  const hover = useHoverCards()
  const popoverId = `links-${useId().replace(/[^\w-]/g, '')}`
  const [panel, setPanel] = useState<{ group: PanelGroup; anchor: string; open: boolean }>({
    group: PanelGroup.Tickets,
    anchor: '--none',
    open: false,
  })

  const open: OpenPanel = (group, anchor) => ({
    style: { anchorName: anchor } as CSSProperties,
    onClick: () => {
      if (hover) {
        flushSync(() => setPanel((previous) => ({ ...previous, group, anchor })))
        return
      }
      if (!links) return
      openSheet({
        title: PANEL_TITLE[group],
        content: (
          <div className="sheet-pad">
            <LinksPanel links={links} group={group} onPick={closeSheet} />
          </div>
        ),
      })
    },
    ...(hover ? { commandfor: popoverId, command: 'toggle-popover' } : { 'aria-haspopup': 'dialog' }),
  })

  const none = <EmptyValue />
  const pr = links ? pullRequestValue(links.prRefs.length, links.prCount, links.otherCount) : null
  return (
    <>
      <dl className="results-props sr-props">
        <Pair label="Project">
          <dd>{project}</dd>
        </Pair>
        <Pair label="Branch">
          <dd>
            {branch ? (
              <span className="sr-branch mono" title={branch}>
                {branch}
              </span>
            ) : (
              none
            )}
          </dd>
        </Pair>
        <Pair label="Host">
          <dd>
            {host ? (
              <span className="sr-cut" title={host}>
                {host}
              </span>
            ) : (
              none
            )}
          </dd>
        </Pair>
        <Pair label="Tickets">
          {links ? (
            <ListValue
              group={PanelGroup.Tickets}
              open={open}
              extra={0}
              items={links.tickets.map((ticket) => ({
                key: ticket,
                links: 1,
                node: (
                  <TicketChip
                    href={ticketUrl(links.settings, ticket)}
                    label={ticket}
                    {...(links.promptTickets ? { title: `A prompt names ${ticket}, not the branch`, weak: true } : {})}
                  />
                ),
              }))}
            />
          ) : (
            PLACEHOLDER
          )}
        </Pair>
        <Pair label="Pull requests">
          {links && pr?.othersOnly ? (
            <dd>
              <button
                type="button"
                className="sr-others sr-cut"
                title={othersText(links.otherCount)}
                {...open(PanelGroup.Others, `--others-${popoverId}`)}
              >
                {othersText(links.otherCount)}
              </button>
            </dd>
          ) : links && pr ? (
            <ListValue
              group={PanelGroup.PullRequests}
              open={open}
              extra={pr.extra}
              items={links.prRefs.map((ref) => ({
                key: ref,
                links: 1,
                node: <LinkChip href={prUrl(ref)} label={prLabel(ref, links.projectRepo)} title={ref} />,
              }))}
            />
          ) : (
            PLACEHOLDER
          )}
        </Pair>
        <Pair label="Tags">
          {links ? (
            <ListValue
              group={PanelGroup.Tags}
              open={open}
              extra={0}
              items={links.tags.map((tag) => ({
                key: tag,
                links: 1,
                node: (
                  <Link className="sr-tag" to="/sessions" search={{ tag }} title={`Sessions with the tag ${tag}`}>
                    #{tag}
                  </Link>
                ),
              }))}
            />
          ) : (
            PLACEHOLDER
          )}
        </Pair>
      </dl>
      {hover && links ? (
        <div
          id={popoverId}
          popover="auto"
          className="sr-links-popover"
          style={{ positionAnchor: panel.anchor } as CSSProperties}
          onBeforeToggle={(event) => {
            const isOpen = event.newState === 'open'
            setPanel((previous) => (previous.open === isOpen ? previous : { ...previous, open: isOpen }))
          }}
        >
          {panel.open ? (
            <LinksPanel
              links={links}
              group={panel.group}
              onPick={() => document.getElementById(popoverId)?.hidePopover()}
            />
          ) : null}
        </div>
      ) : null}
    </>
  )
}
