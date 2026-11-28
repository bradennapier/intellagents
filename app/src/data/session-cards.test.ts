import { describe, expect, it } from 'vitest'
import rows from './fixtures/session-cards.json'
import mdRows from './fixtures/session-cards-md.json'
import { parsePrRef } from './project-links'
import {
  AgentKind,
  parseSessionCards,
  SESSION_CARDS_MAX,
  sessionCardChunks,
  sessionCardIds,
  SnippetSource,
  StarterKind,
  TicketsSource,
} from './session-cards'

/**
 * Fixture: invented rows in the shape of `queries/session_cards.sql` output (2026-11-17) for 7fe8d8c8 (workflow runs and subagents), b5f0fd70
 * (no subagent), d606e83d (Codex, delegated), 69ba96d7 (T3 Code delegated children), a31e6869 (delegated by 69ba96d7), 87a10f7b
 * (each prompt row stored 2 times) and 98e7f89c (the same prompt sent again). Added at the end in the second fix round (2026-11-17):
 * 241fef58 (a review transcript with refused PR refs), 06d548fb (a prompt with a code fence) and 19dccea8 (skill text first).
 * Rows are only added at the end: `shell/agents/agent-line-model.test.ts` asserts the first rows.
 * <agent>These rows hold invented data in the shape of live rows. Do not copy real transcript text into a fixture. If a new row holds a secret, replace it with `REDACTED`. The test "hold no credential" below fails on the common forms.</agent>
 */
const cards = parseSessionCards(rows)
const card = (id: string) => {
  const found = [...cards.values()].find((item) => item.session_id.startsWith(id))
  if (!found) throw new Error(`no card ${id}`)
  return found
}

