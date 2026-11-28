import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LinkView, linkOutputSchema, SavedTab, ToolName } from '../shared/contract'
import { ThreadScope } from '../shared/threads'
import { validateAskSearch } from '../src/ask/search'
import { validateGallerySearch } from '../src/gallery/search'
import { validateSavedSearch } from '../src/saved/search'
import { FILTER_KEYS, FilterOrigin, FilterRange } from '../src/shell/filters'
import { rootSearchSchema } from '../src/shell/root-search'
import { homeSearchSchema } from '../src/views/home/search'
import { SearchKind, searchSearchSchema } from '../src/views/search/search'
import { sessionSearchSchema } from '../src/views/session/search'
import { sessionsSearchSchema } from '../src/views/sessions/search'
import {
  buildLink,
  CURRENT_LINK_STYLE,
  EXPLORER_ORIGIN,
  LINK_FILTER_KEYS,
  LinkStyle,
  linkInputSchema,
  linkTo,
  resolvedLinkTo,
  type LinkFilters,
  type LinkTarget,
} from './links'
import { systemPrompt } from './prompt'
import { createTools } from './tools'
import { Models, FakeDatabase, result, TestId } from './test-support'

const SESSION = '3b64d766-1f2e-4a5b-9c7d-0e1f2a3b4c5d'
const FILTERS = { project: 'storefront', origin: '', model: '   ', range: '7d' }
const execution = { toolCallId: 'call-1', messages: [], context: {} }

