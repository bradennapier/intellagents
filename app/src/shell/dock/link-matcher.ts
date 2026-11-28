import { parseSearch } from '../../search-params'
import { SITE_ORIGIN } from '../../site-origin'
import { legacyAppPath, legacyHashRoute, stripBase } from '../nav'
import { AskParam } from '../root-search'

/**
 * The public origin of the explorer. `link_to` builds every link on it.
 * @see `EXPLORER_ORIGIN` in `app/server/links.ts`
 */
export { SITE_ORIGIN }

/** What a link in an answer opens inside the app. */
export const InternalLinkKind = {
  /** A page of the app: the router navigates to `pathname` with `search`. */
  Route: 'route',
  /** An Ask thread: `?ask=<thread>` on the current page, so the dock opens expanded there. */
  Ask: 'ask',
} as const
export type InternalLinkKind = (typeof InternalLinkKind)[keyof typeof InternalLinkKind]

export type InternalLink =
  | { kind: typeof InternalLinkKind.Route; pathname: string; search: Record<string, string> }
  | { kind: typeof InternalLinkKind.Ask; thread: string }

/** The old explorer. The React router has no views for it, so its links load the page. */
const CLASSIC_PATH = /^\/classic(?:\/|$)/
/** Server routes, for example a CSV download. Not app pages. */
const API_PATH = /^\/api(?:\/|$)/

/**
 * Decides whether a link in an answer opens inside the app, and where.
 * - Internal: relative paths, the page's own origin, and {@link SITE_ORIGIN}.
 * - Old `/app/<p>` links map as the explorer's 308 maps them ({@link legacyAppPath}).
 * - Old hash links (`/#/<path>?…`, what `link_to` built before U5) map to `/<path>` with their query string ({@link legacyHashRoute}).
 * - `<base>ask?thread=<id>` maps to {@link InternalLinkKind.Ask}, so the thread opens over the current page.
 * - `undefined`: external links, `/classic/`, `/api/`, a link to a fragment of the same page, or a URL that does not parse.
 * @param pageUrl the URL of the current page, used to resolve relative links.
 */
export function matchInternalLink(href: string, pageUrl: string): InternalLink | undefined {
  if (href.startsWith('#') && !href.startsWith('#/')) return undefined
  let url: URL
  let page: URL
  try {
    url = new URL(href, pageUrl)
    page = new URL(pageUrl)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  if (url.origin !== page.origin && url.origin !== SITE_ORIGIN) return undefined
  const path = url.origin === page.origin ? stripBase(url.pathname) : url.pathname
  const hashed = path === '/' ? legacyHashRoute(url.hash) : undefined
  const pathname = hashed?.pathname ?? legacyAppPath(path)
  const query = hashed?.search ?? url.search
  if (CLASSIC_PATH.test(pathname) || API_PATH.test(pathname)) return undefined
  const search = parseSearch(query)
  if (pathname === '/ask' || pathname === '/ask/')
    return { kind: InternalLinkKind.Ask, thread: search.thread || AskParam.New }
  return { kind: InternalLinkKind.Route, pathname, search }
}