describe(parseSessionCards.name, () => {
  it('parses every live row', () => expect(cards.size).toBe(rows.length))

  it('gives the orchestrator models, the agent groups and the workflow runs of a large tree', () => {
    const big = card('7fe8d8c8')
    expect(big.main).toMatchObject({ harness: 'claude-code', provider: 'anthropic' })
    expect(big.main.models[0]?.model).toBe('claude-opus-5-5')
    expect(big.agents.map((group) => group.kind)).toEqual([AgentKind.WorkflowAgent, AgentKind.Subagent])
    expect(big.agents[0]).toMatchObject({ agent_type: 'workflow-subagent', nodes: 66 })
    expect(big.workflows.length).toBe(19)
    const run = big.workflows[0]
    expect(run?.run_id).toMatch(/^wf_/)
    expect(run?.models[0]?.agents).toBeGreaterThan(0)
    expect(big.workflows.map((item) => item.first_ts)).toEqual(
      [...big.workflows.map((item) => item.first_ts)].sort().reverse(),
    )
    expect(big.snippet_source).toBe(SnippetSource.Summary)
    expect(big.snippet).not.toMatch(/\*\*|`|^#/)
    expect(big.snippet).toContain('feat/SHOP-142')
    expect(big.snippet.length).toBeLessThanOrEqual(320)
    expect(big).toMatchObject({ tickets: ['SHOP-142'], tickets_source: TicketsSource.Branch, started_by: null })
    expect(big.pr_refs.length).toBeLessThanOrEqual(5)
  })

  it('names the starter of a delegated session and lists delegated children under the parent', () => {
    expect(card('a31e6869').started_by).toEqual({
      session_id: '69ba96d7-ba5c-4714-b578-16328f5b375e',
      root_session_id: '69ba96d7-ba5c-4714-b578-16328f5b375e',
      title: 'Docs Search Rebuild',
      kind: StarterKind.Delegated,
    })
    const parent = card('69ba96d7')
    expect(parent.agents.some((group) => group.kind === AgentKind.Delegated && group.harness === 'codex')).toBe(true)
    expect(parent.tickets_source).toBe(TicketsSource.Prompt)
    expect(parent.tickets.length).toBeLessThanOrEqual(3)
    expect(parent.other_pr_count).toBeGreaterThan(parent.other_pr_refs.length)
  })

  it('splits the PRs of the own repository from the PRs of other repositories (item 8)', () => {
    const big = card('7fe8d8c8')
    expect(big.repo).toBe('acme/storefront')
    expect(big.pr_refs.length).toBeGreaterThan(0)
    for (const ref of big.pr_refs) expect(ref.toLowerCase().startsWith('acme/storefront#')).toBe(true)
    for (const ref of big.other_pr_refs)
      expect(ref.toLowerCase().startsWith('acme/storefront#')).toBe(false)
    expect(big.pr_count).toBe(big.pr_refs.length)
    const noRepo = card('69ba96d7')
    expect(noRepo).toMatchObject({ repo: '', pr_refs: [], pr_count: 0 })
    expect(noRepo.other_pr_refs).toContain('searchlight/indexer#117519')
    expect(noRepo.other_pr_refs.length).toBe(10)
  })

  it('never repeats the row title in the snippet, also with duplicate prompt rows (F2)', () => {
    /** The `sessions_list.sql` titles of these sessions on 2026-11-17. */
    const titles: Readonly<Record<string, string>> = {
      '87a10f7b':
        'need you to find the worktree for 109, it seems we never ran the live e2e checkout tests it needs? https://github.com/acme/storefront/pull/109',
      '98e7f89c':
        'ugh i messed up and only shipped it so the review page is per store so i have no way of seeing all orders in review across stores - are any currently waiting on',
    }
    for (const [id, title] of Object.entries(titles)) {
      const item = card(id)
      expect(item.snippet_source).toBe(SnippetSource.Prompt)
      expect(item.snippet.toLowerCase().slice(0, 160)).not.toBe(title.toLowerCase().slice(0, 160))
    }
  })

  it('keeps a session with no subagent and a Codex session', () => {
    expect(card('b5f0fd70')).toMatchObject({ agents: [], workflows: [], tickets_source: TicketsSource.None })
    expect(card('d606e83d').main).toMatchObject({ harness: 'codex', provider: 'gateway' })
  })

  it('drops a row of another shape and defaults missing fields', () => {
    const parsed = parseSessionCards([
      { session_id: '' },
      { session_id: 'only-id', agents: 'bad', started_by: { session_id: '' } },
    ])
    expect([...parsed.keys()]).toEqual(['only-id'])
    expect(parsed.get('only-id')).toMatchObject({
      agents: [],
      workflows: [],
      tickets: [],
      pr_count: 0,
      other_pr_refs: [],
      other_pr_count: 0,
      started_by: null,
      main: { models: [] },
    })
  })
})

describe('rows of the second fix round', () => {
  it('drops PR refs that GitHub cannot have from both lists and both counts (F7)', () => {
    const review = card('241fef58')
    const all = [...review.pr_refs, ...review.other_pr_refs]
    for (const bad of ['../..#1', 'evil.example/x#1', '-/-#0']) expect(all).not.toContain(bad)
    expect(review.other_pr_count).toBe(review.other_pr_refs.length)
    for (const ref of all) expect(parsePrRef(ref), ref).toBeDefined()
  })

  it('removes code fences and backticks from a prompt snippet (F6)', () => {
    const fenced = card('06d548fb')
    expect(fenced.snippet_source).toBe(SnippetSource.Prompt)
    expect(fenced.snippet).not.toContain('`')
  })

  it('never takes skill text as the title or the snippet (item 1)', () => {
    const skill = card('19dccea8')
    expect(skill.snippet_source).toBe(SnippetSource.Prompt)
    expect(skill.snippet).not.toMatch(/^Base directory for this skill:/)
    /** The rows of this round only: the older rows keep the snippets of their round (98e7f89c starts with skill text). */
    for (const row of ['241fef58', '06d548fb', '19dccea8'].map(card))
      expect(row.snippet, row.session_id).not.toMatch(
        /^\s*(Base directory for this skill:|\[Workflow harness|\[Request interrupted)/,
      )
  })
})

/**
 * Rows with `snippet_md` (2026-11-17): 7fe8d8c8 (a summary with a list), c667907c (a prompt with a list), 06d548fb (a code fence that the
 * cut breaks) and fe76b305 (a link). A separate file: `session-cards.json` already holds 7fe8d8c8 and 06d548fb in an older form, and its rows
 * must not change (`shell/agents/agent-line-model.test.ts`).
 */
const mdCards = parseSessionCards(mdRows)
const mdCard = (id: string) => {
  const found = [...mdCards.values()].find((item) => item.session_id.startsWith(id))
  if (!found) throw new Error(`no card ${id}`)
  return found
}

describe('snippet_md', () => {
  it('keeps the Markdown source of a summary, without its session sentence', () => {
    const summary = mdCard('7fe8d8c8')
    expect(summary.snippet_source).toBe(SnippetSource.Summary)
    expect(summary.snippet_md).toMatch(/^Ran 2026-11-04/)
    expect(summary.snippet_md).toContain('\n\n')
    expect(summary.snippet_md).not.toMatch(/^Session /)
  })

  it('keeps the line breaks and marks of a list', () => {
    const list = mdCard('c667907c')
    expect(list.snippet_md).toMatch(/\n- /)
    expect(list.snippet).not.toContain('\n')
  })

  it('cuts at a space before 700 characters and leaves a cut code fence open', () => {
    const fenced = mdCard('06d548fb')
    expect(fenced.snippet_md.length).toBeLessThanOrEqual(700)
    expect(fenced.snippet_md.split('`'.repeat(3)).length - 1).toBe(1)
    expect(fenced.snippet_md).not.toMatch(/\s$/)
    expect(fenced.snippet).not.toContain('`')
  })

  it('keeps a link', () => {
    const link = mdCard('fe76b305')
    expect(link.snippet_md).toContain('](https://github.com/acme/storefront/pull/103)')
  })

  it('is empty exactly when snippet is empty, has no run of 3 line breaks and no white space at the ends', () => {
    for (const card of mdCards.values()) {
      expect(card.snippet_md === '', card.session_id).toBe(card.snippet === '')
      expect(card.snippet_md).not.toMatch(/\n\s*\n\s*\n/)
      expect(card.snippet_md).toBe(card.snippet_md.trim())
    }
  })

  it('defaults to an empty string in the older rows', () => expect(card('b5f0fd70').snippet_md).toBe(''))
})

describe(sessionCardIds.name, () => {
  it('keeps distinct ids in order and at most one page', () => {
    expect(sessionCardIds(['b', 'a', 'b', '', 'x,y'])).toBe('b,a')
    expect(sessionCardIds(Array.from({ length: SESSION_CARDS_MAX + 5 }, (_, i) => `s${i}`)).split(',')).toHaveLength(
      SESSION_CARDS_MAX,
    )
  })
})

describe('fixtures', () => {
  it('hold no credential', () => {
    const text = JSON.stringify([rows, mdRows])
    expect(text).not.toMatch(/Bearer (?!REDACTED)[A-Za-z0-9._-]{16,}/)
    expect(text).not.toMatch(/\bsk-[A-Za-z0-9_-]{20,}/)
    expect(text).not.toMatch(/\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/)
    expect(text).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/)
  })
})

describe('sessionCardChunks', () => {
  it('cuts a group of more than 100 sessions into calls of 100 ids or fewer', () => {
    const ids = Array.from({ length: SESSION_CARDS_MAX + 25 }, (_, i) => `s${i}`)
    const chunks = sessionCardChunks([ids])
    expect(chunks.map((chunk) => chunk.split(',').length)).toEqual([SESSION_CARDS_MAX, 25])
    expect(chunks.join(',')).toBe(ids.join(','))
  })

  it('gives each list its own calls, drops empty ids and ids with a comma, and counts an equal call once', () => {
    expect(sessionCardChunks([['a', 'b', 'a', ''], ['c', 'x,y'], ['a', 'b'], []])).toEqual(['a,b', 'c'])
  })
})
