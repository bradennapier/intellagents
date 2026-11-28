import type { MouseEvent, ReactNode } from 'react'
import type { QueryResult, useSavedQuery } from '../../data/client'
import { armSharedElement, SharedElement } from '../../shell/motion'
import { plainClick } from '../sessions/SessionResult'

type SavedQueryState = Pick<
  ReturnType<typeof useSavedQuery>,
  'error' | 'catalogError' | 'missing' | 'data' | 'isPlaceholderData'
>

/**
 * The body of a data card: an error, a first-load placeholder, or the content.
 * - The first load shows `placeholder`: plain blocks at the final height of the content, so nothing moves when the data arrives (audit S05, layout shift).
 * - A refetch keeps the old content at reduced opacity (`data-refetching`), with no placeholder (dataviz "Skeleton flash on refetch").
 */
export function QueryBody({
  state,
  what,
  placeholder,
  children,
}: {
  state: SavedQueryState
  what: string
  placeholder: ReactNode
  children: (data: QueryResult) => ReactNode
}) {
  const error = state.error ?? state.catalogError
  if (error) {
    return (
      <p role="alert" className="panel-note">
        The {what} did not load. {error.message}
      </p>
    )
  }
  if (state.missing) {
    return (
      <p role="alert" className="panel-note">
        The saved query for the {what} does not exist on this server.
      </p>
    )
  }
  if (!state.data) {
    return (
      <div className="home-card-body" aria-busy="true" data-home-skeleton="">
        <span className="visually-hidden">Loading the {what}.</span>
        {placeholder}
      </div>
    )
  }
  return (
    <div className="home-card-body" {...(state.isPlaceholderData ? { 'data-refetching': '' } : {})}>
      {children(state.data)}
    </div>
  )
}

/** A chart's table twin, closed by default (dataviz: "Every chart has a table-view twin"). */
export function TableTwin({ children }: { children: ReactNode }) {
  return (
    <details className="data home-table-twin">
      <summary>Show data</summary>
      {children}
    </details>
  )
}

/** A plain block at a fixed height: the placeholder of a chart or a table row while the first load runs. */
export function Block({ height }: { height: number }) {
  return <div className="home-skeleton" aria-hidden="true" style={{ blockSize: `${height}px` }} />
}

/** The "Show data" line of a {@link TableTwin}, while it loads. */
export const TWIN_LINE = 33
/** The result table header and row heights (`shell/table/table.css`). */
const TABLE_HEAD = 29
const TABLE_ROW = 28

/** A table placeholder: the header and `rows` rows at their final heights. */
export function TableBlocks({ rows }: { rows: number }) {
  return <Block height={TABLE_HEAD + rows * TABLE_ROW} />
}

/**
 * Arms the chart-card morph on the card around the link, for a plain click only: a new tab does not navigate this page.
 * - `target` is the id that the destination card reads: `TRENDS_CHART_CARD` (`trends/TrendsPage.tsx`) or `chartCardId(metric, dim)` (`compare/search.ts`).
 * - Use it only on a link inside a card: the source of the morph is the closest `<article>`.
 */
export const morphTo = (target: string) => (event: MouseEvent<HTMLAnchorElement>) => {
  if (plainClick(event)) armSharedElement(SharedElement.ChartCard, target, event.currentTarget.closest('article'))
}
