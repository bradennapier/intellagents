import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useGlobalFilters } from '../../data/client'
import type { ChartStatus } from '../data'
import { CardSpan } from './ChartCard'

/** A card in the place of a chart: the chart title and one line. It takes the grid width of the chart. */
function StatusCard({
  title,
  span,
  busy = false,
  children,
}: {
  title: string
  span: CardSpan
  busy?: boolean
  children: ReactNode
}) {
  return (
    <article className="card chart-status" data-span={span} aria-busy={busy || undefined}>
      <header>
        <h3>{title}</h3>
      </header>
      {children}
    </article>
  )
}

/** Calls `draw` in its own render, so a throw in `draw` (a row check, a card) reaches the {@link ChartBoundary} above it. */
function Draw({ draw }: { draw: () => ReactNode }) {
  return <>{draw()}</>
}

/**
 * Keeps a render error inside its chart: the rest of the page stays.
 * - The parent gives it a `key` from the filters and the data times, so new rows draw the chart again.
 */
class ChartBoundary extends Component<{ title: string; span: CardSpan; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack)
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <StatusCard title={this.props.title} span={this.props.span}>
        <p role="alert" className="chart-empty">
          This chart did not draw. {this.state.error.message}
        </p>
      </StatusCard>
    )
  }
}

/**
 * One chart of the Charts page with its data states.
 * - Until every dataset has rows: a loading, error or missing-query card. With no rows in `data[0]`: "No data for these filters".
 * - `children` draws the chart inside an error boundary. Read the rows there with `chartRows`, so a bad row stays in this card.
 * - The page calls `useChartRows` for every dataset, outside this component's boundary, so each gate slot always reports.
 */
export function LiveChart({
  title,
  span,
  data,
  children,
}: {
  title: string
  span: CardSpan
  /** The datasets of the chart. The first one decides "No data for these filters". */
  data: readonly ChartStatus[]
  children: () => ReactNode
}) {
  const filters = useGlobalFilters()
  const failed = data.find((item) => item.state.error ?? item.state.catalogError)
  if (failed) {
    const error = failed.state.error ?? failed.state.catalogError
    return (
      <StatusCard title={title} span={span}>
        <p role="alert" className="chart-empty">
          The chart data did not load. {error?.message}
        </p>
      </StatusCard>
    )
  }
  const missing = data.find((item) => item.state.missing)
  if (missing)
    return (
      <StatusCard title={title} span={span}>
        <p role="alert" className="chart-empty">
          The saved query {missing.query} does not exist on this server.
        </p>
      </StatusCard>
    )
  if (data.some((item) => !item.state.data))
    return (
      <StatusCard title={title} span={span} busy>
        <p className="chart-empty">Loading the chart data.</p>
      </StatusCard>
    )
  if (data[0]?.state.data?.rows.length === 0)
    return (
      <StatusCard title={title} span={span}>
        <p className="chart-empty">No data for these filters.</p>
      </StatusCard>
    )
  return (
    <ChartBoundary
      key={`${JSON.stringify(filters)}:${data.map((item) => item.state.dataUpdatedAt).join(',')}`}
      title={title}
      span={span}
    >
      <Draw draw={children} />
    </ChartBoundary>
  )
}
