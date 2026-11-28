import './card.css'
import type { ReactNode } from 'react'
import { formatCompact, formatNumber } from '../data/format'
import { TermName } from './tip/Tip'

/**
 * A data card: an `<article>` with a header (title, then links or a note) and a body (the old `card()`, `explorer/public/core.js`).
 * It uses the gallery's `.card` look (`styles.css`): containment, the entry stagger and the scroll reveal, so every page reads as one product.
 */
export function Card({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <article className={`card data-card${className ? ` ${className}` : ''}`}>
      {title || actions ? (
        <header className="data-card-head">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          {actions ? <div className="data-card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </article>
  )
}

/**
 * A number tile: a label, a compact value, and a line under it (the old `tile()`, `explorer/public/core.js`).
 * - `sub` defaults to the exact value: "1,234,567 exactly".
 * - `term` makes the label open its glossary entry on hover and focus ({@link TermName}).
 */
export function StatTile({
  label,
  value,
  sub,
  term,
  display,
}: {
  label: string
  value: number
  sub?: ReactNode
  term?: string
  display?: string
}) {
  return (
    <article className="stat-tile">
      <p className="stat-tile-label">{term ? <TermName term={term}>{label}</TermName> : label}</p>
      <p className="stat-tile-value">{display ?? formatCompact(value)}</p>
      <p className="stat-tile-sub">{sub ?? formatNumber(value)}</p>
    </article>
  )
}
