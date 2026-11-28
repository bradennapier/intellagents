import './tip.css'
import { type ReactNode, useId, useState } from 'react'
import { type GlossaryKey, glossaryEntry } from '../../data/glossary'

/**
 * Where `popover="hint"` is unsupported, the browser treats it as `manual`, which a click-opened toggletip never closes.
 * One capturing `beforetoggle` listener switches such a toggletip to `auto` as it opens: the browser reads the type after that event (modern-web-guidance "interest-triggered-tooltips", fallback for `popover="hint"`).
 */
function installHintFallback(): void {
  if (typeof document === 'undefined') return
  const probe = document.createElement('div')
  probe.setAttribute('popover', 'hint')
  if (probe.popover === 'hint') return
  document.addEventListener(
    'beforetoggle',
    (event) => {
      const target = event.target
      if (!(target instanceof HTMLElement) || !(event instanceof ToggleEvent) || event.newState !== 'open') return
      if (target.getAttribute('popover') === 'hint' && target.classList.contains('tip-hint')) target.popover = 'auto'
    },
    true,
  )
}
installHintFallback()

export interface TipProps {
  /** A glossary key or a column name with a glossary entry (aliases such as `tool_errors` work). Renders nothing for a name without an entry. */
  term: GlossaryKey | (string & {})
}

/** The hint popover of a {@link Tip} or a {@link TermName}. It follows its trigger in the DOM, so reading keys reach it once it is open. */
function TipHint({
  id,
  term,
  text,
  onOpen,
}: {
  id: string
  term: string
  text: string
  onOpen: (open: boolean) => void
}) {
  return (
    /* Spans, not divs: tips sit inside `<p>`, `<label>` and `<th>` (for example the StatTile label), where a `<div>` is invalid. */
    <span
      id={id}
      popover="hint"
      role="tooltip"
      className="tip-hint"
      onToggle={(event) => onOpen(event.newState === 'open')}
    >
      <span className="tip-hint-content">
        <strong>{term}: </strong>
        {text}
      </span>
    </span>
  )
}

/** Trigger attributes for a hint: `interestfor` opens it on hover and focus, `popovertarget` with `show` opens it on click, tap and Enter. */
const hintTrigger = (id: string, open: boolean) => ({
  ...({ interestfor: id } as Record<string, string>),
  popoverTarget: id,
  popoverTargetAction: 'show' as const,
  'aria-expanded': open,
})

/**
 * A "?" toggletip with one glossary entry (the old `tip()`, `explorer/public/glossary.js`).
 * - `popover="hint"`: it never closes an open menu or the filter panel. Escape, light dismiss and lost interest close it.
 * - ARIA is set here, not by a wiring script: `role="tooltip"` on the hint, `aria-expanded` on the button, synced from the hint's `toggle` event (modern-web-guidance "interest-triggered-tooltips").
 * - Place it right after the label it explains. Use at most one per card: a name with help in a table header or a chart caption uses {@link TermName}.
 *
 * <agent>No interest-invoker polyfill: the spec allows no new packages (U1 installed the last ones). Without native `interestfor` the toggletip opens on click only, as in the old explorer.</agent>
 */
export function Tip({ term }: TipProps) {
  const entry = glossaryEntry(term)
  const id = `tip${useId().replace(/[^\w-]/g, '')}`
  const [open, setOpen] = useState(false)
  if (!entry) return null
  return (
    <>
      <button
        type="button"
        className="tip-button"
        {...hintTrigger(id, open)}
        aria-label={`More about ${entry.term.toLowerCase()}`}
      >
        ?
      </button>
      <TipHint id={id} term={entry.term} text={entry.text} onOpen={setOpen} />
    </>
  )
}

/**
 * A metric or column name that opens its glossary entry on hover, focus and click of the name itself. A dotted underline marks it.
 * - Renders the plain name when the term has no entry.
 * - Do not put it inside another button or a link: it is a `<button>`.
 */
export function TermName({ term, children }: TipProps & { children: ReactNode }) {
  const entry = glossaryEntry(term)
  const id = `term${useId().replace(/[^\w-]/g, '')}`
  const [open, setOpen] = useState(false)
  if (!entry) return <>{children}</>
  return (
    <>
      <button type="button" className="term-name" {...hintTrigger(id, open)}>
        {children}
      </button>
      <TipHint id={id} term={entry.term} text={entry.text} onOpen={setOpen} />
    </>
  )
}

/** A label text followed by its toggletip, for headings, table headers and field labels (the old `withTip`). */
export function WithTip({ term, children }: TipProps & { children: ReactNode }) {
  return (
    <>
      {children} <Tip term={term} />
    </>
  )
}
