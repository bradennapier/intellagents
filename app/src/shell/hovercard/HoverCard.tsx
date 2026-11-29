import './hovercard.css'
import { InfoIcon } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useHoverCards } from '../phone'
import { openSheet } from '../sheet/Sheet'

/** Where a card sits next to its anchor. `hovercard.css` maps each value (`data-placement`) to a `position-area` and its flips. */
export const HoverPlacement = {
  /** Under the anchor, from its inline start toward the inline end. Flips above and to the other side. For rows and bars. */
  Below: 'below',
  /**
   * Under the anchor, from its inline end toward the inline start. Flips above.
   * For a wide row with its text at the inline start: the card covers the end columns of the next rows, never their text.
   */
  BelowEnd: 'below-end',
  /** At the anchor's inline start, from its top downward. Flips to the inline end and upward. For a rail at the inline end. */
  Start: 'start',
  /** At the anchor's inline end, from its top downward. Flips to the inline start and upward. For a rail at the inline start. */
  End: 'end',
  /**
   * Inside the inline extent of the anchor, at its inline end, with the card top at the anchor top. Flips upward.
   * For a trace row: the anchor is the row's bar track, so the card covers bars, never the names of the next rows.
   */
  TrackEnd: 'track-end',
  /** As {@link HoverPlacement.TrackEnd}, at the track's inline start: for a row whose bar sits in the end half of the track. */
  TrackStart: 'track-start',
} as const
export type HoverPlacement = (typeof HoverPlacement)[keyof typeof HoverPlacement]

/**
 * The card width (`data-size` in `hovercard.css`).
 * <agent>Both sizes are 420 px (`min(26.25rem, 100vw - 2rem)`) since the polish audit (finding F8). The prop stays, so the callers in the reader keep compiling.</agent>
 */
export const HoverCardSize = {
  /** 420 px. */
  Wide: 'wide',
  /** 420 px. */
  Narrow: 'narrow',
} as const
export type HoverCardSize = (typeof HoverCardSize)[keyof typeof HoverCardSize]

/** One number of the stat row: it reads as "74 tool calls". */
export interface HoverStat {
  /** The formatted number, with its unit when it has one ("23 min", "412K"). */
  value: string
  /** The small muted text after the value ("tool calls", "errors"). */
  label: string
  /** Red: a failure count above 0. Nothing else is red. */
  alert?: boolean
}

/** The most chips, stats and list items a card shows (spec "Hover card design rules"). The card drops what is over the limit. */
const MAX_CHIPS = 2
/**
 * 5, not the spec's 4: a tree node's quick look shows fresh tokens and cache reads side by side (owner request, REQUEST.md follow-up 19).
 */
const MAX_STATS = 5
const MAX_LIST_ITEMS = 3

/** The attribute that marks a hover card trigger, for the `interest-delay` rules in `hovercard.css`. */
const TRIGGER_ATTR = 'data-hovercard-trigger'

/**
 * The attributes of the element that opens a card: `interestfor` (hover and keyboard focus open it), `aria-describedby`, and the marker for the delay rules.
 * Spread them on a link or a button whose own action is something else (for example a jump). Never add `aria-expanded` to it (modern-web-guidance "hovercard").
 * - `describe` false: no `aria-describedby`. Use it when many triggers share one card whose content changes after the interest delay, so focus would read the previous trigger's text. Give such a trigger its own `aria-label`.
 */
export function hoverTrigger(id: string, describe = true): Record<string, string> {
  return { interestfor: id, ...(describe ? { 'aria-describedby': id } : {}), [TRIGGER_ATTR]: '' }
}

/** Marks a root whose hover cards wait for a real pointer move (`hovercard.css`). */
const HOLD_ATTR = 'data-hovercard-hold'

/** The delay before a card opens when the trigger's `interest-delay-start` cannot be read: the value of `hovercard.css`. */
const INTEREST_START_MS = 350
/** The delay before a card that {@link openCardUnderPointer} opened closes after the pointer leaves its trigger: the `interest-delay-end` of `hovercard.css`. */
const INTEREST_END_MS = 150

