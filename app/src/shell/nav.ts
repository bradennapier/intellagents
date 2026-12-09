import {
  ActivityIcon,
  BarChart3Icon,
  BookmarkIcon,
  DatabaseIcon,
  FolderGit2Icon,
  LayoutDashboardIcon,
  GitCompareArrowsIcon,
  HomeIcon,
  type LucideIcon,
  ListIcon,
  SearchIcon,
  SettingsIcon,
  SquareTerminalIcon,
  TrendingUpIcon,
} from 'lucide-react'

/** The sections of the rail, in rail order. The compact rail (720 to 1280 px) shows a line between sections in place of the label. */
export const NavGroup = {
  /** Read and compare sessions. */
  Explore: 'Explore',
  /** Saved queries, SQL, charts and saved items. */
  Data: 'Data',
  /** Project and account settings. */
  Workspace: 'Workspace',
} as const
export type NavGroup = (typeof NavGroup)[keyof typeof NavGroup]

/**
 * Rail destinations in rail order: the old explorer's pages first, in its order (`explorer/public/index.html:16-24`), then Charts, Saved and Projects.
 * The order also sets the slide direction of route transitions (`src/router.tsx`). The rail "Ask" entry is a button, not a destination (`NavList.tsx`).
 */
export const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: HomeIcon, group: NavGroup.Explore },
  { to: '/sessions', label: 'Sessions', icon: ListIcon, group: NavGroup.Explore },
  { to: '/compare', label: 'Compare', icon: GitCompareArrowsIcon, group: NavGroup.Explore },
  { to: '/trends', label: 'Trends', icon: TrendingUpIcon, group: NavGroup.Explore },
  { to: '/search', label: 'Search', icon: SearchIcon, group: NavGroup.Explore },
  { to: '/query', label: 'Queries', icon: DatabaseIcon, group: NavGroup.Data },
  { to: '/sql', label: 'SQL', icon: SquareTerminalIcon, group: NavGroup.Data },
  { to: '/charts', label: 'Charts', icon: BarChart3Icon, group: NavGroup.Data },
  { to: '/dashboards', label: 'Dashboards', icon: LayoutDashboardIcon, group: NavGroup.Data },
  { to: '/saved', label: 'Saved', icon: BookmarkIcon, group: NavGroup.Data },
  { to: '/projects', label: 'Projects', icon: FolderGit2Icon, group: NavGroup.Workspace },
  { to: '/ai-calls', label: 'AI calls', icon: ActivityIcon, group: NavGroup.Workspace },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, group: NavGroup.Workspace },
] as const satisfies ReadonlyArray<{ to: string; label: string; icon: LucideIcon; group: NavGroup }>

export type NavPath = (typeof NAV_ITEMS)[number]['to']

/** The page links of the phone tab bar (`TabBar.tsx`), in tab order. "Ask" and "More" follow them as buttons. */
export const TAB_PATHS = ['/', '/sessions', '/search'] as const satisfies readonly NavPath[]

/** The pages of the phone "More" sheet: every rail page that has no tab, in rail order. */
export const MORE_ITEMS = NAV_ITEMS.filter((item) => !(TAB_PATHS as readonly string[]).includes(item.to))

/**
 * The rail page that a path belongs to, for the current-page mark of the tab bar. `/session/$id` belongs to Sessions, `/query/$name` to Queries, `/project` to Projects.
 * @param pathname a router pathname.
 */
export function navOwner(pathname: string): NavPath {
  if (pathname.startsWith('/session/')) return '/sessions'
  if (pathname === '/project') return '/projects'
  const item = NAV_ITEMS.find((entry) => entry.to !== '/' && pathname.startsWith(entry.to))
  return item?.to ?? '/'
}

/**
 * Position of a path in the rail, for the slide direction. `/session/$id` sits right after Sessions.
 * @param pathname a router pathname.
 */
export function navIndex(pathname: string): number {
  if (pathname.startsWith('/session/')) return 1.5
  if (pathname === '/project') return NAV_ITEMS.findIndex((item) => item.to === '/projects') + 0.5
  const index = NAV_ITEMS.findIndex((item) => item.to !== '/' && pathname.startsWith(item.to))
  return index === -1 ? 0 : index
}

/**
 * The default document title of a path: the rail label, "Session" or "Query". A view with a `ViewHeader` refines it.
 * @param pathname a router pathname.
 */
export function routeTitle(pathname: string): string {
  if (pathname.startsWith('/session/')) return 'Session'
  if (pathname.startsWith('/query/')) return 'Query'
  if (pathname === '/project') return 'Project'
  const item =
    pathname === '/' ? NAV_ITEMS[0] : NAV_ITEMS.find((entry) => entry.to !== '/' && pathname.startsWith(entry.to))
  return item?.label ?? 'Page not found'
}

