import type { CSSProperties } from 'react'

/** Legend key shape. It mirrors the mark: a box for bars and areas, a line for lines, a dot for dots. */
export const SwatchShape = {
  box: 'box',
  line: 'line',
  dot: 'dot',
  dash: 'dash',
} as const
export type SwatchShape = (typeof SwatchShape)[keyof typeof SwatchShape]

export interface LegendItem {
  label: string
  color: string
  shape?: SwatchShape
}

const swatchStyle = (color: string): CSSProperties => ({ ['--swatch' as string]: color })

/** Categorical legend: a colored key beside a label in ink. */
export function Legend({ items, label }: { items: readonly LegendItem[]; label: string }) {
  return (
    <ul className="legend" aria-label={label}>
      {items.map((item) => (
        <li key={item.label}>
          <span
            className="swatch"
            data-shape={item.shape ?? SwatchShape.box}
            style={swatchStyle(item.color)}
            aria-hidden="true"
          />
          {item.label}
        </li>
      ))}
    </ul>
  )
}

/** Legend for a sequential color scale: the steps from low to high with end labels. */
export function ScaleLegend({
  colors,
  low,
  high,
  label,
}: {
  colors: readonly string[]
  low: string
  high: string
  label: string
}) {
  return (
    <div className="scale-legend" role="img" aria-label={`${label}: from ${low} to ${high}`}>
      <span>{low}</span>
      <ol aria-hidden="true">
        {colors.map((color) => (
          <li key={color} style={swatchStyle(color)} />
        ))}
      </ol>
      <span>{high}</span>
    </div>
  )
}
