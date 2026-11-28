import { describe, expect, it } from 'vitest'
import { NO_PROJECT_VALUE } from '../../data/format'
import { Dimension } from '../../data/metrics'
import {
  effectiveFilters,
  FilterOrigin,
  type FilterPatch,
  FilterRange,
  type GlobalFilters,
  pickFilters,
} from '../filters'
import {
  ExplainSection,
  freshOf,
  groupPrompts,
  NO_PROMPT,
  promptQuery,
  rankTrees,
  sectionRows,
  sliceFilter,
} from './explain-model'

const tree = (key: string, label: string, input: number, cacheWrite: number, output: number, cacheRead = 0) => ({
  section: ExplainSection.Session,
  key,
  label,
  input_tokens: input,
  cache_write_tokens: cacheWrite,
  output_tokens: output,
  cache_read_tokens: cacheRead,
})

describe('explain-model', () => {
  const rows = [
    tree('a', 'fix the build', 10, 0, 5, 100),
    tree('b', 'fix the build', 1, 1, 1, 50),
    tree('c', '', 500, 0, 0),
    { section: ExplainSection.Tool, key: 'Bash', label: 'Bash', calls: 4, sessions: 2 },
  ]

  it('counts fresh tokens without cache reads', () => {
    expect(freshOf(rows[0] ?? {})).toBe(15)
  })

  it('ranks the trees by fresh tokens and leaves the other sections out', () => {
    expect(rankTrees(rows).map((row) => row.key)).toEqual(['c', 'a', 'b'])
    expect(sectionRows(rows, ExplainSection.Tool)).toHaveLength(1)
  })

  it('groups first prompts: most trees first, then most fresh tokens', () => {
    expect(groupPrompts(rankTrees(rows))).toEqual([
      { text: 'fix the build', trees: 2, fresh: 18, cacheReads: 150 },
      { text: NO_PROMPT, trees: 1, fresh: 500, cacheReads: 0 },
    ])
  })

  it('cuts a prompt to one line of 90 characters, and searches without the ellipsis', () => {
    const long = `${'word '.repeat(30)}end`
    const [group] = groupPrompts([tree('x', long, 1, 0, 0)])
    expect(group?.text).toHaveLength(90)
    expect(group?.text.endsWith('…')).toBe(true)
    expect(promptQuery(group?.text ?? '')).toHaveLength(60)
    expect(promptQuery('short…')).toBe('short')
  })
})

