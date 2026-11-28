import { describe, expect, it } from 'vitest'
import {
  derivedTitle,
  labelIds,
  labelsById,
  placeOf,
  type SessionFacts,
  sessionTitle,
  TitleRule,
  TitleSource,
} from './session-label'

const UTC = { timeZone: 'UTC' }

const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  session_id: 'root-1',
  root_session_id: 'root-1',
  harness: 'claude-code',
  title: '',
  title_source: TitleSource.None,
  tickets: [],
  worktree: '',
  git_branch: '',
  project: '',
  agent_type: '',
  agent_description: '',
  root_title: '',
  root_title_source: TitleSource.None,
  first_ts: '2026-11-16T06:23:54.890Z',
  summary: '',
  model: '',
  ...over,
})

const subagent = (over: Partial<SessionFacts> = {}) =>
  facts({
    session_id: 'sub-1',
    root_session_id: 'root-1',
    agent_type: 'general-purpose',
    agent_description: 'Review the diff',
    ...over,
  })

describe('sessionTitle', () => {
  it('1. uses the application or AI title first, also for a subagent', () => {
    expect(
      sessionTitle(facts({ title: 'SHOP-142 Checkout Form Validation', title_source: TitleSource.T3Code }), UTC),
    ).toEqual({ title: 'SHOP-142 Checkout Form Validation', rule: TitleRule.App })
    expect(sessionTitle(subagent({ title: 'Saved by the agent', title_source: TitleSource.Ai }), UTC).rule).toBe(
      TitleRule.App,
    )
    expect(sessionTitle(facts({ title: 'From a new app', title_source: 'new-app' }), UTC).rule).toBe(TitleRule.App)
  })

  it('2. names a subagent by its description in the root title, before its own first prompt', () => {
    const sub = subagent({
      title: 'You are the reviewer for a spec.',
      title_source: TitleSource.Prompt,
      root_title: 'SHOP-153 Dark Mode Toggle',
      root_title_source: TitleSource.T3Code,
    })
    expect(sessionTitle(sub, UTC)).toEqual({
      title: 'Review the diff in “SHOP-153 Dark Mode Toggle”',
      rule: TitleRule.Subagent,
    })
  })

  it('2. builds the root part from the facts when the root has no title', () => {
    const sub = subagent({ git_branch: 'feat/tax-rates', project: 'storefront' })
    expect(sessionTitle(sub, UTC).title).toBe('Review the diff in “feat/tax-rates in storefront, Nov 16”')
  })

  it('3. uses the first useful prompt, with spaces collapsed and command markup made readable', () => {
    expect(sessionTitle(facts({ title: 'where   do we\nuse coupons?', title_source: TitleSource.Prompt }), UTC)).toEqual({
      title: 'where do we use coupons?',
      rule: TitleRule.Prompt,
    })
    expect(
      sessionTitle(
        facts({
          title: '<command-name>/review</command-name><command-args>12</command-args>',
          title_source: TitleSource.Prompt,
        }),
        UTC,
      ).title,
    ).toBe('/review 12')
    expect(
      sessionTitle(subagent({ agent_description: ' ', title: 'Task prompt', title_source: TitleSource.Prompt }), UTC)
        .rule,
    ).toBe(TitleRule.Prompt)
  })

  it('3. prefers rule 4 over a slash-command prompt when the session has a place, else keeps the command', () => {
    const command = { title: '<command-name>/plugin</command-name>', title_source: TitleSource.Prompt }
    expect(sessionTitle(facts({ ...command, git_branch: 'main', project: 'storefront' }), UTC)).toEqual({
      title: 'main in storefront, Nov 16',
      rule: TitleRule.Derived,
    })
    expect(sessionTitle(facts(command), UTC)).toEqual({ title: '/plugin', rule: TitleRule.Prompt })
  })

  it('3. also sees the rewritten command titles that the data client passes in', () => {
    const place = { git_branch: 'main', project: 'storefront' }
    expect(sessionTitle(facts({ title: '/plugin', title_source: TitleSource.Prompt, ...place }), UTC)).toEqual({
      title: 'main in storefront, Nov 16',
      rule: TitleRule.Derived,
    })
    expect(
      sessionTitle(facts({ title: '(local commands only)', title_source: TitleSource.Prompt, ...place }), UTC).rule,
    ).toBe(TitleRule.Derived)
    expect(
      sessionTitle(facts({ title: 'fix the /api route', title_source: TitleSource.Prompt, ...place }), UTC).rule,
    ).toBe(TitleRule.Prompt)
  })

  it('4. builds a title from the data when there is no title, no description and no useful prompt', () => {
    const derived = facts({
      tickets: ['SHOP-142'],
      git_branch: 'feat/SHOP-142-x',
      project: 'storefront',
      title: '<local-command-caveat>Caveat</local-command-caveat>',
      title_source: TitleSource.Prompt,
    })
    expect(sessionTitle(derived, UTC)).toEqual({
      title: 'SHOP-142 on feat/SHOP-142-x in storefront, Nov 16',
      rule: TitleRule.Derived,
    })
  })
})

