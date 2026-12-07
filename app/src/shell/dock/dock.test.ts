import { describe, expect, it } from 'vitest'
import { AgentFocusKind, type AgentContext } from '../agent-context'
import { effectiveFilters, FILTER_KEYS, FilterOrigin } from '../filters'
import { getShare, resetShare, setShare, ShareKey, toggleShare } from './dock-store'
import { legacyUrl } from '../nav'
import { InternalLinkKind, matchInternalLink, SITE_ORIGIN } from './link-matcher'
import { chatRequestSchema } from '../../../shared/contract'
import { buildChatContext, cleanRoute } from './request-context'

const NOW = Date.parse('2026-11-16T12:00:00Z')
const filters = effectiveFilters({ project: 'storefront', origin: FilterOrigin.All }, NOW, 'UTC')
const context: AgentContext = {
  route: '/session/3b64d766?project=storefront&origin=all&part=p-9&ask=t-1&demo=1',
  sessionId: '3b64d766',
  partUid: 'p-9',
  focus: {
    kind: AgentFocusKind.Card,
    title: 'Top sessions',
    queryName: 'top_sessions',
    params: { from: filters.from, to: filters.to, tz: 'UTC', project: 'storefront', origin: '', top: 10 },
  },
}
const ALL_ON = { [ShareKey.Filters]: true, [ShareKey.Page]: true }

describe('the chat request builder', () => {
  it('sends the effective filters and the page with both chips on', () => {
    const request = buildChatContext({ filters, context, share: ALL_ON })
    expect(request.filters).toEqual(filters)
    expect(request.context).toMatchObject({
      route: '/session/3b64d766?project=storefront&origin=all&part=p-9',
      sessionId: '3b64d766',
      partUid: 'p-9',
    })
    expect(request.context?.focus?.params).toMatchObject({ project: 'storefront', top: 10 })
  })

  it('omits filters when the filters chip is off, and keeps the page', () => {
    const request = buildChatContext({ filters, context, share: { ...ALL_ON, [ShareKey.Filters]: false } })
    expect(request).not.toHaveProperty('filters')
    expect(request.context?.sessionId).toBe('3b64d766')
  })

  it('has no filter key in context.route or focus.params when the filters chip is off and the page chip is on', () => {
    const request = buildChatContext({ filters, context, share: { ...ALL_ON, [ShareKey.Filters]: false } })
    const route = new URLSearchParams(request.context?.route?.split('?')[1] ?? '')
    for (const key of FILTER_KEYS) expect(route.has(key)).toBe(false)
    expect(route.get('part')).toBe('p-9')
    expect(request.context?.focus).toEqual({
      kind: AgentFocusKind.Card,
      title: 'Top sessions',
      queryName: 'top_sessions',
    })
  })

  it('drops the focus summary with the filters chip off, because its rows can name a hidden filter value', () => {
    const withSummary: AgentContext = {
      route: '/',
      focus: {
        kind: AgentFocusKind.Card,
        title: 'Recent sessions',
        summary: 'Example title (secret-project, session-A)',
      },
    }
    const request = buildChatContext({ filters, context: withSummary, share: { ...ALL_ON, [ShareKey.Filters]: false } })
    expect(JSON.stringify(request)).not.toContain('secret-project')
    expect(request.context?.focus).toEqual({ kind: AgentFocusKind.Card, title: 'Recent sessions' })
  })

  it('trims a long page URL and long filter values to the contract limits, so the request still validates', () => {
    const long: AgentContext = { route: `/search?q=${'x'.repeat(5000)}` }
    const request = buildChatContext({
      filters: { ...filters, project: 'p'.repeat(800) },
      context: long,
      share: ALL_ON,
    })
    expect(request.context?.route?.length).toBe(4000)
    expect(request.filters?.project?.length).toBe(500)
    expect(chatRequestSchema.safeParse({ threadId: 't', messages: [], model: 'm', ...request }).success).toBe(true)
  })

  it('omits every page field when the page chip is off', () => {
    const request = buildChatContext({ filters, context, share: { ...ALL_ON, [ShareKey.Page]: false } })
    expect(request).not.toHaveProperty('context')
    expect(request.filters?.project).toBe('storefront')
    expect(
      buildChatContext({ filters, context, share: { [ShareKey.Filters]: false, [ShareKey.Page]: false } }),
    ).toEqual({})
  })

  it('keeps the context under 8 KB', () => {
    const big: AgentContext = {
      route: '/',
      focus: {
        kind: AgentFocusKind.Chart,
        title: 't'.repeat(900),
        summary: 's'.repeat(9000),
        params: { rows: 'r'.repeat(9000) },
      },
    }
    const request = buildChatContext({ filters, context: big, share: ALL_ON })
    expect(JSON.stringify(request.context).length).toBeLessThanOrEqual(8192)
    expect(request.context?.focus?.title).toHaveLength(300)
  })

  it('removes the private keys from the route', () => {
    expect(cleanRoute('/?ask=new&demo=1', false)).toBe('/')
    expect(cleanRoute('/sessions?origin=all&search=x', true)).toBe('/sessions?search=x')
  })
})