describe(buildLink.name, () => {
  it('keeps the filter keys of the old explorer in the same order', () => {
    const source = readFileSync(new URL('../../explorer/public/core.js', import.meta.url), 'utf8')
    const match = /export const FILTER_KEYS = \[([^\]]*)\]/.exec(source)
    expect(match).not.toBeNull()
    const keys = [...(match?.[1] ?? '').matchAll(/'([^']+)'/g)].map((found) => found[1])
    expect(keys).toEqual(LINK_FILTER_KEYS)
  })

  it('uses the unified style on the live server since the U5 cut-over', () => {
    expect(CURRENT_LINK_STYLE).toBe(LinkStyle.Unified)
  })

  it('uses the same filter keys as the app', () => {
    expect(LINK_FILTER_KEYS).toEqual([...FILTER_KEYS])
  })

  describe(LinkStyle.Classic, () => {
    const link = (target: Parameters<typeof buildLink>[0]) => buildLink(target, LinkStyle.Classic)

    it('links a session at a part with find text and the non-empty filters', () => {
      expect(
        link({ view: LinkView.Session, sessionId: SESSION, partUid: 'p-1', find: 'tool error', filters: FILTERS }),
      ).toBe(`${EXPLORER_ORIGIN}/#/session/${SESSION}?range=7d&project=storefront&part=p-1&q=tool+error`)
    })
    it('encodes the session id and every param value', () => {
      expect(link({ view: LinkView.Session, sessionId: 'a/b c?(1)', filters: { project: 'x&y=z#' } })).toBe(
        `${EXPLORER_ORIGIN}/#/session/a%2Fb%20c%3F%281%29?project=x%26y%3Dz%23`,
      )
    })
    it('links the other old views', () => {
      expect(link({ view: LinkView.Overview })).toBe(`${EXPLORER_ORIGIN}/#/`)
      expect(link({ view: LinkView.Overview, filters: { host: 'box' } })).toBe(`${EXPLORER_ORIGIN}/#/?host=box`)
      expect(link({ view: LinkView.Sessions, q: 'gateway', filters: { harness: 'codex', ticket: 'SHOP-1' } })).toBe(
        `${EXPLORER_ORIGIN}/#/sessions?harness=codex&ticket=SHOP-1&q=gateway`,
      )
      expect(link({ view: LinkView.Search, q: 'rate limit', kind: 'tool_result' })).toBe(
        `${EXPLORER_ORIGIN}/#/search?q=rate+limit&kind=tool_result`,
      )
      expect(link({ view: LinkView.Compare, metric: 'cost', dim: 'model', split: 'harness' })).toBe(
        `${EXPLORER_ORIGIN}/#/compare?metric=cost&dim=model&split=harness`,
      )
      expect(link({ view: LinkView.Query, queryName: 'top tools', filters: { pr: 'o/r#12' } })).toBe(
        `${EXPLORER_ORIGIN}/#/query/top%20tools?pr=o%2Fr%2312`,
      )
    })
    it('links Ask, Saved and Charts under /app/ without the global filters', () => {
      expect(link({ view: LinkView.Ask, threadId: 't 1', filters: FILTERS })).toBe(
        `${EXPLORER_ORIGIN}/app/ask?thread=t+1`,
      )
      expect(link({ view: LinkView.Saved, tab: SavedTab.Tags, tag: 'bug fix' })).toBe(
        `${EXPLORER_ORIGIN}/app/saved?tab=tags&tag=bug+fix`,
      )
      expect(link({ view: LinkView.Saved })).toBe(`${EXPLORER_ORIGIN}/app/saved`)
      expect(link({ view: LinkView.Charts, filters: FILTERS })).toBe(`${EXPLORER_ORIGIN}/app/`)
    })
    it('refuses a session without an id and a query without a name', () => {
      expect(() => link({ view: LinkView.Session, sessionId: '  ' })).toThrow('needs sessionId')
      expect(() => link({ view: LinkView.Query })).toThrow('needs queryName')
    })
  })

  describe(LinkStyle.Unified, () => {
    const link = (target: Parameters<typeof buildLink>[0]) => buildLink(target, LinkStyle.Unified)

    it('links the new routes with the non-empty filters', () => {
      expect(
        link({ view: LinkView.Session, sessionId: SESSION, partUid: 'p-1', find: 'tool error', filters: FILTERS }),
      ).toBe(`${EXPLORER_ORIGIN}/session/${SESSION}?range=7d&project=storefront&part=p-1&q=tool+error`)
      expect(link({ view: LinkView.Session, sessionId: 'a/b' })).toBe(`${EXPLORER_ORIGIN}/session/a%2Fb`)
      expect(link({ view: LinkView.Overview, filters: { project: 'storefront' } })).toBe(
        `${EXPLORER_ORIGIN}/?project=storefront`,
      )
      expect(link({ view: LinkView.Sessions, filters: { origin: 'all' } })).toBe(
        `${EXPLORER_ORIGIN}/sessions?origin=all`,
      )
      expect(link({ view: LinkView.Search, q: 'a&b' })).toBe(`${EXPLORER_ORIGIN}/search?q=a%26b`)
      expect(link({ view: LinkView.Ask, threadId: 'abc', filters: FILTERS })).toBe(`${EXPLORER_ORIGIN}/ask?thread=abc`)
      expect(link({ view: LinkView.Saved, tab: SavedTab.Dashboards })).toBe(`${EXPLORER_ORIGIN}/saved?tab=dashboards`)
      expect(link({ view: LinkView.Charts, filters: { model: 'opus' } })).toBe(`${EXPLORER_ORIGIN}/charts?model=opus`)
    })
    it('keeps compare and query on the classic explorer under /classic/', () => {
      expect(link({ view: LinkView.Compare, metric: 'cost', filters: { project: 'p' } })).toBe(
        `${EXPLORER_ORIGIN}/classic/#/compare?project=p&metric=cost`,
      )
      expect(link({ view: LinkView.Query, queryName: 'tools' })).toBe(`${EXPLORER_ORIGIN}/classic/#/query/tools`)
    })
  })
})

