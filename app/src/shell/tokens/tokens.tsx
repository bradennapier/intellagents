import './tokens.css'
import { Link } from '@tanstack/react-router'
import type { CSSProperties } from 'react'
import { formatCompact, formatNumber, toNumber } from '../../data/format'
import { TOKEN_PARTS, tokenParts } from '../../data/token-parts'
import { SessionView } from '../../views/session/search'
import { Tip } from '../tip/Tip'

type Row = Readonly<Record<string, unknown>>

/**
 * A stacked bar of the four token parts with a legend of their values (the old `tokenBar`, `explorer/public/tokens.js`).
 * - No total of the four: cache reads are most of it, and the sum misleads.
 * - `compact`: a thinner bar and no toggletips, for rows of a list.
 */
export function TokenBar({ row, compact = false }: { row: Row; compact?: boolean }) {
  const parts = tokenParts(row)
  const sum = TOKEN_PARTS.reduce((total, part) => total + parts[part.key], 0)
  return (
    <div className="tok" data-compact={compact ? '' : undefined}>
      <span className="tok-bar" aria-hidden="true">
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
      <ul className="tok-legend">
        {TOKEN_PARTS.map((part) => (
          <li key={part.key}>
            <span className="tok-swatch" aria-hidden="true" style={{ '--c': `var(${part.color})` } as CSSProperties} />
            <span className="tok-name">{part.text}</span>
            {compact ? null : <Tip term={part.key} />}
            <span className="tok-val">{formatCompact(parts[part.key])}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** `origin` values of the saved queries' rows. */
export const SessionOrigin = {
  Interactive: 'interactive',
  Automated: 'automated',
} as const
export type SessionOrigin = (typeof SessionOrigin)[keyof typeof SessionOrigin]

/** "Interactive", or "Automated: security review" (the old `originChip`). Renders nothing without an origin. */
export function OriginChip({ origin, automation }: { origin: unknown; automation?: unknown }) {
  if (typeof origin !== 'string' || origin === '') return null
  const kind = typeof automation === 'string' && automation ? `: ${automation.replace('-', ' ')}` : ''
  const automated = origin === SessionOrigin.Automated
  return (
    <span className="chip origin-chip" data-origin={automated ? SessionOrigin.Automated : SessionOrigin.Interactive}>
      {automated ? `Automated${kind}` : 'Interactive'}
    </span>
  )
}

/** The outlier flags that `sessions_list.sql`, `top_sessions.sql` and `explain_slice.sql` put in a row's `flags` array. */
export const OutlierFlag = {
  AvgContext: 'avg_context',
  Requests: 'requests',
  CacheReads: 'cache_reads',
  ToolErrors: 'tool_errors',
} as const
export type OutlierFlag = (typeof OutlierFlag)[keyof typeof OutlierFlag]

const num = (row: Row, key: string) => toNumber(row[key]) ?? 0

const FLAG_TEXT: Readonly<Record<OutlierFlag, (row: Row) => string>> = {
  [OutlierFlag.AvgContext]: (row) => `context ${formatCompact(num(row, 'avg_context_tokens'))} avg`,
  [OutlierFlag.Requests]: (row) => `${formatNumber(num(row, 'requests'))} requests`,
  [OutlierFlag.CacheReads]: (row) => `${formatCompact(num(row, 'cache_read_tokens'))} cache reads`,
  [OutlierFlag.ToolErrors]: (row) =>
    `${formatNumber(num(row, row.tool_errors === undefined ? 'errors' : 'tool_errors'))} tool errors`,
}

const isFlag = (value: string): value is OutlierFlag => Object.hasOwn(FLAG_TEXT, value)

/**
 * Outlier flags: values above the 95th percentile of the session trees in the range (the old `flagChips`).
 * Each chip opens the session at its anatomy view (`?view=anatomy`).
 */
export function FlagChips({ row, sessionId }: { row: Row; sessionId: string }) {
  const flags = Array.isArray(row.flags) ? row.flags.filter((flag): flag is string => typeof flag === 'string') : []
  if (flags.length === 0) return null
  return (
    <span className="flags">
      <span className="visually-hidden">Above the 95th percentile: </span>
      {flags.map((flag) => (
        <Link
          key={flag}
          className="chip flag-chip"
          to="/session/$id"
          params={{ id: sessionId }}
          search={{ view: SessionView.Anatomy }}
        >
          {isFlag(flag) ? FLAG_TEXT[flag](row) : flag}
        </Link>
      ))}
    </span>
  )
}