describe('the share toggles', () => {
  it('start on, toggle, and a new thread resets both to on', () => {
    resetShare()
    expect(getShare()).toEqual(ALL_ON)
    toggleShare(ShareKey.Filters)
    setShare(ShareKey.Page, false)
    expect(getShare()).toEqual({ [ShareKey.Filters]: false, [ShareKey.Page]: false })
    resetShare()
    expect(getShare()).toEqual(ALL_ON)
  })
})

/** The site origin with the other scheme (`http:` and `https:` swapped): a different origin, so its links are external. */
const OTHER_SCHEME_ORIGIN = SITE_ORIGIN.replace(/^https?:/, (scheme) => (scheme === 'https:' ? 'http:' : 'https:'))

describe('the internal-link matcher', () => {
  const page = 'https://workstation.example.ts.net:8444/sessions?project=storefront'

  it('routes relative paths, the page origin, the site origin and old /app links inside the app', () => {
    expect(matchInternalLink('/session/abc?part=p1', page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/session/abc',
      search: { part: 'p1' },
    })
    expect(matchInternalLink('search?q=x', page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/search',
      search: { q: 'x' },
    })
    expect(matchInternalLink('https://workstation.example.ts.net:8444/app/trends', page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/trends',
      search: {},
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/sessions?project=storefront&search=deploy`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/sessions',
      search: { project: 'storefront', search: 'deploy' },
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/app/`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/charts',
      search: {},
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/app`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/charts',
      search: {},
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/app/saved?tab=tags&tag=bug+fix`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/saved',
      search: { tab: 'tags', tag: 'bug fix' },
    })
  })

  it('maps old hash links to the path with their query string', () => {
    expect(matchInternalLink(`${SITE_ORIGIN}/#/session/3b64d766?project=storefront&part=p-2`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/session/3b64d766',
      search: { project: 'storefront', part: 'p-2' },
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/#/?range=7d`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/',
      search: { range: '7d' },
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/#/sessions?project=x&q=deploy`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/sessions',
      search: { project: 'x', search: 'deploy' },
    })
  })

  it('maps Ask links to ?ask= on the current page', () => {
    expect(matchInternalLink(`${SITE_ORIGIN}/app/ask?thread=t-42`, page)).toEqual({
      kind: InternalLinkKind.Ask,
      thread: 't-42',
    })
    expect(matchInternalLink(`${SITE_ORIGIN}/ask`, page)).toEqual({ kind: InternalLinkKind.Ask, thread: 'new' })
  })

  it('maps an old /classic/ link to its app route, or to Home', () => {
    expect(matchInternalLink(`${SITE_ORIGIN}/classic/#/compare?metric=tokens`, page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/compare',
      search: { metric: 'tokens' },
    })
    expect(matchInternalLink('/classic/#/query/tools', page)).toEqual({
      kind: InternalLinkKind.Route,
      pathname: '/query/tools',
      search: {},
    })
    expect(matchInternalLink('/classic', page)).toEqual({ kind: InternalLinkKind.Route, pathname: '/', search: {} })
  })

  it('leaves /api/, other sites, fragments and other protocols to the browser', () => {
    expect(matchInternalLink('/api/query?name=x', page)).toBeUndefined()
    expect(matchInternalLink('/app/api/query', page)).toBeUndefined()
    expect(matchInternalLink('https://example.com/session/abc', page)).toBeUndefined()
    expect(matchInternalLink(`${OTHER_SCHEME_ORIGIN}/sessions`, page)).toBeUndefined()
    expect(matchInternalLink('#user-content-fn-1', page)).toBeUndefined()
    expect(matchInternalLink('mailto:someone@example.com', page)).toBeUndefined()
  })
})

