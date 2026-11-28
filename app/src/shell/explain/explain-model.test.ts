import { describe, expect, it } from 'vitest'
import { ExplainSection, freshOf, groupPrompts, NO_PROMPT, promptQuery, rankTrees, sectionRows } from './explain-model'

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
