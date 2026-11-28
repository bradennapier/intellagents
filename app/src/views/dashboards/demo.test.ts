import { describe, expect, it } from 'vitest'
import { isConflict } from './api'
import { createDemoDashboardsApi } from './demo'

const COST_WATCH = 'dash_democostwatc'

describe('the demo dashboards API', () => {
  it('refuses a save on an older version with a 409, and saves on top of the newest version', async () => {
    const api = createDemoDashboardsApi()
    const first = await api.get(COST_WATCH)
    const other = await api.save(COST_WATCH, {
      spec: { ...first.spec, description: 'Another tab.' },
      scope: first.scope,
      baseVersion: first.version,
    })
    expect(other.version).toBe(first.version + 1)
    const stale = api.save(COST_WATCH, {
      spec: { ...first.spec, title: 'My draft' },
      scope: first.scope,
      baseVersion: first.version,
    })
    await expect(stale).rejects.toSatisfy(isConflict)
    const rebased = await api.save(COST_WATCH, {
      spec: { ...first.spec, title: 'My draft' },
      scope: first.scope,
      baseVersion: other.version,
    })
    expect(rebased).toMatchObject({ version: other.version + 1, spec: { title: 'My draft' } })
  })

  it('lists a deleted dashboard of the reader with the version that brings it back, and drops it from the pins', async () => {
    const api = createDemoDashboardsApi()
    const deleted = await api.remove(COST_WATCH, 1)
    expect(deleted).toMatchObject({ version: 2, deleted: true })
    const list = await api.list()
    expect(list.dashboards.map((item) => item.dashboardId)).not.toContain(COST_WATCH)
    expect(list.deleted).toEqual([expect.objectContaining({ dashboardId: COST_WATCH, version: 2, restoreVersion: 1 })])
    expect(await api.pins()).toEqual([])
    const back = await api.restore(COST_WATCH, 1, 2)
    expect(back).toMatchObject({ version: 3, deleted: false })
    expect((await api.list()).deleted).toEqual([])
  })
})
