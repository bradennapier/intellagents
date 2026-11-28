import './ask-about.css'
import { useEffectiveFilters } from '../../data/client'
import { type ParamValue, projectParams, type QueryInfo } from '../../data/catalog'
import { type AgentFocusKind, useAskAbout } from '../../shell/agent-context'

export interface AskAboutButtonProps {
  kind: AgentFocusKind
  /**
   * The name of the card or of its list.
   * - The accessible name is "Ask about <title>", so the buttons of a page differ in a screen reader's list (modern-web-guidance "card").
   */
  title: string
  /** The saved query behind the card (`useSavedQuery().query`). Undefined while the catalog loads. */
  query: QueryInfo | undefined
  /** The query's own params, as passed to `useSavedQuery`. The button projects the filters the same way. */
  params?: Readonly<Record<string, ParamValue | null | undefined>>
  /** A few lines about the rows on screen. Undefined while they load. */
  summary: string | undefined
}

/**
 * "Ask" at the end of a Home card header or on the Search results: sets the agent focus and opens the dock ({@link useAskAbout}).
 * - The focus carries the params after filter projection, so the agent can run the same query again.
 * - A quiet 12px text button with no border and no icon (audit S09): one per card, so it must not compete with the data.
 */
export function AskAboutButton({ kind, title, query, params, summary }: AskAboutButtonProps) {
  const askAbout = useAskAbout()
  const filters = useEffectiveFilters()
  return (
    <button
      type="button"
      className="ask-about"
      aria-label={`Ask about ${title}`}
      disabled={!query || summary === undefined}
      onClick={() => {
        if (!query) return
        askAbout({
          kind,
          title,
          queryName: query.name,
          params: projectParams(query, filters, params),
          ...(summary ? { summary } : {}),
        })
      }}
    >
      Ask
    </button>
  )
}