describe('derivedTitle', () => {
  it('keeps at most 2 tickets and drops a project equal to the place', () => {
    expect(
      derivedTitle(facts({ tickets: ['SHOP-1', 'SHOP-2', 'SHOP-3'], worktree: 'city-search', project: 'city-search' }), UTC),
    ).toBe('SHOP-1, SHOP-2 on city-search, Nov 16')
  })

  it('says "Session" when only the project or only the date is known', () => {
    expect(derivedTitle(facts({ project: 'docs-site' }), UTC)).toBe('Session in docs-site, Nov 16')
    expect(derivedTitle(facts(), UTC)).toBe('Session started Nov 16')
    expect(derivedTitle(facts({ first_ts: '' }), UTC)).toBe('Untitled session')
  })

  it('reads a zone-less ClickHouse time as UTC', () => {
    expect(derivedTitle(facts({ first_ts: '2026-11-16 23:30:00.000' }), { timeZone: 'Asia/Tokyo' })).toBe(
      'Session started Nov 17',
    )
  })
})

describe('placeOf', () => {
  it('prefers the branch, else the last folder of a worktree path', () => {
    expect(placeOf({ git_branch: 'main', worktree: 'x' })).toBe('main')
    expect(placeOf({ git_branch: '', worktree: '/home/me/.t3/worktrees/repo/t3-abc/' })).toBe('t3-abc')
    expect(placeOf({ git_branch: '', worktree: '' })).toBe('')
  })
})

describe('labelsById', () => {
  it('maps rows by session id, marks subagents and skips rows of an unknown shape', () => {
    const labels = labelsById(
      [
        subagent({ root_title: 'Root', root_title_source: TitleSource.Prompt }),
        { nope: 1 },
        facts({ tickets: null as never }),
      ],
      UTC,
    )
    expect([...labels.keys()]).toEqual(['sub-1', 'root-1'])
    expect(labels.get('sub-1')).toMatchObject({
      rootId: 'root-1',
      subagent: { type: 'general-purpose', description: 'Review the diff' },
    })
    expect(labels.get('root-1')).toMatchObject({ rootId: 'root-1', harness: 'claude-code', tickets: [] })
    expect(labels.get('root-1')?.subagent).toBeUndefined()
  })

  it('builds a stable ids parameter', () => {
    expect(labelIds(['b', 'a', '', 'b'])).toBe('a,b')
  })
})

describe('session preview facts', () => {
  const label = (over: Partial<SessionFacts>) => labelsById([facts(over)]).get(over.session_id ?? 'root-1')
  it('shows the first useful prompt as the summary under an application title', () => {
    const result = label({
      title: 'Compare Checkout Page Designs',
      title_source: TitleSource.T3Code,
      summary: 'I would like you to compare two layouts',
      model: 'gpt-6.2-astra',
    })
    expect(result?.summary).toBe('I would like you to compare two layouts')
    expect(result?.model).toBe('gpt-6.2-astra')
  })
  it('does not repeat the prompt when the title already is that prompt', () => {
    expect(
      label({ title: 'fix the build', title_source: TitleSource.Prompt, summary: 'fix the build and run the tests' })
        ?.summary,
    ).toBeUndefined()
  })
  it('gives a subagent its task prompt as the summary and keeps its description', () => {
    const result = label({
      session_id: 'child-1',
      root_session_id: 'root-1',
      agent_type: 'Explore',
      agent_description: 'Find the routes',
      summary: 'Find every route under app/src and list its search params',
    })
    expect(result?.summary).toBe('Find every route under app/src and list its search params')
    expect(result?.subagent?.description).toBe('Find the routes')
  })
  it('leaves out a subagent summary that only repeats its description', () => {
    expect(
      label({
        session_id: 'child-2',
        root_session_id: 'root-1',
        agent_type: 'fork',
        agent_description: 'Phase 1 merge',
        summary: 'Phase 1 merge',
      })?.summary,
    ).toBeUndefined()
  })
})
