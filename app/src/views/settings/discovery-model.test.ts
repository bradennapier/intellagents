import { describe, expect, it } from 'vitest'
import { IngestMode, type ProjectItem } from '../../../shared/contract'
import type { DiscoveredProject } from '../../../shared/discovery'
import { discoveryRows, emptyProjectItem, ingestChoice, ingestedCount } from './discovery-model'

const found = (project: string, ingest: IngestMode, hidden = false): DiscoveredProject => ({
  project,
  alias: '',
  hidden,
  ingest,
  harnesses: [{ harness: 'claude-code', files: 2 }],
  hosts: [{ host: 'laptop', folders: 1 }],
  repo: '',
  last_ts: '2026-11-01T00:00:00.000Z',
  bytes: 10,
  files: 2,
})
const stored = (project: string): ProjectItem => ({
  ...emptyProjectItem(project, { ticket_prefixes: [], ticket_url: '' }),
  sessions: 3,
})

describe('the discovery list', () => {
  it('adds the stored projects that no scan found, and keeps hidden projects apart', () => {
    const answer = {
      canChange: true,
      ingestAll: false,
      scans: [],
      projects: [found('storefront', IngestMode.On), found('lab', IngestMode.Inherit, true)],
    }
    const list = {
      defaults: { ticket_prefixes: [], ticket_url: '' },
      projects: [stored('storefront'), stored('old-cli'), stored('*')],
    }
    const rows = discoveryRows(answer, list)
    expect(rows.shown.map((row) => [row.item.project, row.stored?.sessions])).toEqual([
      ['storefront', 3],
      ['old-cli', 3],
    ])
    expect(rows.hidden.map((row) => row.item.project)).toEqual(['lab'])
    expect(ingestedCount(answer)).toBe(1)
    expect(ingestedCount({ ...answer, ingestAll: true })).toBe(1)
  })

  it('stores inherit when a switch matches "Ingest all"', () => {
    expect(ingestChoice(true, false)).toBe(IngestMode.On)
    expect(ingestChoice(false, true)).toBe(IngestMode.Off)
    expect(ingestChoice(true, true)).toBe(IngestMode.Inherit)
    expect(ingestChoice(false, false)).toBe(IngestMode.Inherit)
  })
})
