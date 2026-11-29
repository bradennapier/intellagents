import '../zod-jitless'
import '../ask/ask.css'
import './saved.css'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { useCallback, useMemo, useRef, useState } from 'react'
import { usePageTitle } from '../shell/focus'
import { scopedTransition } from '../shell/motion'
import { createHttpSavedApi } from './api'
import { NotesTab } from './components/NotesTab'
import { SavedTabs, TAB_LABEL, tabId } from './components/SavedTabs'
import { TagsTab } from './components/TagsTab'
import { createDemoSavedApi } from './demo'
import { SavedTab } from './search'
import { LoadStatus, useLoad } from './useLoad'

const savedRoute = getRouteApi('/saved')

/**
 * The Saved page at `/saved`: the notes and tags that the Ask agent wrote back to ClickHouse, in two tabs.
 *
 * <agent>
 * - `?demo=1` swaps the HTTP API for fixtures (`demo.ts`). Everything else runs the same code, and the page makes no API call.
 * - The page only reads. The server has no DELETE route for notes, tags or panels yet (`app/server/rest.ts`); add the delete buttons when it does. A delete there sets `deleted = 1`.
 * - The two lists load at mount for the tab counts. Tag sessions load when the Tags tab opens (last-use column) or with `?tag=`.
 * - Dashboards have their own page (`views/dashboards/DashboardsPage.tsx`). `/saved?tab=dashboards` redirects there (`router.tsx`).
 * - The page ignores the global filters: `ignoresFilters` in `shell/nav.ts` lists `/saved`, so the top bar says so.
 * - The document title names the tab ("Saved: Tags"). The Ask page chip reads it.
 * - The Tags tab owns its search text after mount and writes it back as `?tq=` with `replace`, so each key press adds no history entry.
 * </agent>
 * @see the ask-agent spec, milestone M4 (not published, see `docs/specs/README.md`)
 */
export function SavedPage() {
  const search = savedRoute.useSearch()
  const navigate = useNavigate({ from: '/saved' })
  const demo = search.demo === true
  const tab = search.tab ?? SavedTab.Notes
  const api = useMemo(() => (demo ? createDemoSavedApi() : createHttpSavedApi()), [demo])
  const stage = useRef<HTMLDivElement>(null)
  const tabChange = useRef(0)

  const [notes, retryNotes] = useLoad(useCallback(() => api.listNotes(), [api]))
  const [tags, retryTags] = useLoad(useCallback(() => api.listTags(), [api]))
  const needSessions = search.tag !== undefined || tab === SavedTab.Tags
  const [sessionsWanted, setSessionsWanted] = useState(needSessions)
  if (needSessions && !sessionsWanted) setSessionsWanted(true)
  const [sessions, retrySessions] = useLoad(
    useCallback(() => api.listTagSessions(), [api]),
    sessionsWanted,
  )

  const selectTab = (next: SavedTab) => {
    const intent = ++tabChange.current
    if (next === tab) return
    scopedTransition(stage.current, () => {
      if (tabChange.current !== intent || !stage.current?.isConnected) return
      return navigate({
        search: ({ tab: _tab, ...rest }) => (next === SavedTab.Notes ? rest : { ...rest, tab: next }),
        resetScroll: false,
        viewTransition: false,
      })
    })
  }
  const toggleTag = (tag: string) =>
    void navigate({
      search: ({ tag: open, ...rest }) => (open === tag ? rest : { ...rest, tag }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })

  const changeTagQuery = (tq: string) =>
    void navigate({
      search: ({ tq: _tq, ...rest }) => (tq.length === 0 ? rest : { ...rest, tq }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    })

  usePageTitle(`Saved: ${TAB_LABEL[tab]}`)

  const counts = {
    ...(notes.status === LoadStatus.Ready ? { [SavedTab.Notes]: notes.data.length } : {}),
    ...(tags.status === LoadStatus.Ready ? { [SavedTab.Tags]: tags.data.length } : {}),
  }

  return (
    <div className="ask-shell saved-shell text-foreground">
      <div className="flex flex-col px-4 sm:px-6">
        <header className="flex flex-col gap-3 pt-6">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-semibold">Saved</h1>
            {demo ? <span className="rounded-sm border px-1 text-xs text-muted-foreground">Demo data</span> : null}
            <p className="text-md text-muted-foreground">Notes and tags that Ask saved.</p>
          </div>
          <div className="border-b">
            <SavedTabs value={tab} counts={counts} onSelect={selectTab} />
          </div>
        </header>
        <div ref={stage} className="saved-stage pt-4 pb-16">
          <div key={tab} role="tabpanel" aria-labelledby={tabId(tab)} data-tab={tab} className="saved-tabpanel">
            {tab === SavedTab.Notes ? (
              <NotesTab notes={notes} demo={demo} onRetry={retryNotes} />
            ) : (
              <TagsTab
                tags={tags}
                sessions={sessions}
                openTag={search.tag}
                query={search.tq ?? ''}
                demo={demo}
                onToggle={toggleTag}
                onQueryChange={changeTagQuery}
                onRetryTags={retryTags}
                onRetrySessions={retrySessions}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
