/**
 * @packageDocumentation
 * The dashboard list (`/dashboards`, spec `combined-explorer` WS5): search and filters, one card per dashboard with its pin and menu, a new dashboard, and the older panel groups.
 * - Every filter is a search param (`search.ts`), so a link keeps the list view.
 * - `?name=` opens an older name-based panel group read only, or sends the reader to the dashboard that took it over.
 * - Delete asks first (`Dialog.tsx` `deleteQuestion`, the same text as the dashboard page), then offers Undo. "Recently deleted" lists the reader's own deleted dashboards (`GET /api/ai/dashboards` `deleted`) with Restore.
 *
 * <agent>
 * - One dashboard is `DashboardPage.tsx`. The client is `api.ts` (`?demo=1` uses `demo.ts`).
 * - The older panel groups come from `ai.panels` (`GET /api/ai/dashboards` `legacyGroups`). "Move into dashboards" calls `POST /api/ai/dashboards/legacy`: each group becomes a shared dashboard with a fixed ID.
 * </agent>
 */
import '../../zod-jitless'
import '../../ask/ask.css'
import './dashboards.css'
import { useMutation, useQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import {
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  CopyIcon,
  ExternalLinkIcon,
  LayoutDashboardIcon,
  LinkIcon,
  MessageSquareTextIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from 'lucide-react'
import { type CSSProperties, useEffect, useId, useMemo, useState } from 'react'
import {
  type Dashboard,
  DashboardScope,
  type DashboardSummary,
  dashboardHref,
  WIDGET_KIND_LABEL,
  WidgetKind,
  widthOf,
} from '../../../shared/dashboard'
import { emptySpec, widgetOfPanel } from '../../../shared/dashboard-edit'
import { useExplorerAccount } from '../../data/account'
import { queryClient } from '../../data/client'
import { SavedTime } from '../../saved/components/States'
import { setDockOpen } from '../../shell/agent-context'
import { ViewHeader } from '../../shell/View'
import { countOf } from '../session/plural'
import { ActionMenu } from './ActionMenu'
import { dashboardKeys, type DashboardsApi } from './api'
import { ConfirmDialog, deleteQuestion } from './Dialog'
import { dashboardsApi, filterDashboards } from './model'
import { usePinnedDashboards, usePinToggle } from './pins'
import { DashboardSort, type DashboardsSearch, OwnerFilter } from './search'
import { WidgetCard } from './WidgetCard'

const route = getRouteApi('/dashboards')

/**
 * The plural of each widget kind name. "Time series" is its own plural.
 */
const KIND_PLURAL: Readonly<Record<WidgetKind, string>> = {
  [WidgetKind.Number]: 'key numbers',
  [WidgetKind.TimeSeries]: 'time series',
  [WidgetKind.Bar]: 'bar charts',
  [WidgetKind.Chart]: 'other charts',
  [WidgetKind.Table]: 'tables',
  [WidgetKind.Note]: 'notes',
}

/**
 * "2 key numbers, 1 time series": the widget kinds of a dashboard with their counts, most first.
 */
function kindsText(kinds: DashboardSummary['kinds']): string {
  return Object.entries(kinds)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([kind, count]) =>
      countOf(count ?? 0, WIDGET_KIND_LABEL[kind as WidgetKind].toLowerCase(), KIND_PLURAL[kind as WidgetKind]),
    )
    .join(', ')
}

/**
 * The button that opens Ask: Ask can build and change every dashboard the reader can see.
 */
function AskButton({ children }: { children: string }) {
  return (
    <button type="button" className="text-button dash-ask" onClick={() => setDockOpen(true)}>
      <MessageSquareTextIcon aria-hidden />
      {children}
    </button>
  )
}

/**
 * One dashboard card: a link that fills the card, its facts, its pin and its menu.
 */
function DashboardCard({
  item,
  index,
  demo,
  pinned,
  onPin,
  onClone,
  onDelete,
}: {
  item: DashboardSummary
  index: number
  demo: boolean
  pinned: boolean
  onPin: () => void
  onClone: () => void
  onDelete: () => void
}) {
  return (
    <li style={{ '--i': index } as CSSProperties}>
      <article className="dash-card">
        <Link
          to="/dashboards/$dashboardId"
          params={{ dashboardId: item.dashboardId }}
          search={demo ? { demo: true } : {}}
          className="dash-card-link"
        >
          <span className="dash-card-icon" aria-hidden="true">
            <LayoutDashboardIcon />
          </span>
          <h2 title={item.title}>{item.title}</h2>
          {item.description ? <p className="dash-card-description">{item.description}</p> : null}
          <p className="dash-card-facts">
            <span>{countOf(item.widgetCount, 'widget', 'widgets')}</span>
            {item.widgetCount ? <span>{kindsText(item.kinds)}</span> : null}
          </p>
          <p className="dash-card-time">
            <span className="dash-chip" data-scope={item.scope}>
              {item.scope === DashboardScope.Shared ? 'Shared' : 'Private'}
            </span>
            {item.mine ? null : <span>{item.ownerName || 'Another account'}</span>}
            <span>
              Changed <SavedTime value={item.updatedAt} />
            </span>
          </p>
        </Link>
        <div className="dash-card-tools">
          <button
            type="button"
            className="icon-button dash-pin"
            aria-pressed={pinned}
            aria-label={pinned ? `Remove ${item.title} from the rail` : `Pin ${item.title} to the rail`}
            title={pinned ? 'Remove from the rail' : 'Pin to the rail'}
            onClick={onPin}
          >
            {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
          </button>
          <ActionMenu
            label={`Options for ${item.title}`}
            title={item.title}
            items={[
              {
                label: 'Copy the link',
                icon: LinkIcon,
                onSelect: () =>
                  void navigator.clipboard?.writeText(new URL(dashboardHref(item.dashboardId), location.href).href),
              },
              { label: 'Make a copy', icon: CopyIcon, onSelect: onClone },
              item.mine && { label: 'Delete', icon: Trash2Icon, danger: true, onSelect: onDelete },
            ]}
          />
        </div>
      </article>
    </li>
  )
}

/**
 * The list filters: text, scope, owner, pinned and sort. Each change writes the URL with `replace`, so typing adds no history entry.
 */
function ListFilters({ search, count, total }: { search: DashboardsSearch; count: number; total: number }) {
  const navigate = useNavigate({ from: '/dashboards' })
  const id = useId()
  const [text, setText] = useState(search.q ?? '')
  const set = (patch: Partial<DashboardsSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true, resetScroll: false })
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((search.q ?? '') !== text) set({ q: text || undefined })
    }, 200)
    return () => window.clearTimeout(timer)
  })
  return (
    <div className="sticky-bar dash-bar" data-level="1">
      <div className="sticky-bar-surface dash-filters" role="search">
        <div className="dash-search">
          <SearchIcon aria-hidden />
          <label htmlFor={`${id}-q`} className="sr-only">
            Find a dashboard
          </label>
          <input
            id={`${id}-q`}
            type="search"
            placeholder="Find a dashboard"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <label className="dash-filter">
          <span className="sr-only">Scope</span>
          <select
            className="menu-select"
            value={search.scope ?? ''}
            onChange={(event) => set({ scope: (event.target.value || undefined) as DashboardScope | undefined })}
          >
            <option value="">Private and shared</option>
            <option value={DashboardScope.Private}>Private</option>
            <option value={DashboardScope.Shared}>Shared</option>
          </select>
        </label>
        <label className="dash-filter">
          <span className="sr-only">Owner</span>
          <select
            className="menu-select"
            value={search.owner ?? ''}
            onChange={(event) => set({ owner: (event.target.value || undefined) as OwnerFilter | undefined })}
          >
            <option value="">Any owner</option>
            <option value={OwnerFilter.Mine}>Mine</option>
            <option value={OwnerFilter.Others}>Other accounts</option>
          </select>
        </label>
        <button
          type="button"
          className="text-button dash-toggle"
          aria-pressed={search.pinned === true}
          onClick={() => set({ pinned: search.pinned ? undefined : true })}
        >
          <PinIcon aria-hidden />
          Pinned
        </button>
        <label className="dash-filter">
          <span className="sr-only">Sort</span>
          <select
            className="menu-select"
            value={search.sort ?? DashboardSort.Recent}
            onChange={(event) =>
              set({
                sort: event.target.value === DashboardSort.Recent ? undefined : (event.target.value as DashboardSort),
              })
            }
          >
            <option value={DashboardSort.Recent}>Newest change first</option>
            <option value={DashboardSort.Title}>Title, A to Z</option>
          </select>
        </label>
        <p className="dash-count" role="status">
          {count === total
            ? countOf(total, 'dashboard', 'dashboards')
            : `${count} of ${countOf(total, 'dashboard', 'dashboards')}`}
        </p>
      </div>
    </div>
  )
}

