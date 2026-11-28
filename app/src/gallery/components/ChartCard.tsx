import { type ReactNode, type Ref, useId } from 'react'

/** Grid width of a card when the gallery container fits two columns. */
export const CardSpan = {
  full: 'full',
  half: 'half',
} as const
export type CardSpan = (typeof CardSpan)[keyof typeof CardSpan]

/** A finding that a card computes from its data. It appears below the plot. */
export interface Insight {
  /** One or two sentences with numbers computed from the data. */
  text: string
}

interface ChartCardProps {
  ref?: Ref<HTMLElement>
  span?: CardSpan
  /** What the chart shows, as a noun phrase. */
  question: string
  /** One line computed from the data. */
  takeaway: string
  insight?: Insight | null
  controls?: ReactNode
  legend?: ReactNode
  /** Method note under the chart: thresholds, definitions, data limits. */
  note?: ReactNode
  /** The chart or charts. */
  children: ReactNode
  /** The same values as an HTML table, inside the "Show data" disclosure. */
  table: ReactNode
}

/** Place the finding and method note after the plot so the chart stays near its title. */
export function ChartCard({
  ref,
  span = CardSpan.half,
  question,
  takeaway,
  insight,
  controls,
  legend,
  note,
  children,
  table,
}: ChartCardProps) {
  const titleId = useId()
  return (
    <article className="card" data-span={span} aria-labelledby={titleId} ref={ref}>
      <header>
        <h3 id={titleId}>{question}</h3>
        <p className="takeaway">{takeaway}</p>
      </header>
      {controls ? <div className="controls">{controls}</div> : null}
      {legend}
      <div className="gallery-plot chart-stage">{children}</div>
      {insight ? <p className="finding">{insight.text}</p> : null}
      {note ? <p className="note">{note}</p> : null}
      <details className="data">
        <summary>Show data</summary>
        {table}
      </details>
    </article>
  )
}
