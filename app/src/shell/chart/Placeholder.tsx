import './chart.css'
import type { CSSProperties } from 'react'

/**
 * A plain block that holds the final height of a tile, chart or table while its data loads, so nothing below it moves when the data arrive.
 * - No spinner and no visible text. The label is for screen readers only, in a `role="status"` region.
 * - A refetch does not use it: the old content stays and dims (`[data-refetching]` in `shell/shell.css`).
 */
export function Placeholder({
  label,
  heights,
  className,
}: {
  label: string
  /** One block per entry, in px. */ heights: readonly number[]
  className?: string
}) {
  return (
    <div role="status" className={`placeholder-group${className ? ` ${className}` : ''}`}>
      <span className="visually-hidden">{label}</span>
      {heights.map((height, index) => (
        <span
          key={index}
          className="placeholder"
          aria-hidden="true"
          style={{ '--placeholder-h': `${height}px` } as CSSProperties}
        />
      ))}
    </div>
  )
}