describe('unified links and the app routes', () => {
  /** One non-empty, valid value for every global filter. */
  const EVERY_FILTER: LinkFilters = {
    range: FilterRange.Custom,
    from: '2026-11-01',
    to: '2026-11-15',
    origin: FilterOrigin.Automated,
    project: 'storefront',
    host: 'box',
    harness: 'codex',
    client: 'cli',
    model: 'opus',
    ticket: 'SHOP-1',
    pr: 'o/r#12',
  }
  type Read = (raw: Record<string, unknown>) => object
  /** Each in-app view: its route path and the validator of its own params (`src/router.tsx`). The root route reads the filters. */
  const ROUTES: ReadonlyArray<{ target: LinkTarget; path: RegExp; read: Read }> = [
    { target: { view: LinkView.Overview }, path: /^\/$/, read: (raw) => homeSearchSchema.parse(raw) },
    {
      target: { view: LinkView.Sessions, q: 'gateway' },
      path: /^\/sessions$/,
      read: (raw) => sessionsSearchSchema.parse(raw),
    },
    {
      target: { view: LinkView.Session, sessionId: SESSION, partUid: 'p-1', find: 'tool error' },
      path: /^\/session\/[^/]+$/,
      read: (raw) => sessionSearchSchema.parse(raw),
    },
    {
      target: { view: LinkView.Search, q: 'rate limit', kind: SearchKind.ToolInput },
      path: /^\/search$/,
      read: (raw) => searchSearchSchema.parse(raw),
    },
    {
      target: { view: LinkView.Charts },
      path: /^\/charts$/,
      read: (raw) => validateGallerySearch(raw as Parameters<typeof validateGallerySearch>[0]),
    },
    { target: { view: LinkView.Ask, threadId: 't-1' }, path: /^\/ask$/, read: validateAskSearch },
    {
      target: { view: LinkView.Saved, tab: SavedTab.Tags, tag: 'bug fix' },
      path: /^\/saved$/,
      read: validateSavedSearch,
    },
  ]

  it.each(ROUTES)(
    'a $target.view link writes only params that its route reads, with the same values',
    ({ target, path, read }) => {
      const url = new URL(buildLink({ ...target, filters: EVERY_FILTER }, LinkStyle.Unified))
      expect(url.origin).toBe(EXPLORER_ORIGIN)
      expect(url.pathname).toMatch(path)
      const params = Object.fromEntries(url.searchParams)
      const parsed: Record<string, unknown> = { ...rootSearchSchema.parse(params), ...read(params) }
      expect(Object.keys(params).length).toBeGreaterThan(0)
      for (const [key, value] of Object.entries(params)) expect(parsed[key], `param ${key}`).toBe(value)
    },
  )

  it('checks every view that the app serves; compare and query stay on /classic/', () => {
    const inApp = new Set(ROUTES.map(({ target }) => target.view))
    for (const view of Object.values(LinkView))
      expect(inApp.has(view) || view === LinkView.Compare || view === LinkView.Query, view).toBe(true)
  })
})

describe(linkTo.name, () => {
  it('returns a Markdown link with a default or an escaped label', () => {
    expect(linkTo({ view: LinkView.Session, sessionId: SESSION }, LinkStyle.Classic)).toEqual({
      url: `${EXPLORER_ORIGIN}/#/session/${SESSION}`,
      label: 'Untitled session',
      markdown: `[Untitled session](${EXPLORER_ORIGIN}/#/session/${SESSION})`,
    })
    expect(linkTo({ view: LinkView.Search, q: 'oom' }, LinkStyle.Classic).label).toBe('Search: oom')
    expect(
      linkTo({ view: LinkView.Session, sessionId: SESSION, label: 'Fix [auth]\n flow' }, LinkStyle.Classic).markdown,
    ).toBe(`[Fix \\[auth\\] flow](${EXPLORER_ORIGIN}/#/session/${SESSION})`)
  })
  it('rejects unknown views and saved tabs in the tool input', () => {
    expect(linkInputSchema.safeParse({ view: 'trends' }).success).toBe(false)
    expect(linkInputSchema.safeParse({ view: LinkView.Saved, tab: 'archive' }).success).toBe(false)
  })
})

