import { describe, expect, it } from 'vitest'
import { GENERAL_STARTERS, startersFor } from './starters'

const mentionsOpenDashboard = (text: string) => /this dashboard/i.test(text)

describe('Dashboard starters', () => {
  it('never says "this dashboard" on the dashboard list', () => {
    for (const route of ['/dashboards', '/dashboards?scope=private', '/dashboards/?q=cost#top']) {
      const starters = startersFor({ route })
      expect(starters[0]?.title).toBe('Build a dashboard')
      for (const starter of starters) {
        expect(mentionsOpenDashboard(starter.title)).toBe(false)
        expect(mentionsOpenDashboard(starter.hint)).toBe(false)
        expect(mentionsOpenDashboard(starter.prompt)).toBe(false)
      }
    }
  })

  it('names the open dashboard by its ID, so the question works with the page chip off', () => {
    const starters = startersFor({ route: '/dashboards/dash_abc123def456?time=7d' })
    expect(starters[0]?.title).toBe('Explain this dashboard')
    expect(starters[0]?.prompt).toContain('dash_abc123def456')
    expect(starters[1]?.prompt).toContain('dash_abc123def456')
    expect(starters[0]?.prompt).not.toContain('?')
  })

  it('skips the dashboard starters on a demo dashboard, which the server cannot read', () => {
    expect(startersFor({ route: '/dashboards/dash_demo00000001?demo=true' })).toEqual(GENERAL_STARTERS.slice(0, 4))
  })

  it('shows no title twice', () => {
    for (const route of [
      '/dashboards',
      '/dashboards/dash_abc123def456',
      '/session/s1',
      '/sessions',
      '/search?q=x',
      '/query/cost',
    ]) {
      const titles = startersFor({ route }).map((starter) => starter.title)
      expect(new Set(titles).size).toBe(titles.length)
    }
  })
})