/**
 * An older name-based panel group, read only, for an old `/dashboards?name=` link that no dashboard took over yet.
 */
function LegacyGroupView({
  api,
  demo,
  name,
  onMigrate,
  migrating,
}: {
  api: DashboardsApi
  demo: boolean
  name: string
  onMigrate: () => void
  migrating: boolean
}) {
  const panels = useQuery({ queryKey: [...dashboardKeys.legacy(demo), 'panels'], queryFn: () => api.legacyPanels() })
  /**
   * The panels of the group, oldest first, each as a widget with an ID that stays the same for the page.
   */
  const group = useMemo(
    () =>
      (panels.data ?? [])
        .filter((panel) => panel.dashboard === name)
        .reverse()
        .map((panel) => ({ panel, widget: widgetOfPanel(panel) })),
    [panels.data, name],
  )
  return (
    <>
      <p className="dash-callout">
        "{name}" is a group of older panels from the first dashboard design. Move it into a dashboard to edit it, pin it
        and keep its versions.
        <button type="button" className="text-button" onClick={onMigrate} disabled={migrating}>
          <ArchiveRestoreIcon aria-hidden />
          Move into dashboards
        </button>
      </p>
      {panels.isPending ? (
        <p className="dash-widget-message" role="status">
          Loading the panels.
        </p>
      ) : group.length === 0 ? (
        <div className="dash-empty">
          <LayoutDashboardIcon aria-hidden />
          <h2>No dashboard has this name</h2>
          <p>"{name}" has no panels. Ask can build it, or it was removed.</p>
          <div className="dash-empty-actions">
            <AskButton>Ask for this dashboard</AskButton>
          </div>
        </div>
      ) : (
        <div className="dash-board">
          <div className="dash-grid">
            {group.map(({ panel, widget }, index) => {
              return (
                <div
                  key={panel.panelId}
                  className="dash-cell"
                  data-width={widthOf(widget)}
                  style={{ '--i': index } as CSSProperties}
                >
                  <WidgetCard
                    widget={widget}
                    queryKey={[...dashboardKeys.legacy(demo), 'result']}
                    run={() => api.runLegacySql(panel.sql)}
                    values={{}}
                    offered={[]}
                    showData={false}
                    menu={[]}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}

export function DashboardsPage() {
  const search = route.useSearch()
  const navigate = useNavigate({ from: '/dashboards' })
  const demo = search.demo === true
  const account = useExplorerAccount(!demo)
  const api = useMemo(
    () => dashboardsApi(demo, account.isSuccess ? account.data.id : undefined),
    [demo, account.isSuccess, account.data],
  )
  const list = useQuery({ queryKey: dashboardKeys.list(demo), queryFn: () => api.list() })
  const pins = usePinnedDashboards(api, demo)
  const pin = usePinToggle(api, demo)
  const pinnedIds = useMemo(() => new Set(pins.map((item) => item.dashboardId)), [pins])
  const [failure, setFailure] = useState<string | null>(null)
  const legacyTarget = useQuery({
    queryKey: [...dashboardKeys.legacy(demo), 'target', search.name],
    queryFn: () => api.findLegacy(search.name as string),
    enabled: search.name !== undefined,
  })
  const back = demo ? { demo: true as const } : {}

  useEffect(() => {
    if (legacyTarget.data)
      void navigate({
        to: '/dashboards/$dashboardId',
        params: { dashboardId: legacyTarget.data },
        search: back,
        replace: true,
      })
  })

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: dashboardKeys.all(demo) })
  const onError = (error: unknown) => setFailure(error instanceof Error ? error.message : String(error))
  const create = useMutation({
    mutationFn: () =>
      api.create({ spec: emptySpec('New dashboard'), scope: DashboardScope.Private, note: 'Created the dashboard.' }),
    onSuccess: (made) => {
      invalidate()
      void navigate({
        to: '/dashboards/$dashboardId',
        params: { dashboardId: made.dashboardId },
        search: { ...back, edit: true },
      })
    },
    onError,
  })
  const clone = useMutation({ mutationFn: (id: string) => api.clone(id), onSuccess: invalidate, onError })
  const [confirming, setConfirming] = useState<DashboardSummary | null>(null)
  const [notice, setNotice] = useState<{ text: string; undo?: Dashboard } | null>(null)
  const remove = useMutation({
    mutationFn: (item: DashboardSummary) => api.remove(item.dashboardId, item.version),
    onSuccess: (deleted) => {
      invalidate()
      setConfirming(null)
      setNotice({ text: `Deleted ${deleted.spec.title}.`, undo: deleted })
    },
    onError: (error) => {
      setConfirming(null)
      onError(error)
    },
  })
  /**
   * Brings back a deleted dashboard: a restore of the version before the delete, on the base of the delete version.
   */
  const restore = useMutation({
    mutationFn: ({
      dashboardId,
      restoreVersion,
      version,
    }: {
      dashboardId: string
      restoreVersion: number
      version: number
    }) => api.restore(dashboardId, restoreVersion, version),
    onSuccess: (saved) => {
      invalidate()
      setNotice({ text: `Restored ${saved.spec.title}. It is now version ${saved.version}.` })
    },
    onError,
  })
  const migrate = useMutation({
    mutationFn: () => api.migrateLegacy(),
    onSuccess: (created) => {
      invalidate()
      const first = created[0]
      if (search.name !== undefined && first)
        void navigate({
          to: '/dashboards/$dashboardId',
          params: { dashboardId: first.dashboardId },
          search: back,
          replace: true,
        })
    },
    onError,
  })

  const all = list.data?.dashboards ?? []
  const shown = filterDashboards(all, search, pinnedIds)
  const legacy = list.data?.legacyGroups ?? []
  const deleted = list.data?.deleted ?? []

  if (search.name !== undefined) {
    return (
      <div className="view dash-page dashboards">
        <ViewHeader title={search.name} filters={false}>
          <Link to="/dashboards" search={back} className="dash-back">
            <ArrowLeftIcon aria-hidden />
            All dashboards
          </Link>
        </ViewHeader>
        {legacyTarget.isPending ? (
          <p className="dash-widget-message" role="status">
            Looking for the dashboard.
          </p>
        ) : (
          <LegacyGroupView
            api={api}
            demo={demo}
            name={search.name}
            onMigrate={() => migrate.mutate()}
            migrating={migrate.isPending}
          />
        )}
      </div>
    )
  }

  return (
    <div className="view dash-page dashboards">
      <ViewHeader title="Dashboards" filters={false}>
        <p className="dash-lead">
          Live widgets over the transcripts. A private dashboard is yours alone. Every account sees a shared one. Ask
          can build and change them.
        </p>
        <div className="dash-head-actions">
          <button
            type="button"
            className="text-button dash-primary"
            onClick={() => create.mutate()}
            disabled={create.isPending}
          >
            <PlusIcon aria-hidden />
            New dashboard
          </button>
          <AskButton>Ask for a dashboard</AskButton>
          {demo ? null : (
            <Link to="/dashboards" search={{ demo: true }} className="text-button">
              See the demo
            </Link>
          )}
        </div>
      </ViewHeader>
      {demo ? <p className="dash-demo">Demo data. Changes last until the page reloads.</p> : null}
      {failure ? (
        <p className="dash-callout" role="alert" data-tone="error">
          {failure}
        </p>
      ) : null}
      {notice ? (
        <p className="dash-callout" role="status">
          {notice.text}
          {notice.undo ? (
            <button
              type="button"
              className="text-button"
              disabled={restore.isPending}
              onClick={() => {
                const undo = notice.undo as Dashboard
                restore.mutate({
                  dashboardId: undo.dashboardId,
                  restoreVersion: undo.version - 1,
                  version: undo.version,
                })
              }}
            >
              <Undo2Icon aria-hidden />
              Undo
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button"
            aria-label="Close the message"
            title="Close the message"
            onClick={() => setNotice(null)}
          >
            <XIcon aria-hidden />
          </button>
        </p>
      ) : null}
      {list.isPending ? (
        <p className="dash-widget-message" role="status">
          Loading the dashboards.
        </p>
      ) : list.isError ? (
        <p className="dash-callout" role="alert" data-tone="error">
          The dashboards did not load. {list.error instanceof Error ? list.error.message : ''}
          <button type="button" className="text-button" onClick={() => void list.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <>
          {all.length > 0 ? <ListFilters search={search} count={shown.length} total={all.length} /> : null}
          {all.length === 0 ? (
            <div className="dash-empty">
              <LayoutDashboardIcon aria-hidden />
              <h2>No dashboards yet</h2>
              <p>
                Make one, or ask Ask. For example: "Make a shared dashboard named Cost watch with the daily cost of each
                model and the cache share."
              </p>
              <div className="dash-empty-actions">
                <button type="button" className="text-button dash-primary" onClick={() => create.mutate()}>
                  <PlusIcon aria-hidden />
                  New dashboard
                </button>
                <AskButton>Ask for a dashboard</AskButton>
              </div>
            </div>
          ) : shown.length === 0 ? (
            <p className="dash-widget-message">No dashboard matches these filters.</p>
          ) : (
            <ol className="dash-list">
              {shown.map((item, index) => (
                <DashboardCard
                  key={item.dashboardId}
                  item={item}
                  index={index}
                  demo={demo}
                  pinned={pinnedIds.has(item.dashboardId)}
                  onPin={() =>
                    pin.mutate({
                      dashboardId: item.dashboardId,
                      title: item.title,
                      pinned: !pinnedIds.has(item.dashboardId),
                    })
                  }
                  onClone={() => clone.mutate(item.dashboardId)}
                  onDelete={() => setConfirming(item)}
                />
              ))}
            </ol>
          )}
          {deleted.length > 0 ? (
            <section className="dash-legacy dash-deleted" aria-labelledby="dash-deleted-title">
              <div className="dash-legacy-head">
                <h2 id="dash-deleted-title">Recently deleted</h2>
                <p>
                  Your deleted dashboards. Restore one to put it back in the list with its widgets and history. Only you
                  see this list.
                </p>
              </div>
              <ul className="dash-legacy-list">
                {deleted.map((item) => (
                  <li key={item.dashboardId} className="dash-deleted-row">
                    <Trash2Icon aria-hidden />
                    <span className="dash-deleted-title">{item.title}</span>
                    <span className="dash-legacy-facts">
                      {item.scope === DashboardScope.Shared ? 'Shared' : 'Private'},{' '}
                      {countOf(item.widgetCount, 'widget', 'widgets')}, deleted <SavedTime value={item.updatedAt} />
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      disabled={restore.isPending}
                      onClick={() => restore.mutate(item)}
                    >
                      <ArchiveRestoreIcon aria-hidden />
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {legacy.length > 0 ? (
            <section className="dash-legacy" aria-labelledby="dash-legacy-title">
              <div className="dash-legacy-head">
                <h2 id="dash-legacy-title">Older panels</h2>
                <p>
                  These panel groups come from the first dashboard design. Move them into shared dashboards to edit
                  them, pin them and keep their versions. The panels stay as they are.
                </p>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => migrate.mutate()}
                  disabled={migrate.isPending}
                >
                  <ArchiveRestoreIcon aria-hidden />
                  {migrate.isPending ? 'Moving' : 'Move into dashboards'}
                </button>
              </div>
              <ul className="dash-legacy-list">
                {legacy.map((group) => (
                  <li key={group.name}>
                    <Link to="/dashboards" search={{ ...back, name: group.name }} className="dash-legacy-link">
                      <ExternalLinkIcon aria-hidden />
                      <span>{group.name}</span>
                      <span className="dash-legacy-facts">
                        {countOf(group.panelCount, 'panel', 'panels')}, changed <SavedTime value={group.changedAt} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      {confirming ? (
        <ConfirmDialog
          title={`Delete ${confirming.title}?`}
          body={deleteQuestion(confirming.scope)}
          action="Delete"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(confirming)}
          onClose={() => setConfirming(null)}
        />
      ) : null}
    </div>
  )
}
