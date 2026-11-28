import './donut.css'
import { type CSSProperties, useState } from 'react'

/** One slice of a {@link Donut}. */
export interface DonutPart {
  key: string
  label: string
  /** A CSS paint of a series token, for example `var(--family-opus-1)`. */
  color: string
  value: number
  /** 0 to 1 of the ring. The caller folds parts under 1% into "Other" before it passes them. */
  share: number
}

export interface DonutProps {
  parts: readonly DonutPart[]
  /** The ring total, formatted: "706.1M". The center shows it while no part is active. */
  total: string
  /** The unit under the total: "fresh tokens". */
  unit: string
  /**
   * A part value, formatted for the legend and the center.
   * - `key` is the {@link DonutPart.key}, so a caller can add a second number of that part (Home tool errors: "15 of 176").
   */
  format: (value: number, key: string) => string
  /** The caption of the legend table, for a screen reader: "Fresh tokens by model". */
  caption: string
}

const SIZE = 144
const THICKNESS = 18
const RADIUS = SIZE / 2
const INNER = RADIUS - THICKNESS
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
/** A share under 0.1% prints as "<0.1%", not "0%". */
const formatShare = (share: number) => (share > 0 && share < 0.001 ? '<0.1%' : percent.format(share))

const point = (radius: number, angle: number) =>
  `${RADIUS + radius * Math.cos(angle)} ${RADIUS + radius * Math.sin(angle)}`

/** The ring segment from `start` to `end`, in radians clockwise from 12 o'clock. */
function segmentPath(start: number, end: number): string {
  const from = start - Math.PI / 2
  const to = end - Math.PI / 2
  const large = end - start > Math.PI ? 1 : 0
  return `M ${point(RADIUS, from)} A ${RADIUS} ${RADIUS} 0 ${large} 1 ${point(RADIUS, to)} L ${point(INNER, to)} A ${INNER} ${INNER} 0 ${large} 0 ${point(INNER, from)} Z`
}

const swatch = (color: string): CSSProperties => ({ ['--swatch' as string]: color })

/**
 * A part-to-whole ring with its legend table: the form the owner asked for on Home (model and agent shares).
 * - The legend is a real table (name, value, share), so it is the text alternative of the ring. The ring is `aria-hidden`.
 * - A legend row and its slice mark each other on hover and on focus. A tap on a slice or a row on touch does the same, and the center shows that part.
 * - Slices are drawn in the order of `parts`, clockwise from 12 o'clock, with a 2 px surface gap between them (dataviz "surface gap").
 *
 * <agent>
 * - Use it only for 6 parts or fewer (dataviz: a donut is for part-to-whole at a glance). For more values use ranked bars.
 * - Paints come from the series tokens. Text never wears a series color.
 * </agent>
 */
export function Donut({ parts, total, unit, format, caption }: DonutProps) {
  const [active, setActive] = useState<string | null>(null)
  const shown = parts.find((part) => part.key === active) ?? null
  const toggle = (key: string) => setActive((current) => (current === key ? null : key))
  let angle = 0
  const slices = parts.map((part) => {
    const start = angle
    angle += part.share * Math.PI * 2
    return { part, start, end: angle }
  })
  return (
    <div className="donut" data-active={active ? '' : undefined}>
      <div className="donut-ring">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} aria-hidden="true">
          {parts.length === 1 && parts[0] ? (
            <circle
              cx={RADIUS}
              cy={RADIUS}
              r={RADIUS - THICKNESS / 2}
              fill="none"
              stroke={parts[0].color}
              strokeWidth={THICKNESS}
              className="donut-full"
              data-on={active === parts[0].key ? '' : undefined}
            />
          ) : (
            slices.map(({ part, start, end }) => (
              <path
                key={part.key}
                d={segmentPath(start, end)}
                fill={part.color}
                className="donut-slice"
                data-on={active === part.key ? '' : undefined}
                onPointerEnter={(event) => event.pointerType === 'mouse' && setActive(part.key)}
                onPointerLeave={(event) => event.pointerType === 'mouse' && setActive(null)}
                onPointerUp={(event) => event.pointerType !== 'mouse' && toggle(part.key)}
              />
            ))
          )}
        </svg>
        <p className="donut-center" aria-hidden="true">
          <span className="donut-center-value">{shown ? format(shown.value, shown.key) : total}</span>
          <span className="donut-center-label">{shown ? `${shown.label}, ${formatShare(shown.share)}` : unit}</span>
        </p>
      </div>
      <table className="donut-legend">
        <caption className="visually-hidden">{caption}</caption>
        <tbody>
          {parts.map((part) => (
            <tr
              key={part.key}
              tabIndex={0}
              data-on={active === part.key ? '' : undefined}
              onPointerEnter={(event) => event.pointerType === 'mouse' && setActive(part.key)}
              onPointerLeave={(event) => event.pointerType === 'mouse' && setActive(null)}
              onPointerUp={(event) => event.pointerType !== 'mouse' && toggle(part.key)}
              onFocus={() => setActive(part.key)}
              onBlur={() => setActive(null)}
            >
              <th scope="row">
                <span className="donut-key">
                  <span className="swatch" style={swatch(part.color)} aria-hidden="true" />
                  <span className="donut-name">{part.label}</span>
                </span>
              </th>
              <td>{format(part.value, part.key)}</td>
              <td>{formatShare(part.share)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
