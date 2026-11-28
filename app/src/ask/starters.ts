/**
 * @packageDocumentation
 * Starter questions for an empty Ask thread, chosen from the page that the reader has open.
 * <agent>
 * - Input is the same {@link AgentContext} that each send carries (`shell/agent-context.ts`), so "this session" in a starter matches what the server reads as `context.sessionId`.
 * - Keep each prompt answerable with the Ask tools of `server/tools.ts`. A starter that names a tool the agent lacks fails on the first click.
 * </agent>
 */
import type { AgentContext } from '../shell/agent-context'

/** One starter: a short title, a hint line under it and the question that the button sends. */
export interface Starter {
  title: string
  hint: string
  prompt: string
}

/** The pages that have their own starters, by the first two segments of the path. */
const PageKind = {
  /** `/session/<id>`: one session. */
  Session: 'session',
  /** `/dashboards`, with or without a search string: the dashboard list. No dashboard is open, so no starter says "this dashboard". */
  DashboardList: 'dashboard-list',
  /** `/dashboards/<id>`: one dashboard. Its starters name the ID, so they work also when the page chip is off. */
  Dashboard: 'dashboard',
  /** `/search`: a search result list. */
  Search: 'search',
  /** `/query/<name>`: one saved query. */
  Query: 'query',
  /** `/sessions`: the session list. */
  Sessions: 'sessions',
  /** Any other page. */
  Other: 'other',
} as const
type PageKind = (typeof PageKind)[keyof typeof PageKind]

/** Questions that work on every page. Each one uses a different card: chart, Mermaid diagram, note. */
export const GENERAL_STARTERS: readonly Starter[] = [
  {
    title: 'Tool calls per project',
    hint: 'Last 7 days, as a bar chart',
    prompt: 'Tool calls per project in the last 7 days, as a bar chart',
  },
  {
    title: 'Daily requests per model',
    hint: 'Last 14 days, as a line chart',
    prompt: 'Daily requests per model for the last 14 days, as a line chart',
  },
  {
    title: 'Most expensive sessions',
    hint: 'This week, with a saved summary note',
    prompt: 'Which 10 session trees cost the most this week? Save a short summary note.',
  },
  {
    title: 'Draw the data flow',
    hint: 'From a session file to ClickHouse',
    prompt: 'Draw how a session file reaches ClickHouse, as a Mermaid diagram',
  },
]

/** The path segments of a route, without its search string and fragment. */
function segmentsOf(route: string): string[] {
  return (route.split(/[?#]/)[0] ?? '').split('/').filter(Boolean)
}

function kindOf(route: string): PageKind {
  const [segment = '', next] = segmentsOf(route)
  if (segment === 'session') return PageKind.Session
  if (segment === 'dashboards') return next ? PageKind.Dashboard : PageKind.DashboardList
  if (segment === 'search') return PageKind.Search
  if (segment === 'query') return PageKind.Query
  if (segment === 'sessions') return PageKind.Sessions
  return PageKind.Other
}

function pageStarters(context: AgentContext): Starter[] {
  if (context.focus) {
    const title = context.focus.title
    return [
      {
        title: `Explain ${title}`,
        hint: 'What it shows and what stands out',
        prompt: `Explain what "${title}" shows on this page and what stands out.`,
      },
      {
        title: 'Show the data behind it',
        hint: 'The query and the rows, as a table',
        prompt: `Show the query and the rows behind "${title}" as a table.`,
      },
    ]
  }
  switch (kindOf(context.route)) {
    case PageKind.Session:
      return [
        {
          title: 'Summarize this session',
          hint: 'Main steps and open items, saved as a note',
          prompt: 'Summarize this session: the result, the main steps and the open items. Save it as a summary note.',
        },
        {
          title: 'Find the failures',
          hint: 'Failed tool calls and their causes',
          prompt: 'Which tool calls failed in this session, and why? Group them by cause.',
        },
        {
          title: 'Where did the time go?',
          hint: 'The longest steps and the waits',
          prompt: 'Where did this session spend its time? List the longest steps and the waits between them.',
        },
        {
          title: 'Tag this session',
          hint: 'Reuse existing tags where they fit',
          prompt: 'Add tags to this session. Reuse existing tags where they fit.',
        },
      ]
    case PageKind.DashboardList:
      return [
        {
          title: 'Build a dashboard',
          hint: 'Tool calls, failed calls and cost per project',
          prompt:
            'Build a private dashboard of tool calls, failed tool calls and cost per project. Use the time range variable for the period.',
        },
        {
          title: 'What do my dashboards show?',
          hint: 'What each one measures',
          prompt:
            'List the dashboards that I can see, with what each one measures, its scope and when it last changed.',
        },
      ]
    case PageKind.Dashboard: {
      const id = segmentsOf(context.route)[1] ?? ''
      /** A demo dashboard exists only in the browser, so `read_dashboard` cannot find it. */
      const demo = /^(?:1|true)$/.test(
        new URLSearchParams(context.route.split('?')[1]?.split('#')[0] ?? '').get('demo') ?? '',
      )
      if (demo || !id) return []
      return [
        {
          title: 'Explain this dashboard',
          hint: 'What each panel measures',
          prompt: `Explain what each panel of the dashboard ${id} measures and what stands out now. Call read_dashboard first.`,
        },
        {
          title: 'Suggest a panel',
          hint: 'One more measure that fits this dashboard',
          prompt: `Suggest one more panel that fits the dashboard ${id}. Call read_dashboard first. Show its query and a preview before you change the dashboard.`,
        },
      ]
    }
    case PageKind.Search:
      return [
        {
          title: 'Summarize these results',
          hint: 'Common themes across the matches',
          prompt: 'Summarize the sessions in these search results: the common themes and the outliers.',
        },
      ]
    case PageKind.Query:
      return [
        {
          title: 'Explain this query',
          hint: 'What it measures and how',
          prompt: 'Explain what this saved query measures and how its SQL works.',
        },
      ]
    case PageKind.Sessions:
      return [
        {
          title: 'Busiest projects this week',
          hint: 'Sessions and cost per project',
          prompt: 'Which projects had the most sessions this week? Show sessions and cost per project as a table.',
        },
      ]
    case PageKind.Other:
      return []
  }
}

/** Up to `limit` starters: the starters of the open page first, then general ones, with no title twice. */
export function startersFor(context: AgentContext, limit = 4): Starter[] {
  const result: Starter[] = []
  for (const starter of [...pageStarters(context), ...GENERAL_STARTERS]) {
    if (result.length >= limit) break
    if (!result.some((item) => item.title === starter.title)) result.push(starter)
  }
  return result
}
