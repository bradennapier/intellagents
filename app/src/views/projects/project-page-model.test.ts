import { describe, expect, it } from 'vitest'
import { ProjectKey, type ProjectList } from '../../../shared/contract'
import type { QueryInfo } from '../../data/catalog'
import { projectForParam, projectParam } from '../../data/project-links'
import { ALL_TIME_FROM, projectPageParams, projectTotals } from './project-page-model'

const query = (names: string[], group = false): QueryInfo => ({
  name: 'q',
  title: 'q',
  description: '',
  params: names.map((name) => ({ name, type: 'String', label: null, default: null, filter: true })),
  group: group ? { options: ['project', 'host'], default: 'host' } : null,
  split: null,
  sort: null,
  metric: null,
  paged: 0,
  hidden: false,
  error: null,
})

const NOW = new Date('2026-12-08T21:30:00.000Z')

describe('projectPageParams', () => {
  it('sends every declared parameter with a fixed value', () => {
    const params = projectPageParams(
      query(['from', 'to', 'tz', 'origin', 'project', 'host', 'harness', 'client', 'model', 'ticket', 'pr'], true),
      'acme-shop',
      NOW,
      'Europe/Berlin',
    )
    expect(params).toEqual({
      from: ALL_TIME_FROM,
      to: '2026-12-09T00:00:00.000Z',
      tz: 'Europe/Berlin',
      origin: '',
      project: 'acme-shop',
      host: '',
      harness: '',
      client: '',
      model: '',
      ticket: '',
      pr: '',
      group: 'project',
    })
  })

  it('sends only what the query declares', () => {
    expect(projectPageParams(query(['project', 'from', 'to']), 'acme-shop', NOW, 'UTC')).toEqual({
      project: 'acme-shop',
      from: ALL_TIME_FROM,
      to: '2026-12-09T00:00:00.000Z',
    })
  })

  it('names the no-project row with the word that the SQL reads', () => {
    expect(projectPageParams(query(['project']), ProjectKey.None, NOW, 'UTC').project).toBe('(none)')
  })
})

describe('projectTotals', () => {
  it('reads the one row of the project', () => {
    expect(
      projectTotals([
        {
          sessions: '4',
          prompts: 20,
          tool_calls: 90,
          fresh_tokens: '12345',
          first_ts: '2026-11-01T08:00:00Z',
          last_ts: '2026-12-02T09:00:00Z',
        },
      ]),
    ).toEqual({
      sessions: 4,
      prompts: 20,
      toolCalls: 90,
      freshTokens: 12345,
      firstTs: '2026-11-01T08:00:00Z',
      lastTs: '2026-12-02T09:00:00Z',
    })
  })

  it('reads no row as no activity', () => {
    expect(projectTotals([])).toEqual({
      sessions: 0,
      prompts: 0,
      toolCalls: 0,
      freshTokens: 0,
      firstTs: '',
      lastTs: '',
    })
  })
})

describe('project page name', () => {
  const item = (project: string, hidden = false) =>
    ({ project, hidden, sessions: 1, last_ts: '' }) as ProjectList['projects'][number]
  const list = { projects: [item('acme-shop'), item('plan.v2'), item(''), item('secret-lab', true)] } as ProjectList

  it('finds a project by its name, also with a dot', () => {
    expect(projectForParam(list, 'plan.v2')?.project).toBe('plan.v2')
  })

  it('reads a hidden project as a project that does not exist', () => {
    expect(projectForParam(list, 'secret-lab')).toBeUndefined()
    expect(projectForParam(list, 'no-such-project')).toBeUndefined()
  })

  it('maps the no-project row both ways', () => {
    expect(projectParam(ProjectKey.None)).toBe(ProjectKey.NonePath)
    expect(projectForParam(list, ProjectKey.NonePath)?.project).toBe(ProjectKey.None)
  })
})