describe(ToolName.LinkTo, () => {
  it('reads the destination title and preserves its navigation parameters', async () => {
    const db = new FakeDatabase()
    db.queryResult = result([
      { session_id: SESSION, title: 'Fix the retry limit', title_source: 'ai', harness: 'codex' },
    ])
    const { tools } = createTools(db.store, { threadId: TestId.Thread, model: Models[0].id })
    const tool = tools.find((tool) => tool.name === ToolName.LinkTo)
    const output = await tool?.execute?.(
      { view: LinkView.Session, sessionId: SESSION, partUid: 'p-1', filters: { project: 'storefront' } },
      execution,
    )
    expect(linkOutputSchema.parse(output).url).toBe(
      `${EXPLORER_ORIGIN}/session/${SESSION}?project=storefront&part=p-1`,
    )
    expect(linkOutputSchema.parse(output).label).toBe('Fix the retry limit')
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM idb.sessions'),
      expect.objectContaining({ params: { ids: SESSION } }),
    )
    expect(db.command).not.toHaveBeenCalled()
    expect(db.insert).not.toHaveBeenCalled()
    expect(tool?.needsApproval).toBeFalsy()
  })
  it('uses a node title before a supplied label and escapes it inside a Markdown table', async () => {
    const db = new FakeDatabase()
    db.queryResult = result([
      { session_id: 'node-1', title: 'Review [auth] | retries', title_source: 'ai', harness: 'claude-code' },
    ])
    const output = await resolvedLinkTo(
      { view: LinkView.Session, sessionId: SESSION, nodeId: 'node-1', partUid: 'p-1', label: 'Session 3b64d766' },
      db.store.clients.reader,
    )
    expect(output.url).toBe(`${EXPLORER_ORIGIN}/session/${SESSION}?node=node-1&part=p-1`)
    expect(output.markdown).toBe(`[Review \\[auth\\] \\| retries](${output.url})`)
  })
  it('names a subagent from its description and root title', async () => {
    const db = new FakeDatabase()
    db.queryResult = result([
      {
        session_id: 'node-1',
        root_session_id: SESSION,
        title_source: '',
        agent_description: 'Check the tests',
        root_title: 'Fix authentication',
        root_title_source: 't3-code',
      },
    ])
    expect((await resolvedLinkTo({ view: LinkView.Session, sessionId: 'node-1' }, db.store.clients.reader)).label).toBe(
      'Check the tests in “Fix authentication”',
    )
  })
  it('uses a known title or an untitled name when the session read fails', async () => {
    const db = new FakeDatabase()
    db.query.mockRejectedValue(new Error('Unavailable'))
    expect(
      (
        await resolvedLinkTo(
          { view: LinkView.Session, sessionId: SESSION, label: 'Investigate retries' },
          db.store.clients.reader,
        )
      ).label,
    ).toBe('Investigate retries')
    expect(
      (
        await resolvedLinkTo(
          { view: LinkView.Session, sessionId: SESSION, label: 'Session 3b64d766' },
          db.store.clients.reader,
        )
      ).label,
    ).toBe('Untitled session')
    const controller = new AbortController()
    controller.abort(new Error('Cancelled'))
    await expect(
      resolvedLinkTo({ view: LinkView.Session, sessionId: SESSION }, db.store.clients.reader, controller.signal),
    ).rejects.toThrow('Cancelled')
  })
  it('reads an Ask thread title and names saved destinations', async () => {
    const db = new FakeDatabase()
    db.results.set(
      'FROM ai.threads',
      result([{ title: 'Weekly session review', owner: '', scope: ThreadScope.Shared }]),
    )
    expect(
      (await resolvedLinkTo({ view: LinkView.Ask, threadId: 'thread-2', label: 'thread-2' }, db.store.clients.reader))
        .label,
    ).toBe('Weekly session review')
    expect(linkTo({ view: LinkView.Saved, tab: SavedTab.Dashboards }).label).toBe('Saved dashboards')
    expect(linkTo({ view: LinkView.Saved, tag: 'retry errors' }).label).toBe('Tag: retry errors')
    expect(linkTo({ view: LinkView.Ask, threadId: 'thread-2', label: 'thread-2' }).label).toBe('Untitled thread')
  })
  it('never shows the title of a private Ask thread of another account', async () => {
    const db = new FakeDatabase()
    db.results.set(
      'FROM ai.threads',
      result([{ title: 'Private plan', owner: 'account-a', scope: ThreadScope.Private }]),
    )
    expect(
      (
        await resolvedLinkTo(
          { view: LinkView.Ask, threadId: 'thread-2', label: 'thread-2' },
          db.store.clients.reader,
          undefined,
          'account-b',
        )
      ).label,
    ).toBe('Untitled thread')
    expect(
      (
        await resolvedLinkTo(
          { view: LinkView.Ask, threadId: 'thread-2', label: 'thread-2' },
          db.store.clients.reader,
          undefined,
          'account-a',
        )
      ).label,
    ).toBe('Private plan')
  })
  it('is required by the Links section of the system prompt', () => {
    expect(systemPrompt).toContain('Links:')
    expect(systemPrompt).toContain(`call ${ToolName.LinkTo}`)
    expect(systemPrompt).toContain('Never write an explorer URL by hand.')
  })
})