/** A CSS time ("0.35s", "350ms") in milliseconds, or `fallback` when the text is not a time. */
function cssTimeMs(text: string, fallback: number): number {
  const match = /^\s*(-?\d*\.?\d+)(ms|s)\s*$/.exec(text)
  if (!match) return fallback
  return Number(match[1]) * (match[2] === 's' ? 1000 : 1)
}

/**
 * Opens the card of the trigger under the pointer, after the trigger's interest delay, when a hold has just ended there.
 * - During a hold a trigger takes no pointer events. When the hold ends, the trigger under the pointer got no `mouseover`, so the browser starts no interest for it until the pointer moves again: the first move onto a row opened nothing (QA report, 2026-11-18).
 * - The card gets an `interest` event with the trigger as `source` first, as from the browser, so a shared card sets its subject ({@link useInterest}) and can cancel the open.
 * - Nothing opens when the pointer leaves the trigger before the delay ends, when a new hold starts, or when the browser's own interest opened the card in the meantime.
 * - A card opened here closes {@link INTEREST_END_MS} after the pointer leaves the trigger, unless the pointer is back or keyboard focus holds the trigger.
 */
function openCardUnderPointer(root: HTMLElement, x: number, y: number): void {
  if (!('interestForElement' in HTMLButtonElement.prototype)) return
  /** `elementsFromPoint` updates style first, so the triggers take pointer events again here. */
  const trigger = document
    .elementsFromPoint(x, y)
    .map((element) => element.closest<HTMLElement>(`[${TRIGGER_ATTR}]`))
    .find((element) => element !== null && root.contains(element))
  const card = trigger ? document.getElementById(trigger.getAttribute('interestfor') ?? '') : null
  if (!trigger || !card) return
  const delay = cssTimeMs(getComputedStyle(trigger).getPropertyValue('interest-delay-start'), INTEREST_START_MS)
  const cancel = () => {
    window.clearTimeout(timer)
    trigger.removeEventListener('pointerleave', cancel)
    card.removeEventListener('interest', cancel)
  }
  const timer = window.setTimeout(() => {
    cancel()
    if (root.hasAttribute(HOLD_ATTR) || card.matches(':popover-open') || !trigger.isConnected) return
    const interest = new Event('interest', { cancelable: true })
    Object.defineProperty(interest, 'source', { value: trigger })
    if (!card.dispatchEvent(interest)) return
    card.showPopover({ source: trigger })
    trigger.addEventListener(
      'pointerleave',
      () => {
        window.setTimeout(() => {
          if (card.matches(':popover-open') && !trigger.matches(':hover, :focus-visible')) card.hidePopover()
        }, INTEREST_END_MS)
      },
      { once: true },
    )
  }, delay)
  trigger.addEventListener('pointerleave', cancel, { once: true })
  card.addEventListener('interest', cancel, { once: true })
}

/**
 * Keeps the hover cards under `root` closed until the pointer really moves.
 * - For content that moves under a resting pointer: a toggle in the workflow chart moves rows, so the row that came under the pointer opened its card at once and covered the rows below (user report).
 * - Meanwhile the triggers take no pointer events, so nothing is hovered. The first `pointermove` with movement ends the hold, and the trigger under the pointer then opens its card after the usual delay ({@link openCardUnderPointer}). Keyboard focus still opens a card.
 * - Calling it again while a hold is on does nothing.
 */
export function holdHoverCards(root: HTMLElement): void {
  if (root.hasAttribute(HOLD_ATTR)) return
  root.setAttribute(HOLD_ATTR, '')
  const release = (event: PointerEvent) => {
    if (!event.movementX && !event.movementY) return
    root.removeAttribute(HOLD_ATTR)
    root.removeEventListener('pointermove', release)
    openCardUnderPointer(root, event.clientX, event.clientY)
  }
  root.addEventListener('pointermove', release)
}

/**
 * Hides every open card inside `root` and returns true when one was open.
 * - Call it before a modal dialog that holds cards closes: a card is in the top layer, so it would stay over the page.
 * - In a modal dialog, call it on Escape and cancel the key when it returns true. A card opened by hover has no user activation, so Chrome groups its close watcher with the dialog's, and one Escape closes both (seen in Chrome 157).
 */
