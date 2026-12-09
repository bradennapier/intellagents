import { describe, expect, it } from 'vitest'
import { filtersOffNote, ignoresFilters, MORE_ITEMS, NAV_ITEMS, navOwner, routeTitle, TAB_PATHS } from './nav'

describe(navOwner.name, () => {
  it('marks Sessions for a session page and Queries for one query', () => {
    expect(navOwner('/session/7fe8d8c8-fcb4-4433-bd3d-8687ed54eeb5')).toBe('/sessions')
    expect(navOwner('/query/top_tools')).toBe('/query')
  })

  it('marks Home only for the root and an unknown path', () => {
    expect(navOwner('/')).toBe('/')
    expect(navOwner('/no-such-page')).toBe('/')
    expect(navOwner('/sessions')).toBe('/sessions')
  })
})

describe('MORE_ITEMS', () => {
  it('keeps account Settings and project settings reachable in both navigation menus', () => {
    for (const [path, label] of [
      ['/settings', 'Settings'],
      ['/projects', 'Projects'],
      ['/ai-calls', 'AI calls'],
    ] as const) {
      expect(NAV_ITEMS).toContainEqual(expect.objectContaining({ to: path, label }))
      expect(MORE_ITEMS).toContainEqual(expect.objectContaining({ to: path, label }))
      expect(navOwner(path)).toBe(path)
      expect(routeTitle(path)).toBe(label)
      expect(ignoresFilters(path)).toBe(true)
    }
  })

  it('offers Charts in both menus, with the global filters', () => {
    expect(MORE_ITEMS).toContainEqual(expect.objectContaining({ to: '/charts', label: 'Charts' }))
    expect(ignoresFilters('/charts')).toBe(false)
    expect(filtersOffNote('/sql')).toBe('The global filters do not apply to this page.')
  })

  it('holds every rail page that has no tab, so no page is out of reach on a phone', () => {
    const reachable = new Set<string>([...TAB_PATHS, ...MORE_ITEMS.map((item) => item.to)])
    expect(NAV_ITEMS.every((item) => reachable.has(item.to))).toBe(true)
    expect(MORE_ITEMS.some((item) => (TAB_PATHS as readonly string[]).includes(item.to))).toBe(false)
  })
})