/** Paths whose data ignores the global filters. The top bar hides the filter bar there, as the old explorer did on Session and SQL (`explorer/public/app.js:105`). Saved items have fixed queries. A dashboard has its own variable bar. Projects and Project show settings and all-time counts. AI calls shows every call of the install. */
export const ignoresFilters = (pathname: string): boolean =>
  pathname.startsWith('/session/') ||
  pathname === '/sql' ||
  pathname === '/dashboards' ||
  pathname.startsWith('/dashboards/') ||
  pathname === '/saved' ||
  pathname === '/projects' ||
  pathname === '/project' ||
  pathname === '/ai-calls' ||
  pathname === '/settings'

/**
 * The top bar note in place of the filter bar on a path that {@link ignoresFilters}, or null for no note.
 * - Settings gets no note: it has no data to filter.
 */
export const filtersOffNote = (pathname: string): string | null =>
  pathname === '/settings' ? null : 'The global filters do not apply to this page.'

const appBase = import.meta.env.BASE_URL.replace(/\/$/, '')

/** Prefix an app route for a native link. Auth and API links use their own paths. */
export const appHref = (path: string): string => `${appBase}${path}`

/** Read a browser pathname as an app route. Paths outside the app stay intact. */
export function stripBase(pathname: string): string {
  if (!appBase) return pathname
  if (pathname === appBase) return '/'
  return pathname.startsWith(`${appBase}/`) ? pathname.slice(appBase.length) : pathname
}

/** Where the app lived before U5. */
const OLD_APP_PATH = /^\/app(?:\/|$)/

/**
 * The route of a path under the old `/app/` base (spec unified-explorer U5, behavior row 4). Other paths stay the same.
 * - `/app` and `/app/` → `/charts`, as `link_to` built Charts links before U5. `/app/<p>` → `/<p>`.
 * <agent>Server twin: `appRedirectPath` in `explorer/lib/app.mjs`, which answers 308 with the same mapping. Change both together.</agent>
 */
export function legacyAppPath(pathname: string): string {
  if (!OLD_APP_PATH.test(pathname)) return pathname
  const rest = pathname.slice('/app'.length).replace(/^\/+/, '/')
  return rest === '' || rest === '/' ? '/charts' : rest
}

/**
 * The route of an old explorer hash link, `/#/<path>?<query>` (behavior row 3). `undefined` when the hash is not a route.
 * - The routes keep their paths. `search` is `''` or starts with `?`.
 * - Sessions: the old page read its text search from `q` (`explorer/public/pages.js:225`), the new one reads `search`, so `q` moves there.
 */
export function legacyHashRoute(hash: string): { pathname: string; search: string } | undefined {
  if (!hash.startsWith('#/')) return undefined
  let url: URL
  try {
    url = new URL(hash.slice(1), 'http://hash.invalid')
  } catch {
    /** An odd hash such as `#//a b` is not a route. Throwing here would stop `router.tsx` from loading: a blank page. */
    return undefined
  }
  const params = url.searchParams
  const text = params.get('q')
  if (url.pathname === '/sessions' && text !== null && !params.has('search')) {
    params.delete('q')
    params.set('search', text)
  }
  const search = params.toString()
  return { pathname: url.pathname, search: search ? `?${search}` : '' }
}

/** Where the old explorer lived from U5 until its removal. Ask answers can still hold its Compare and Query links. */
const CLASSIC_PATH = /^\/classic(?:\/|$)/

/**
 * The app route of a link to the old explorer, or `undefined` when the path is not where the old explorer lived.
 * - `/#/<path>?…` (before U5) and `/classic/#/<path>?…` (from U5) → `/<path>?…` ({@link legacyHashRoute}).
 * - `/classic/` without a hash route → Home.
 */
export function oldExplorerRoute(pathname: string, hash: string): { pathname: string; search: string } | undefined {
  const classic = CLASSIC_PATH.test(pathname)
  if (pathname !== '/' && !classic) return undefined
  return legacyHashRoute(hash) ?? (classic ? { pathname: '/', search: '' } : undefined)
}

/**
 * The new URL (path, search and hash) of an old link to this site, or `undefined` when the URL is current.
 * - An old explorer link → {@link oldExplorerRoute}.
 * - `/app/<p>?…` → {@link legacyAppPath}. The explorer already answers 308 for these; this covers the Vite dev server and `serve-csp.mjs`.
 */
export function legacyUrl({
  pathname,
  search,
  hash,
}: Pick<Location, 'pathname' | 'search' | 'hash'>): string | undefined {
  const hashed = oldExplorerRoute(pathname, hash)
  if (hashed) return `${hashed.pathname}${hashed.search}`
  const path = legacyAppPath(pathname)
  return path === pathname ? undefined : `${path}${search}${hash}`
}