export function hideHoverCards(root: ParentNode | null | undefined): boolean {
  const open = [...(root?.querySelectorAll<HTMLElement>('.hovercard:popover-open') ?? [])]
  for (const card of open) card.hidePopover()
  return open.length > 0
}

/** One labeled block of the card body: a small, bold, muted label in sentence case, then its content. A card has at most 3. */
export function HoverSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="hc-section">
      <h4 className="hc-label">{label}</h4>
      {children}
    </section>
  )
}

/**
 * A text excerpt clamped to `lines` lines, with a fade at the cut only when the text is longer.
 * - It shrinks further when the card would not fit in the window: a card never scrolls inside.
 * - `pending`: the text still loads. The excerpt then takes its full `lines` height, so the card does not grow when the text arrives.
 */
export function HoverExcerpt({
  lines,
  pending = false,
  children,
}: {
  lines: number
  pending?: boolean
  children: ReactNode
}) {
  return (
    <div className="hc-excerpt" data-pending={pending || undefined} style={{ '--hc-lines': lines } as CSSProperties}>
      {children}
    </div>
  )
}

/** A list of at most 3 one-line items, then a muted "+N more". */
export function HoverList({ items }: { items: readonly ReactNode[] }) {
  const more = items.length - MAX_LIST_ITEMS
  return (
    <ul className="hc-list">
      {items.slice(0, MAX_LIST_ITEMS).map((item, index) => (
        <li key={index}>{item}</li>
      ))}
      {more > 0 ? <li className="hc-more">+{more} more</li> : null}
    </ul>
  )
}

/**
 * Calls `onInterest` with the trigger and the `interest` event each time `card` gets interest, before the card shows.
 * - One shared card can serve many triggers: the `interest` event names the trigger in `source`, and `interestfor` makes that trigger the card's implicit anchor.
 * - Update the card's content inside `onInterest` with `flushSync`, so the card shows the new subject at once.
 * - Call `event.preventDefault()` to keep the card closed for this interest (the event is cancelable).
 * <agent>Checked in Chrome 157: `InterestEvent.source` is the trigger, and moving to another trigger closes and reopens the card. The timeline rail cards and the workflow Gantt card use this.</agent>
 */
export function useInterest(card: HTMLElement | null, onInterest: (source: HTMLElement, event: Event) => void): void {
  const handler = useRef(onInterest)
  handler.current = onInterest
  useEffect(() => {
    if (!card) return
    const interest = (event: Event) => {
      const from = (event as Event & { source?: Element | null }).source
      if (from instanceof HTMLElement) handler.current(from, event)
    }
    card.addEventListener('interest', interest)
    return () => card.removeEventListener('interest', interest)
  }, [card])
}

/** The footer line of a card: what a click on the trigger does, for a pointer and for the keyboard. */
export interface HoverFoot {
  /** Shown when the pointer opened the card, for example "Click to open the transcript". */
  pointer: string
  /** Shown when keyboard focus opened the card, for example "Enter to open the transcript". */
  keyboard: string
}

/** The footer of a trigger whose click jumps to a place in the transcript. */
export const JUMP_FOOT: HoverFoot = { pointer: 'Click to jump', keyboard: 'Enter to jump' }

/** The content of a card, without its placement: what {@link HoverCard} and {@link HoverInfoButton} share. */
export type HoverCardContentProps = Pick<HoverCardProps, 'title'> & {
  [Key in 'meta' | 'icon' | 'dot' | 'chips' | 'stats' | 'body']?: HoverCardProps[Key] | undefined
}

/**
 * The card article: title with a dot and chips, meta, the stat row, the body and an optional footer.
 * - In the hover popover the body is `inert` and clamps. In the sheet (`inSheet`) the body is readable, the excerpts show their whole text and there is no footer.
 */
