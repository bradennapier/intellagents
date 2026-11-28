import { describe, expect, it } from 'vitest'
import { SavedTab, validateSavedSearch } from './search'

describe('Saved search params', () => {
  it('drops the old Dashboards tab and keeps the dashboard ID for the redirect to the Dashboards page', () => {
    const dashboard = '80bd1251-78c7-43dc-9699-c78d8c410f8c'
    expect(validateSavedSearch({ tab: SavedTab.Dashboards, dashboard, demo: 1 })).toEqual({ dashboard, demo: true })
    expect(validateSavedSearch({ tab: SavedTab.Tags, tag: 'bug fix' })).toEqual({ tab: SavedTab.Tags, tag: 'bug fix' })
  })
})
