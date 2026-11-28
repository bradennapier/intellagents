import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { type CSSProperties, useId, useMemo } from 'react'
import { useSavedQuery } from '../../data/client'
import { formatNumber, formatRate } from '../../data/format'
import { TOKEN_PARTS } from '../../data/token-parts'
import { Segmented } from '../../gallery/components/Segmented'
import { Card } from '../../shell/Card'
import { Tip } from '../../shell/tip/Tip'
import { Placeholder } from '../../shell/chart/Placeholder'
import { IgnoresNote } from '../../shell/View'
import { bucketSessionsSearch, DIST_CARDS, type DistCard, type DistMetric, distBars } from './distributions-model'
import type { CompareSearch } from './search'

const compareRoute = getRouteApi('/compare')

const DISTRIBUTIONS_QUERY = 'distributions'

/** Loaded height in px of the tallest histogram card, so the placeholders hold its place (F12). */
const DIST_CARD_HEIGHT = 384

type Row = Readonly<Record<string, unknown>>

/** "Distributions per session tree" (the old `histogramCard` section, `explorer/public/pages.js:375-383`): four histograms, each bar a link to its sessions. */
export function Distributions() {
  const result = useSavedQuery(DISTRIBUTIONS_QUERY)
  const headingId = useId()
  return (
    <section className="dists" aria-labelledby={headingId}>
      <header className="dists-head">
        <h2 id={headingId}>Distributions per session tree</h2>
        <p>
          How many session trees fall in each range. A tree is a top-level session with all its subagents. Select a bar
          to list those sessions.
        </p>
      </header>
      <IgnoresNote filters={result.ignored} />
      {result.error ? <p role="alert">{result.error.message}</p> : null}
      {result.data ? (
        <div className="dist-grid" {...(result.isPlaceholderData ? { 'data-refetching': '' } : {})}>
          {DIST_CARDS.map((card) => (
            <DistHistogram key={card.title} card={card} rows={result.data.rows} />
          ))}
        </div>
      ) : result.error ? null : (
        <div className="dist-grid">
          <Placeholder label="Loading the distributions" heights={DIST_CARDS.map(() => DIST_CARD_HEIGHT)} />
        </div>
      )}
    </section>
  )
}

/**
 * One histogram card. With two metrics, "Count by" switches them (tokens: fresh tokens or cache reads).
 * - Both token metrics share the same buckets. Rows have index keys, so a switch keeps each row and only its bar length and count change. The bar length transitions in CSS.
 * - A bucket with no trees is plain text, not a link.
 */
function DistHistogram({ card, rows }: { card: DistCard; rows: readonly Row[] }) {
  const chosen = compareRoute.useSearch({ select: (search) => search.dist })
  const navigate = useNavigate({ from: '/compare' })
  /** The card's choice is the `dist` search param when this card offers it, else its first metric. A link keeps the choice. */
  const metric: DistMetric | undefined =
    card.metrics.find((entry) => entry.metric === chosen)?.metric ?? card.metrics[0]?.metric
  const setMetric = (next: DistMetric) => {
    const dist = next === card.metrics[0]?.metric ? undefined : (next as CompareSearch['dist'])
    void navigate({
      search: (previous) => ({ ...previous, dist }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })
  }
  const { bars, total } = useMemo(() => (metric ? distBars(rows, metric) : { bars: [], total: 0 }), [rows, metric])
  if (!metric) return null
  const part = TOKEN_PARTS.find((entry) => entry.key === metric)
  const color = part ? `var(${part.color})` : undefined
  const single = card.metrics.length === 1 ? card.metrics[0] : undefined
  return (
    <Card
      className="dist-card"
      title={
        <h3>
          {card.title} <Tip term={metric} />
        </h3>
      }
      actions={<span>{formatNumber(total)} trees</span>}
    >
      {single ? null : (
        <div className="dist-switch">
          <Segmented
            legend="Count by"
            options={card.metrics.map((entry) => ({ value: entry.metric, label: entry.text }))}
            value={metric}
            onChange={setMetric}
          />
        </div>
      )}
      <ol
        className="dist-list"
        aria-label={`${card.title}, ${card.metrics.find((entry) => entry.metric === metric)?.text ?? ''}`}
      >
        {bars.map((bar, index) => {
          const cells = (
            <>
              <span className="dist-label">{bar.label}</span>
              <span className="dist-track" aria-hidden="true">
                <span
                  className="dist-fill"
                  style={{ '--l': bar.length, ...(color ? { '--c': color } : {}) } as CSSProperties}
                />
              </span>
              <span className="dist-value">
                {formatNumber(bar.trees)}
                <span className="visually-hidden">{bar.trees === 1 ? ' tree' : ' trees'}</span>
              </span>
              <span className="dist-share">{total ? formatRate(bar.share) : ''}</span>
            </>
          )
          return (
            <li key={index}>
              {bar.trees ? (
                <Link className="dist-row" to="/sessions" search={bucketSessionsSearch(metric, bar.lo, bar.hi)}>
                  {cells}
                </Link>
              ) : (
                <span className="dist-row" data-empty="">
                  {cells}
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </Card>
  )
}