export function HoverCardContent({
  title,
  meta,
  icon,
  dot,
  chips = [],
  stats = [],
  body,
  footer,
  inSheet = false,
  inertBody = !inSheet,
}: HoverCardContentProps & { footer?: string; inSheet?: boolean; inertBody?: boolean }) {
  return (
    <article
      className="hc-card"
      data-in-sheet={inSheet ? '' : undefined}
      style={dot && inSheet ? ({ '--hc-dot': dot } as CSSProperties) : undefined}
    >
      <header className="hc-head">
        {icon ? <span className="hc-icon">{icon}</span> : dot ? <span className="hc-dot" aria-hidden="true" /> : null}
        <h3 className="hc-title">{title}</h3>
        {chips.slice(0, MAX_CHIPS).map((chip) => (
          <span key={chip} className="chip hc-chip">
            {chip}
          </span>
        ))}
      </header>
      {meta ? <p className="hc-meta">{meta}</p> : null}
      <HoverStats stats={stats} />
      {body ? (
        <div className="hc-body" inert={inertBody}>
          {body()}
        </div>
      ) : null}
      {footer ? <footer className="hc-foot">{footer}</footer> : null}
    </article>
  )
}

/**
 * The stat row of a card: at most `limit` values ({@link MAX_STATS} by default) with their labels, red when `alert`. Nothing for no stats.
 * - The transcript's subagent and task notification cards (`reader/parts.tsx`) show the same row outside a hover card. A notice shows every count.
 */
