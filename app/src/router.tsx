import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  retainSearchParams,
  stripSearchParams,
} from '@tanstack/react-router'
import { validateAskSearch } from './ask/search'
import { GalleryPage } from './gallery/GalleryPage'
import { GALLERY_SEARCH_DEFAULTS, validateGallerySearch } from './gallery/search'
import { validateSavedSearch } from './saved/search'
import { dashboardSearchSchema, dashboardsSearchSchema } from './views/dashboards/search'
import { SavedTab } from '../shared/contract'
import { parseSearch, stringifySearch } from './search-params'
import { AppShell } from './shell/AppShell'
import { FILTER_KEYS } from './shell/filters'
import { installSharedElements } from './shell/motion'
import { appHref, legacyUrl, navIndex, stripBase } from './shell/nav'
import { AskParam, rootSearchSchema } from './shell/root-search'
import { LoadingView, NotFoundView, RouteErrorView } from './shell/View'
import { ComparePage } from './views/compare/ComparePage'
import { compareSearchSchema } from './views/compare/search'
import { homeSearchSchema } from './views/home/search'
import { projectSearchSchema, projectsSearchSchema } from './views/projects/search'
import { HomePage } from './views/home/HomePage'
import { QueriesPage, QueryPage } from './views/queries/QueriesPage'
import { queriesSearchSchema, validateQuerySearch } from './views/queries/search'
import { searchSearchSchema } from './views/search/search'
import { SearchPage } from './views/search/SearchPage'
import { sessionSearchSchema } from './views/session/search'
import { SessionPage } from './views/session/SessionPage'
import { sessionsSearchSchema } from './views/sessions/search'
import { SessionsPage } from './views/sessions/SessionsPage'
import { sqlSearchSchema } from './views/sql/search'
import { SqlPage } from './views/sql/SqlPage'
import { trendsSearchSchema } from './views/trends/search'
import { TrendsPage } from './views/trends/TrendsPage'

/**
 * The root route: the app shell and the global filters.
 *
 * <agent>
 * - Every route inherits the filter params. `retainSearchParams` copies them into each navigation, so a `<Link>` (or an agent answer link) without filters keeps them.
 * - The root also validates the global `ask` key (`shell/root-search.ts`). It is not retained: a link to another page drops it.
 * - An explicit filter key in a link REPLACES the retained value. Links never set a filter key unless they mean to change the filter.
 * - Each view owns its own `views/<name>/search.ts`. Later lanes edit those files and their components, never this file.
 * </agent>
 * @see the unified-explorer spec, step U1 (not published, see `docs/specs/README.md`)
 */
const rootRoute = createRootRoute({
  validateSearch: rootSearchSchema,
  search: { middlewares: [retainSearchParams([...FILTER_KEYS])] },
  component: AppShell,
  notFoundComponent: NotFoundView,
})

/** Home: overview tiles and charts (U3). */
export const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: homeSearchSchema,
  component: HomePage,
})

/** The session list (U2). */
export const sessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions',
  validateSearch: sessionsSearchSchema,
  component: SessionsPage,
})

/** One session and its transcript (U2). Session data ignores the global filters. */
export const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/session/$id',
  validateSearch: sessionSearchSchema,
  component: SessionPage,
})

/** Full transcript search (U3). */
export const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: searchSearchSchema,
  component: SearchPage,
})

/** Compare with Distributions (U7a). */
export const compareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/compare',
  validateSearch: compareSearchSchema,
  component: ComparePage,
})

/** Trends with Biggest movers (U7b). */
export const trendsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/trends',
  validateSearch: trendsSearchSchema,
  component: TrendsPage,
})

/** The list of saved queries (U7b). */
export const queriesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/query',
  validateSearch: queriesSearchSchema,
  component: QueriesPage,
})

/** One saved query with its params form (U7b). Its own params are `p.<name>` keys. */
export const queryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/query/$name',
  validateSearch: validateQuerySearch,
  component: QueryPage,
})

/** Ad-hoc read-only SQL (U7b). The global filters do not apply. */
export const sqlRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sql',
  validateSearch: sqlSearchSchema,
  component: SqlPage,
})

/** The chart gallery: live saved queries with the global filters. Every chart toggle is a typed search param. */
export const chartsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/charts',
  validateSearch: validateGallerySearch,
  search: { middlewares: [stripSearchParams(GALLERY_SEARCH_DEFAULTS)] },
  component: GalleryPage,
  errorComponent: RouteErrorView,
})

/**
 * Old Ask page links from outside the app (a pasted URL, a new tab): `/ask?thread=<id>` redirects to `/?ask=<id>`, which opens that thread expanded over Home.
 * - Inside the app, Ask opens over the current page through `?ask=` (`withAsk`); nothing links here.
 * @see the unified-explorer spec, step U4 "Expanded Ask" (not published, see `docs/specs/README.md`)
 */
export const askRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/ask',
  validateSearch: validateAskSearch,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/',
      search: { ask: search.thread ?? AskParam.New, ...(search.demo ? { demo: true } : {}) } as never,
      replace: true,
    })
  },
})

/**
 * The Saved page: notes, tags and dashboard panels that the Ask agent wrote. It loads lazily, so other pages never download assistant-ui, Streamdown, Shiki or Mermaid.
 * @see the ask-agent spec, milestone M4 (not published, see `docs/specs/README.md`)
 */