describe('sliceFilter', () => {
  const none: GlobalFilters = {}
  const day = (from: string, to: string): FilterPatch => ({ range: FilterRange.Custom, from, to })

  it('sets the project, and the empty project to sessions without a project', () => {
    expect(sliceFilter({ dim: Dimension.Project, value: 'storefront' }, none)).toEqual({ project: 'storefront' })
    expect(sliceFilter({ dim: Dimension.Project, value: '' }, none)).toEqual({ project: NO_PROJECT_VALUE })
  })

  it.each([Dimension.Model, Dimension.Harness, Dimension.Host, Dimension.Client, Dimension.Ticket])(
    'sets the key of the same name for %s, and nothing for the empty value',
    (dim) => {
      expect(sliceFilter({ dim, value: 'x-1' }, none)).toEqual({ [dim]: 'x-1' })
      expect(sliceFilter({ dim, value: '' }, none)).toBeNull()
    },
  )

  it('sets automated, removes the origin key for interactive, and drops an unknown origin', () => {
    expect(sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.Automated }, none)).toEqual({
      origin: FilterOrigin.Automated,
    })
    expect(
      sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.Interactive }, { origin: FilterOrigin.Automated }),
    ).toStrictEqual({ origin: undefined })
    expect(
      sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.Interactive }, { origin: FilterOrigin.All }),
    ).toStrictEqual({ origin: undefined })
    expect(sliceFilter({ dim: Dimension.Origin, value: 'robot' }, none)).toBeNull()
    expect(sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.All }, none)).toBeNull()
    expect(sliceFilter({ dim: Dimension.Origin, value: '' }, none)).toBeNull()
  })

  it('makes a day a custom range from local midnight to the next midnight', () => {
    expect(sliceFilter({ dim: Dimension.Day, value: '2026-11-11' }, none)).toEqual(
      day('2026-11-11T00:00', '2026-11-12T00:00'),
    )
    expect(sliceFilter({ dim: Dimension.Day, value: '2026-12-31' }, none)).toEqual(
      day('2026-12-31T00:00', '2027-01-01T00:00'),
    )
  })

  it('makes a week a custom range from its Monday to the Monday 7 days later', () => {
    expect(sliceFilter({ dim: Dimension.Week, value: '2026-11-23' }, none)).toEqual(
      day('2026-11-23T00:00', '2026-11-30T00:00'),
    )
  })

  it('keeps the dates of the New York clock change (2026-11-01)', () => {
    expect(sliceFilter({ dim: Dimension.Day, value: '2026-11-01' }, none)).toEqual(
      day('2026-11-01T00:00', '2026-11-02T00:00'),
    )
    expect(sliceFilter({ dim: Dimension.Week, value: '2026-10-26' }, none)).toEqual(
      day('2026-10-26T00:00', '2026-11-02T00:00'),
    )
  })

  it.each([Dimension.Day, Dimension.Week])('drops a %s value that is not a real date', (dim) => {
    for (const value of ['', '2026-13-01', 'None', '2026-02-30', '2026-11-1', '2026-11-11T00:00'])
      expect(sliceFilter({ dim, value }, none)).toBeNull()
  })

  it.each([
    Dimension.Tool,
    Dimension.Program,
    Dimension.AgentType,
    Dimension.GitBranch,
    Dimension.Worktree,
    Dimension.Repo,
    Dimension.Automation,
  ])('gives no filter for %s', (dim) => {
    expect(sliceFilter({ dim, value: 'x-1' }, none)).toBeNull()
  })

  it('gives no filter when the current filters already hold the patch', () => {
    expect(sliceFilter({ dim: Dimension.Project, value: 'storefront' }, { project: 'storefront' })).toBeNull()
    expect(sliceFilter({ dim: Dimension.Project, value: '' }, { project: NO_PROJECT_VALUE })).toBeNull()
    expect(sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.Interactive }, none)).toBeNull()
    expect(
      sliceFilter({ dim: Dimension.Origin, value: FilterOrigin.Interactive }, { origin: FilterOrigin.Interactive }),
    ).toBeNull()
    const range = { range: FilterRange.Custom, from: '2026-11-11T00:00', to: '2026-11-12T00:00' }
    expect(sliceFilter({ dim: Dimension.Day, value: '2026-11-11' }, range)).toBeNull()
    expect(sliceFilter({ dim: Dimension.Day, value: '2026-11-11' }, { ...range, to: '2026-11-13T00:00' })).toEqual(
      day('2026-11-11T00:00', '2026-11-12T00:00'),
    )
    expect(sliceFilter({ dim: Dimension.Model, value: 'opus' }, { project: 'storefront', model: 'sonnet' })).toEqual({
      model: 'opus',
    })
  })

  it('gives 25 hours for the New York day of the clock change, and 169 for its week', () => {
    /**
     * - `app/vitest.config.ts` sets no `TZ`. Node applies a new `TZ` at once in the main thread of a process, and the default pool (forks) runs this file in a child process.
     * - A worker thread (`--pool=threads`) ignores the new `TZ`. The offset check then fails, so the test cannot pass in the wrong zone.
     */
    const saved = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      expect(new Date(2026, 9, 31).getTimezoneOffset()).toBe(240)
      const hours = (patch: FilterPatch | null) => {
        const window = effectiveFilters(pickFilters(patch ?? {}))
        return (Date.parse(window.to) - Date.parse(window.from)) / 3_600_000
      }
      expect(hours(sliceFilter({ dim: Dimension.Day, value: '2026-11-01' }, none))).toBe(25)
      expect(hours(sliceFilter({ dim: Dimension.Week, value: '2026-10-26' }, none))).toBe(169)
    } finally {
      if (saved === undefined) delete process.env.TZ
      else process.env.TZ = saved
    }
  })
})
