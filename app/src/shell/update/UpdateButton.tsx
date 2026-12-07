/**
 * @packageDocumentation The update button (spec in-app-updater, M6): first in the rail footer and first in the phone "More" sheet, for the owner only.
 * - The model (`railButton()`) decides whether it shows and what it says. It is hidden when no rule matches.
 * <agent>The hover card is the shared `HoverCard` with one trigger. The trigger uses `hoverTrigger(id, false)`, so a screen reader reads the button name, not the card.</agent>
 */
import './update.css'
import {
  CircleAlertIcon,
  CircleArrowUpIcon,
  CircleXIcon,
  LoaderCircleIcon,
  type LucideIcon,
  RotateCwIcon,
} from 'lucide-react'
import { useId } from 'react'
import { useUpdateStatus } from '../../data/update'
import { type HoverFoot, HoverCard, HoverList, HoverPlacement, hoverTrigger } from '../hovercard/HoverCard'
import { useHoverCards } from '../phone'
import { hoverCard, type HoverCardView, railButton, RailState } from './update-model'
import { isQuietTrigger, openUpdateDialog, pushUpdateSheet } from './UpdateDialog'

const RAIL_ICON: Readonly<Record<RailState, LucideIcon>> = {
  [RailState.Updating]: LoaderCircleIcon,
  [RailState.NotStarted]: CircleAlertIcon,
  [RailState.Reload]: RotateCwIcon,
  [RailState.Blocked]: CircleArrowUpIcon,
  [RailState.Failed]: CircleXIcon,
  [RailState.Available]: CircleArrowUpIcon,
}

const UPDATE_FOOT: HoverFoot = { pointer: 'Click for details', keyboard: 'Enter for details' }

function CardBody({ card }: { card: HoverCardView }) {
  return (
    <>
      {card.lines.map((line, index) => (
        <p key={index} className="update-card-line">
          {line}
        </p>
      ))}
      {card.highlights.length ? (
        <HoverList
          items={card.highlights.map((highlight, index) => (
            <span key={index} className="update-card-highlight">
              {highlight.chips.map((chip, chipIndex) => (
                <span key={chipIndex} className="chip hc-chip">
                  {chip}
                </span>
              ))}{' '}
              {highlight.title}
            </span>
          ))}
        />
      ) : null}
      {card.more ? <p className="hc-note">{card.more}</p> : null}
    </>
  )
}

/**
 * The rail button, its hover card and the dialog trigger.
 * - The card cancels its interest while the dialog gives focus back to the button ({@link isQuietTrigger}), so the returned focus does not open it.
 */
export function UpdateRailButton() {
  const { memory, now } = useUpdateStatus()
  const button = railButton(memory)
  const card = hoverCard(memory, now)
  const cardId = useId()
  const hoverCards = useHoverCards()
  if (!button) return null
  const Icon = RAIL_ICON[button.state]
  const body = card && (card.lines.length > 0 || card.highlights.length > 0)
  return (
    <>
      <button
        type="button"
        className="nav-link rail-button update-rail-button"
        data-state={button.state}
        aria-label={button.ariaLabel}
        aria-haspopup="dialog"
        {...(hoverCards ? hoverTrigger(cardId, false) : {})}
        onClick={(event) => openUpdateDialog(event.currentTarget)}
      >
        <Icon aria-hidden />
        <span className="update-rail-label">{button.label}</span>
        {button.compact ? (
          <span className="update-rail-compact" aria-hidden="true">
            {button.compact}
          </span>
        ) : null}
      </button>
      {hoverCards && card ? (
        <HoverCard
          id={cardId}
          placement={HoverPlacement.End}
          title={card.title}
          {...(card.meta ? { meta: card.meta } : {})}
          {...(body ? { body: () => <CardBody card={card} /> } : {})}
          foot={UPDATE_FOOT}
          onInterest={(source, event) => {
            if (isQuietTrigger(source)) event.preventDefault()
          }}
        />
      ) : null}
    </>
  )
}

/** The first row of the phone "More" sheet. It opens the update details as the next sheet level, with a back button to the list. */
export function UpdateMoreRow() {
  const { memory } = useUpdateStatus()
  const button = railButton(memory)
  if (!button) return null
  const Icon = RAIL_ICON[button.state]
  return (
    <li>
      <button
        type="button"
        className="sheet-row update-more-row"
        data-state={button.state}
        aria-label={button.ariaLabel}
        onClick={pushUpdateSheet}
      >
        <Icon aria-hidden />
        <span>{button.label}</span>
      </button>
    </li>
  )
}