/**
 * The dashboard list (spec `combined-explorer` WS5). Search, scope, owner, pinned and sort are search params, so a link keeps the view.
 * - `?name=` is an older name-based panel group of the first dashboard design: the page shows it, or opens the dashboard that took it over.
 */
export const dashboardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboards',
  validateSearch: dashboardsSearchSchema,
  component: lazyRouteComponent(() => import('./views/dashboards/DashboardsPage'), 'DashboardsPage'),
  pendingComponent: () => <LoadingView label="Loading the dashboards" />,
})

/**
 * One dashboard: `/dashboards/dash_<id>`. The time range and the template variables are search params (`time`, `from_ts`, `to_ts`, `tpl_var_<name>`), so a link reproduces the view.
 * <agent>A dashboard ID has no dot, so the server gives `index.html` to this path on a direct load.</agent>
 */
export const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboards/$dashboardId',
  validateSearch: dashboardSearchSchema,
  component: lazyRouteComponent(() => import('./views/dashboards/DashboardPage'), 'DashboardPage'),
  pendingComponent: () => <LoadingView label="Loading the dashboard" />,
})

export const savedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/saved',
  validateSearch: validateSavedSearch,
  /** `/saved?tab=dashboards` is the old address of the dashboards. Stored links in notes and answers use it (`link_to`, `app/server/links.ts`). */
  beforeLoad: ({ location }) => {
    const raw = location.search as Record<string, unknown>
    if (raw.tab === SavedTab.Dashboards)
      throw redirect({ to: '/dashboards', search: raw.demo ? { demo: true as const } : {}, replace: true })
  },
  component: lazyRouteComponent(() => import('./saved/SavedPage'), 'SavedPage'),
  pendingComponent: () => <LoadingView label="Loading the Saved page" />,
})

/** The Projects page (U20): repository and ticket settings for each project. It loads lazily: it is a settings page that few visits open. */
export const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  validateSearch: projectsSearchSchema,
  component: lazyRouteComponent(() => import('./views/projects/ProjectsPage'), 'ProjectsPage'),
  pendingComponent: () => <LoadingView label="Loading the Projects page" />,
})

/** One project (spec ai-feature-followups M6): `/project?name=<project>`. A search parameter, so a name with a dot needs no server rule. It ignores the global filters. */
export const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/project',
  validateSearch: projectSearchSchema,
  component: lazyRouteComponent(() => import('./views/projects/ProjectPage'), 'ProjectPage'),
  pendingComponent: () => <LoadingView label="Loading the project" />,
})

/** The AI calls page (spec ai-feature-followups M1): the call queue, a stop for each call, and the call log. Owners only. It loads lazily. */
export const aiCallsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/ai-calls',
  component: lazyRouteComponent(() => import('./views/ai-calls/AiCallsPage'), 'AiCallsPage'),
  pendingComponent: () => <LoadingView label="Loading the AI calls page" />,
})

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('./views/settings/SettingsPage'), 'SettingsPage'),
})

/** Direction types for route view transitions. CSS reads them with `:active-view-transition-type()` (`shell/shell.css`). */
export const NavigationDirection = {
  forward: 'forward',
  backward: 'backward',
} as const

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The URL of an old link (`/#/session/<id>?…`, `/app/<p>`), rewritten in place before {@link router} reads the location. No history entry is added.
 * @see {@link legacyUrl}
 */
if (typeof window !== 'undefined') {
  const { pathname, search, hash } = window.location
  const legacyLocation = legacyUrl({ pathname: stripBase(pathname), search, hash })
  if (legacyLocation) window.history.replaceState(window.history.state, '', appHref(legacyLocation))
}

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    homeRoute,
    sessionsRoute,
    sessionRoute,
    searchRoute,
    compareRoute,
    trendsRoute,
    queriesRoute,
    queryRoute,
    sqlRoute,
    chartsRoute,
    askRoute,
    dashboardsRoute,
    dashboardRoute,
    savedRoute,
    projectsRoute,
    projectRoute,
    aiCallsRoute,
    settingsRoute,
  ]),
  /** The mount path of the app (`/`, or a preview path such as `/design-preview/`). Vite `base` sets it. */
  basepath: import.meta.env.BASE_URL,
  parseSearch,
  stringifySearch,
  scrollRestoration: true,
  defaultPendingComponent: () => <LoadingView label="Loading" />,
  defaultErrorComponent: RouteErrorView,
  /**
   * Same-document view transition on a path change only.
   * - A search-param change (a filter, a chart toggle) returns `false`: no document transition.
   * - Reduced motion returns `false`: no transition at all, not only a still one.
   * - Direction follows the rail order ({@link navIndex}): a destination lower in the rail slides in from the right.
   */
  defaultViewTransition: {
    types: ({ fromLocation, toLocation, pathChanged }) => {
      if (!pathChanged || reducedMotion()) return false
      const from = navIndex(stripBase(fromLocation?.pathname ?? '/'))
      const to = navIndex(stripBase(toLocation.pathname))
      return [to >= from ? NavigationDirection.forward : NavigationDirection.backward]
    },
  },
})

/** Clears shared-element names after each route transition, and arms the session title on the way back from a session. */
installSharedElements(router)

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