describe('old links on page load', () => {
  const at = (pathname: string, search = '', hash = '') => legacyUrl({ pathname, search, hash })

  it('turns an old hash link on / into its route with the query string', () => {
    expect(at('/', '', '#/session/3b64d766?project=storefront&part=p-2')).toBe(
      '/session/3b64d766?project=storefront&part=p-2',
    )
    expect(at('/', '', '#/')).toBe('/')
    expect(at('/', '', '#/?range=7d')).toBe('/?range=7d')
    expect(at('/', '', '#/compare?metric=cost&dim=model')).toBe('/compare?metric=cost&dim=model')
    expect(at('/', '', '#/query/top_tools')).toBe('/query/top_tools')
  })

  it('turns an old /classic/ link into its route, or into Home', () => {
    expect(at('/classic/', '', '#/compare?project=p&metric=cost')).toBe('/compare?project=p&metric=cost')
    expect(at('/classic/', '', '#/query/top_tools?pr=o%2Fr%2312')).toBe('/query/top_tools?pr=o%2Fr%2312')
    expect(at('/classic/')).toBe('/')
    expect(at('/classic', '?x=1')).toBe('/')
    expect(at('/classical')).toBeUndefined()
  })

  it('moves the old Sessions text search from q to search', () => {
    expect(at('/', '', '#/sessions?q=deploy&origin=all')).toBe('/sessions?origin=all&search=deploy')
    expect(at('/', '', '#/sessions?q=old&search=new')).toBe('/sessions?q=old&search=new')
  })

  it('maps an old /app path as the server 308 does, with the search and hash', () => {
    expect(at('/app/sessions', '?project=x')).toBe('/sessions?project=x')
    expect(at('/app/', '?origin=all')).toBe('/charts?origin=all')
    expect(at('/app')).toBe('/charts')
    expect(at('/app/session/abc', '?part=p-1', '#top')).toBe('/session/abc?part=p-1#top')
  })

  it('leaves current URLs and fragments alone', () => {
    expect(at('/')).toBeUndefined()
    expect(at('/', '', '#user-content-fn-1')).toBeUndefined()
    expect(at('/sessions', '?project=x', '#/session/abc')).toBeUndefined()
    expect(at('/apps')).toBeUndefined()
    expect(at('/charts', '?origin=all')).toBeUndefined()
  })
})

describe('odd old hash links', () => {
  it('are not routes, and never throw while the router loads or an answer renders', async () => {
    const { legacyHashRoute, legacyUrl } = await import('../nav')
    expect(legacyHashRoute('#//a b')).toBeUndefined()
    expect(legacyUrl({ pathname: '/', search: '', hash: '#//a b' })).toBeUndefined()
    expect(() => matchInternalLink('/#//a b', `${SITE_ORIGIN}/sessions`)).not.toThrow()
    expect(legacyHashRoute('#/sessions?q=x')).toEqual({ pathname: '/sessions', search: '?search=x' })
  })
})