export function HoverStats({ stats, limit = MAX_STATS }: { stats: readonly HoverStat[]; limit?: number }) {
  if (!stats.length) return null
  return (
    <ul className="hc-stats">
      {stats.slice(0, limit).map((stat) => (
        <li key={stat.label} data-alert={stat.alert ? '' : undefined}>
          <span className="hc-stat-value">{stat.value}</span> <span className="hc-stat-label">{stat.label}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Opens the content of a hover card in the shared sheet. For a touch screen, where cards do not render (`HOVER_CARD_QUERY` in `shell/phone.ts`).
 * - Call it from a row's own control when the row has no better tap action. Otherwise use {@link HoverInfoButton}.
 */
export function openHoverCardSheet(content: HoverCardContentProps): void {
  openSheet({ title: 'Details', content: <HoverCardContent {...content} inSheet /> })
}

/**
 * The touch form of a hover card (mobile/MOBILE.md "Shell" item 7): a 44 px "info" button that opens the same card content in the shared sheet.
 * - Renders nothing where hover cards render (a fine pointer that hovers), so the desktop does not change. Put it at the end of the row, next to the trigger, never inside a link or a button.
 * - `name` completes the accessible name: "Details of <name>".
 * - `body` runs only when the sheet opens, as in the card.
 * <agent>Pass the same props as the row's {@link HoverCard} (title, meta, dot, chips, stats, body), so the two forms cannot drift. The sheet shows each excerpt in full and the body is not inert: links in it work.</agent>
 */
export function HoverInfoButton({ name, ...content }: HoverCardContentProps & { name: string }) {
  if (useHoverCards()) return null
  return (
    <button
      type="button"
      className="icon-button hc-info"
      aria-label={`Details of ${name}`}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation()
        openHoverCardSheet(content)
      }}
    >
      <InfoIcon aria-hidden />
    </button>
  )
}

export interface HoverCardProps {
  /** The popover id. The trigger names it with {@link hoverTrigger}. */
  id: string
  /** The `anchor-name` (a dashed ident such as `--span-3`) of the element the card points at. Omit it to anchor to the trigger. */
  anchor?: string
  placement?: HoverPlacement
  size?: HoverCardSize
  /** What the item is: up to 3 lines, then an ellipsis. */
  title: string
  /** A mark before the title. When present, it replaces the color dot. */
  icon?: ReactNode
  /** One muted line under the title, for example "Started at +2 hr, 14 min". */
  meta?: string
  /** A CSS color for the dot before the title, for example the agent type color. */
  dot?: string
  /** At most 2 short chips after the title. */
  chips?: readonly string[]
  /** At most {@link MAX_STATS} numbers, in the order of the decision. */
  stats?: readonly HoverStat[]
  /** The body: at most 3 {@link HoverSection}s. Called the first time the card opens, before it shows, so heavy content (Markdown) costs nothing until then. */
  body?: () => ReactNode
  /**
   * Set for one card that many triggers share (each with `hoverTrigger(id, false)` and its own `aria-label`). Called with the trigger and the `interest` event before the card shows ({@link useInterest}); `event.preventDefault()` keeps the card closed.
   * - The owner sets the card's subject in it, with `flushSync`. The footer then follows that trigger's focus state.
   */
  onInterest?: (source: HTMLElement, event: Event) => void
  /** What a click on the trigger does; {@link JUMP_FOOT} by default. */
  foot?: HoverFoot
}

/**
 * The shared hover card shell (spec unified-explorer "Hover card design rules"; modern-web-guidance "hovercard", "position-aware-tooltips", "card").
 * - A `popover="hint"` with `role="tooltip"`, in this order: title with a dot and chips, the stat row, one hairline, the body, and the footer ({@link HoverFoot}: its keyboard text when keyboard focus opened the card).
 * - Anchored with `position-area` and flip fallbacks, with no arrow. The top layer never clips it, so it may extend past a drawer.
 * - It fades and scales in, only under `prefers-reduced-motion: no-preference`.
 * - It never scrolls: the excerpts clamp further when the window is short.
 * - The body is `inert`: Tab goes from trigger to trigger, never into a card (a Markdown table scroller was a Tab stop).
 *
 * <agent>Used by the session tree's trace card (`views/session/QuickLook.tsx`), the workflow Gantt's one shared card (`onInterest`) and, through its classes, the reader's timeline rail cards (U13). Keep the props small and stable: add a placement or a size here, not per-card CSS. Trace rows use {@link HoverPlacement.TrackEnd} or {@link HoverPlacement.TrackStart} with the row's bar track as the anchor. Render cards only for `(hover: hover) and (pointer: fine)` (`HOVER_CARD_QUERY`); elsewhere give the row a {@link HoverInfoButton} with the same props. The trigger needs {@link hoverTrigger}. Cards take no pointer events (`hovercard.css`): put nothing clickable in a card. Do not focus a trigger on open, because focus opens its card. A view that must focus one (the workflow Gantt's Back restore) cancels that interest in `onInterest`.</agent>
 */
export function HoverCard({
  id,
  anchor,
  placement = HoverPlacement.Below,
  size = HoverCardSize.Narrow,
  title,
  meta,
  icon,
  dot,
  chips,
  stats,
  body,
  onInterest,
  foot = JUMP_FOOT,
}: HoverCardProps) {
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [seen, setSeen] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const seenRef = useRef(false)
  /** A shared card's trigger state from the last `interest` event; null for a card with one trigger, which reads its trigger from `interestfor`. */
  const sourceKeyboard = useRef<boolean | null>(null)
  useInterest(onInterest ? card : null, (source, event) => {
    const byKeyboard = source.matches(':focus-visible')
    sourceKeyboard.current = byKeyboard
    seenRef.current = true
    flushSync(() => {
      setSeen(true)
      setKeyboard(byKeyboard)
    })
    onInterest?.(source, event)
  })
  const style = { ...(anchor ? { positionAnchor: anchor } : {}), ...(dot ? { '--hc-dot': dot } : {}) } as CSSProperties

  return (
    <div
      ref={setCard}
      id={id}
      popover="hint"
      role="tooltip"
      className="hovercard"
      data-placement={placement}
      data-size={size}
      style={style}
      onBeforeToggle={(event) => {
        if (event.newState !== 'open') return
        const byKeyboard =
          sourceKeyboard.current ??
          document.querySelector(`[interestfor="${CSS.escape(id)}"]`)?.matches(':focus-visible') ??
          false
        if (seenRef.current && byKeyboard === keyboard) return
        seenRef.current = true
        flushSync(() => {
          setSeen(true)
          setKeyboard(byKeyboard)
        })
      }}
    >
      <HoverCardContent
        title={title}
        meta={meta}
        icon={icon}
        dot={dot}
        chips={chips}
        stats={stats}
        body={seen ? body : undefined}
        footer={keyboard ? foot.keyboard : foot.pointer}
      />
    </div>
  )
}
