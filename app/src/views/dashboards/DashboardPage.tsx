/**
 * @packageDocumentation
 * One dashboard (`/dashboards/$dashboardId`, spec `combined-explorer` WS5): a header, a sticky variable bar, collapsible groups of live widgets, and an edit mode.
 * - View mode runs each widget's stored SQL on the server with the variable values. Edit mode changes a draft of the spec and runs its SQL as a preview. "Save" writes one new version with a note.
 * - The variables, the auto-refresh, an older version and the full-screen widget are search params, so a link reproduces the view.
 * - Refresh reloads the dashboard first (its widgets can change), then every widget result.
 *
 * <agent>
 * - Shared sticky levels (`shell/shell.css` "Sticky bars"): level 1 is the variable bar or the edit bar, level 2 each group header. The page sets `--sticky-1-h` in `dashboards.css`.
 * - A save sends the version that the draft started from (`base`), not the version on screen. A 409 means another tab or account saved first: the page loads the newest version, keeps the draft, and the save dialog offers "Open version N" or "Save my draft as version N+1".
 * - A deleted dashboard loads as a 404. {@link UnavailableDashboard} reads its history, so its owner can restore it here.
 * </agent>
 */
import '../../zod-jitless'
import '../../ask/ask.css'
import './dashboards.css'
import { useMutation, useQuery } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate, useRouter } from '@tanstack/react-router'
import {
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderPlusIcon,
  GripVerticalIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  LinkIcon,
  Maximize2Icon,
  MessageSquareTextIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import {
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  type Dashboard,
  DashboardScope,
  type DashboardSpec,
  findWidget,
  missesNoProject,
  TIME_PRESET_LABEL,
  TimePreset,
  VARIABLE_LABEL,
  VARIABLE_NAMES,
  type VariableName,
  type VariableValues,
  type Widget,
  type WidgetResult,
  WIDGET_WIDTH_LABEL,
  WidgetKind,
  WidgetWidth,
  widgetParams,
  widgetsOf,
  widthOf,
} from '../../../shared/dashboard'
import {
  addGroup,
  describeChanges,
  duplicateWidget,
  moveGroup,
  moveWidget,
  removeGroup,
  removeWidget,
  renameGroup,
  replaceWidget,
  setWidgetWidth,
  addWidget,
} from '../../../shared/dashboard-edit'
import { SqlWithCopy } from '../../ask/tools/ToolCard'
import { useExplorerAccount } from '../../data/account'
import { queryClient } from '../../data/client'
import { SavedTime } from '../../saved/components/States'
import { setDockOpen } from '../../shell/agent-context'
import { usePageTitle } from '../../shell/focus'
import { countOf } from '../session/plural'
import { ActionMenu, type MenuItem } from './ActionMenu'
import { dashboardKeys, type DashboardsApi, isConflict } from './api'
import { ConfirmDialog, deleteQuestion, Dialog } from './Dialog'
import { dashboardsApi, handToSqlPage, inlineParams } from './model'
import { usePinnedDashboards, usePinToggle } from './pins'
import { type DashboardSearch, prefsVariables, resolveVariables, shareSearch } from './search'
import { VariableBar } from './VariableBar'
import { VersionHistory } from './VersionHistory'
import { valuesKey, WidgetBody, WidgetCard } from './WidgetCard'
import { WidgetEditor } from './WidgetEditor'

const route = getRouteApi('/dashboards/$dashboardId')

/**
 * The words of a scope badge.
 */
const SCOPE_TEXT: Readonly<Record<DashboardScope, string>> = {
  [DashboardScope.Private]: 'Private',
  [DashboardScope.Shared]: 'Shared',
}

/**
 * The data transfer type of a dragged widget.
 */
const DRAG_TYPE = 'application/x-dashboard-widget'

/**
 * A save that met a newer version: who saved it, and its number once the page has loaded it.
 */
interface SaveConflict {
  /**
   * The server text: "<author> saved version N after version M. …".
   */
  message: string
  /**
   * The newest version on the server, after the refetch. Null while it loads.
   */
  newest: number | null
}

/**
 * The save step of edit mode: a change note and, for the owner, the scope.
 * - On a conflict, Save gives way to two actions: open the newest version (the draft goes), or save the draft on top of it (the other change stays in the history).
 */
function SaveDialog({
  before,
  after,
  scope,
  mine,
  saving,
  error,
  conflict,
  onSave,
  onOpenNewest,
  onClose,
}: {
  before: DashboardSpec
  after: DashboardSpec
  scope: DashboardScope
  mine: boolean
  saving: boolean
  error: string | null
  conflict: SaveConflict | null
  onSave: (note: string, scope: DashboardScope, rebase: boolean) => void
  onOpenNewest: () => void
  onClose: () => void
}) {
  const id = useId()
  const [note, setNote] = useState(() => describeChanges(before, after))
  const [chosen, setChosen] = useState(scope)
  return (
    <Dialog title="Save a new version" onClose={onClose} className="dash-save">
      <form
        className="dash-save-form"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(note.trim(), chosen, conflict !== null)
        }}
      >
        <div className="view-field">
          <label htmlFor={`${id}-note`}>What changed</label>
          <textarea
            id={`${id}-note`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={300}
            required
          />
          <p className="view-field-hint">The history shows this note with your name and the time.</p>
        </div>
        {mine ? (
          <fieldset className="segmented">
            <legend>Who sees it</legend>
            <div className="options">
              {Object.values(DashboardScope).map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={`${id}-scope`}
                    value={value}
                    checked={chosen === value}
                    onChange={() => setChosen(value)}
                  />
                  {value === DashboardScope.Private ? 'Only me' : 'Every account'}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="dash-callout">
            Every account sees this shared dashboard. Your change shows to its owner and to every other account.
          </p>
        )}
        {chosen === DashboardScope.Shared && scope === DashboardScope.Private ? (
          <p className="dash-callout">Every account will see this dashboard, its queries and its data.</p>
        ) : null}
        {conflict ? (
          <p role="alert" className="dash-callout" data-tone="error">
            {conflict.message.replace(/ Read the dashboard again and repeat the change\.$/, '')}{' '}
            {conflict.newest === null
              ? 'Loading the newest version.'
              : `Open version ${conflict.newest} to see it, or save your draft on top of it as version ${conflict.newest + 1}. The history keeps version ${conflict.newest}, so you can restore it.`}
          </p>
        ) : error ? (
          <p role="alert" className="dash-callout" data-tone="error">
            {error}
          </p>
        ) : null}
        <footer className="dash-dialog-foot">
          <button type="button" className="text-button" onClick={onClose}>
            Keep editing
          </button>
          {conflict ? (
            <>
              <button
                type="button"
                className="text-button"
                disabled={saving || conflict.newest === null}
                onClick={onOpenNewest}
              >
                <HistoryIcon aria-hidden />
                {conflict.newest === null ? 'Open the newest version' : `Open version ${conflict.newest}`}
              </button>
              <button type="submit" className="text-button" disabled={saving || conflict.newest === null}>
                <SaveIcon aria-hidden />
                {saving
                  ? 'Saving'
                  : conflict.newest === null
                    ? 'Save my draft'
                    : `Save my draft as version ${conflict.newest + 1}`}
              </button>
            </>
          ) : (
            <button type="submit" className="text-button" disabled={saving}>
              <SaveIcon aria-hidden />
              {saving ? 'Saving' : 'Save'}
            </button>
          )}
        </footer>
      </form>
    </Dialog>
  )
}

/**
 * One widget in full screen: the display, the rows and the SQL.
 */
function WidgetDialog({
  widget,
  run,
  values,
  onClose,
}: {
  widget: Widget
  run: () => Promise<WidgetResult>
  values: VariableValues
  onClose: () => void
}) {
  const result = useQuery({
    queryKey: ['dashboards', 'fullscreen', widget.id, 'sql' in widget ? widget.sql : '', valuesKey(values)],
    queryFn: run,
    enabled: widget.kind !== WidgetKind.Note,
    retry: false,
  })
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const width = frame?.clientWidth ?? 900
  return (
    <Dialog title={widget.title} onClose={onClose} className="dash-full">
      {widget.description ? <p className="dash-widget-description">{widget.description}</p> : null}
      <div ref={setFrame} className="dash-full-body">
        {widget.kind === WidgetKind.Note ? (
          <WidgetBody
            widget={widget}
            result={{ columns: [], rows: [{}], truncated: false, elapsedMs: 0 }}
            width={width}
            showData={false}
            large
          />
        ) : result.data ? (
          <WidgetBody
            widget={widget}
            result={result.data}
            width={width}
            showData={widget.kind !== WidgetKind.Table}
            large
            values={values}
          />
        ) : result.isError ? (
          <p role="alert" className="dash-widget-message" data-tone="error">
            The query failed. {result.error instanceof Error ? result.error.message : ''}
          </p>
        ) : (
          <p role="status" className="dash-widget-message">
            Running the query.
          </p>
        )}
      </div>
      {'sql' in widget ? (
        <details className="disclose dash-full-sql">
          <summary>SQL</summary>
          <SqlWithCopy sql={widget.sql} />
        </details>
      ) : null}
    </Dialog>
  )
}

interface GroupProps {
  dashboardId: string
  group: DashboardSpec['groups'][number]
  index: number
  groupCount: number
  spec: DashboardSpec
  editing: boolean
  collapsed: boolean
  onCollapse: (closed: boolean) => void
  renderWidget: (widget: Widget, index: number, groupId: string) => ReactNode
  onSpec: (spec: DashboardSpec) => void
  onAdd: (groupId: string) => void
  onDropEnd: (event: DragEvent, groupId: string) => void
}

/**
 * One group: a sticky header that opens and closes it, then the widget grid. A single group with no title has no header.
 */
function GroupSection({
  group,
  index,
  groupCount,
  spec,
  editing,
  collapsed,
  onCollapse,
  renderWidget,
  onSpec,
  onAdd,
  onDropEnd,
}: GroupProps) {
  const bare = groupCount === 1 && !group.title && !editing
  const grid = (
    <div
      className="dash-grid"
      onDragOver={(event) => editing && event.dataTransfer.types.includes(DRAG_TYPE) && event.preventDefault()}
      onDrop={(event) => editing && onDropEnd(event, group.id)}
    >
      {group.widgets.map((widget, widgetIndex) => renderWidget(widget, widgetIndex, group.id))}
      {editing ? (
        <button type="button" className="dash-add-tile" onClick={() => onAdd(group.id)}>
          <PlusIcon aria-hidden />
          Add a widget
        </button>
      ) : null}
      {!editing && group.widgets.length === 0 ? <p className="dash-group-empty">This group has no widgets.</p> : null}
    </div>
  )
  if (bare) return <section className="dash-group">{grid}</section>
  return (
    <section className="dash-group" data-editing={editing || undefined}>
      <details open={editing || !collapsed} onToggle={(event) => !editing && onCollapse(!event.currentTarget.open)}>
        <summary className="sticky-bar dash-group-bar" data-level="2">
          <div className="sticky-bar-surface dash-group-head">
            <ChevronRightIcon aria-hidden className="dash-group-chevron" />
            {editing ? (
              <input
                className="dash-group-title-input"
                aria-label="Group title"
                value={group.title}
                placeholder={`Group ${index + 1}`}
                onClick={(event) => event.preventDefault()}
                onKeyDown={(event) => event.key === ' ' && event.stopPropagation()}
                onChange={(event) => onSpec(renameGroup(spec, group.id, event.target.value))}
                maxLength={120}
              />
            ) : (
              <h2 className="dash-group-title">{group.title || `Group ${index + 1}`}</h2>
            )}
            <span className="dash-group-count">{countOf(group.widgets.length, 'widget', 'widgets')}</span>
            {editing ? (
              <span className="dash-group-tools" onClick={(event) => event.preventDefault()}>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Move the group up"
                  title="Move the group up"
                  disabled={index === 0}
                  onClick={() => onSpec(moveGroup(spec, group.id, -1))}
                >
                  <ArrowUpIcon aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Move the group down"
                  title="Move the group down"
                  disabled={index === groupCount - 1}
                  onClick={() => onSpec(moveGroup(spec, group.id, 1))}
                >
                  <ArrowDownIcon aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Remove the group and keep its widgets"
                  title="Remove the group and keep its widgets"
                  disabled={groupCount === 1}
                  onClick={() => onSpec(removeGroup(spec, group.id))}
                >
                  <Trash2Icon aria-hidden />
                </button>
              </span>
            ) : null}
          </div>
        </summary>
        {grid}
      </details>
    </section>
  )
}

/**
 * The page of a dashboard that does not load: deleted, private to another account, or missing.
 * - A delete keeps the history, so the page reads it. The owner of a deleted dashboard gets "Restore" and the history. Another account gets the message only.
 */
function UnavailableDashboard({
  api,
  demo,
  dashboardId,
  error,
  restoring,
  restoreError,
  onRestore,
  onView,
}: {
  api: DashboardsApi
  demo: boolean
  dashboardId: string
  error: unknown
  restoring: boolean
  restoreError: unknown
  onRestore: (version: number) => void
  onView: (version: number) => void
}) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const versions = useQuery({
    queryKey: dashboardKeys.versions(demo, dashboardId),
    queryFn: () => api.versions(dashboardId),
    retry: false,
  })
  const newest = versions.data?.[0]
  const deleted = newest?.deleted === true
  const deletedRecord = useQuery({
    queryKey: dashboardKeys.one(demo, dashboardId, newest?.version),
    queryFn: () => api.get(dashboardId, newest?.version),
    enabled: deleted,
    retry: false,
  })
  const mine = deleted && deletedRecord.data?.mine === true
  const last = versions.data?.find((row) => !row.deleted)
  return (
    <div className="view dash-page">
      <div className="dash-empty">
        <LayoutDashboardIcon aria-hidden />
        <h1>{deleted ? `${last?.title ?? 'This dashboard'} was deleted` : 'This dashboard is not available'}</h1>
        <p>
          {deleted && newest ? (
            <>
              {newest.authorName || 'An account'} deleted it <SavedTime value={newest.createdAt} />.{' '}
              {mine ? 'The history keeps every version, so you can bring it back.' : 'Only its owner can restore it.'}
            </>
          ) : error instanceof Error ? (
            error.message
          ) : (
            'No dashboard has this ID, or it is private to another account.'
          )}
        </p>
        {restoreError ? (
          <p role="alert" className="dash-callout" data-tone="error">
            {restoreError instanceof Error ? restoreError.message : String(restoreError)}
          </p>
        ) : null}
        <div className="dash-empty-actions">
          {mine && last ? (
            <button
              type="button"
              className="text-button dash-primary"
              disabled={restoring}
              onClick={() => onRestore(last.version)}
            >
              <ArchiveRestoreIcon aria-hidden />
              {restoring ? 'Restoring' : `Restore version ${last.version}`}
            </button>
          ) : null}
          {mine ? (
            <button type="button" className="text-button" onClick={() => setHistoryOpen(true)}>
              <HistoryIcon aria-hidden />
              Open the history
            </button>
          ) : null}
          <Link to="/dashboards" search={demo ? { demo: true } : {}} className="text-button">
            <ArrowLeftIcon aria-hidden />
            All dashboards
          </Link>
        </div>
      </div>
      {mine ? (
        <VersionHistory
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          api={api}
          demo={demo}
          dashboardId={dashboardId}
          canRestore
          onView={(version) => {
            setHistoryOpen(false)
            if (version !== undefined) onView(version)
          }}
          onRestore={onRestore}
          restoring={restoring}
        />
      ) : null}
    </div>
  )
}

export function DashboardPage() {
  const { dashboardId } = route.useParams()
  const search = route.useSearch()
  const navigate = useNavigate({ from: '/dashboards/$dashboardId' })
  const router = useRouter()
  const demo = search.demo === true
  const account = useExplorerAccount(!demo)
  const accountId = account.isSuccess ? account.data.id : undefined
  const api: DashboardsApi = useMemo(() => dashboardsApi(demo, accountId), [demo, accountId])
  const dashboard = useQuery({
    queryKey: dashboardKeys.one(demo, dashboardId, search.version),
    queryFn: () => api.get(dashboardId, search.version),
    retry: false,
  })
  const prefs = useQuery({
    queryKey: dashboardKeys.prefs(demo, dashboardId),
    queryFn: () => api.prefs(dashboardId),
    retry: false,
    enabled: dashboard.isSuccess,
  })
  const pins = usePinnedDashboards(api, demo)
  const pin = usePinToggle(api, demo)
  const [draft, setDraft] = useState<DashboardSpec | null>(null)
  /**
   * The version that the draft started from. A save sends this version, never the newest one: a refetch during edit mode (Refresh, an Ask change) must not hide a conflict.
   */
  const [base, setBase] = useState<{ version: number; spec: DashboardSpec } | null>(null)
  const [editor, setEditor] = useState<{ widget: Widget | null; groupId: string } | null>(null)
  const [dialog, setDialog] = useState<'save' | 'delete' | 'discard' | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [shown, setShown] = useState<Record<string, { data?: boolean; sql?: boolean }>>({})
  const [collapsed, setCollapsed] = useState<Record<string, boolean> | null>(null)
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)
  const [lastRun, setLastRun] = useState<number | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const record = dashboard.data
  const editing = draft !== null
  const spec = draft ?? record?.spec
  const values = useMemo(() => resolveVariables(search, prefs.data, spec), [search, prefs.data, spec])
  const offered = spec?.variables ?? []
  /**
   * An older widget reads {project:String} without the "(none)" mapping: the bar then hides "(none)", which would show 0 in that widget.
   */
  const hideNoProject = useMemo(
    () =>
      spec ? widgetsOf(spec).some((widget) => widget.kind !== WidgetKind.Note && missesNoProject(widget.sql)) : false,
    [spec],
  )
  const pinned = pins.some((item) => item.dashboardId === dashboardId)
  const canEdit = !!record?.canEdit && search.version === undefined
  usePageTitle(spec?.title ?? 'Dashboard')

  /**
   * `?edit=1` opens edit mode once, when the dashboard first loads. A save or a cancel removes the param, so the page does not enter edit mode again.
   */
  const autoEdit = useRef(search.edit === true)
  useEffect(() => {
    if (!autoEdit.current || !record) return
    autoEdit.current = false
    if (!canEdit) return
    setDraft(record.spec)
    setBase({ version: record.version, spec: record.spec })
  }, [record, canEdit])
  useEffect(() => {
    if (dashboard.isSuccess && lastRun === null) setLastRun(Date.now())
  }, [dashboard.isSuccess, lastRun])

  const setSearch = useCallback(
    (patch: Partial<DashboardSearch>) =>
      void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true, resetScroll: false }),
    [navigate],
  )
  const invalidateAll = () => void queryClient.invalidateQueries({ queryKey: dashboardKeys.all(demo) })

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await dashboard.refetch()
      await queryClient.invalidateQueries({ queryKey: dashboardKeys.results(demo, dashboardId) })
      setLastRun(Date.now())
    } finally {
      setRefreshing(false)
    }
  }, [dashboard, demo, dashboardId])

  useEffect(() => {
    const seconds = search.refresh ?? 0
    if (!seconds || editing) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, seconds * 1000)
    return () => window.clearInterval(timer)
  }, [search.refresh, editing, refresh])

  const changeVariables = (patch: Partial<DashboardSearch>) => {
    setSearch(patch)
    if (demo || search.version !== undefined) return
    const next = resolveVariables({ ...search, ...patch }, prefs.data, spec)
    const saved = { ...prefs.data, variables: prefsVariables(next) }
    queryClient.setQueryData(dashboardKeys.prefs(demo, dashboardId), saved)
    void api.savePrefs(dashboardId, saved).catch(() => undefined)
  }
  const collapseState = collapsed ?? prefs.data?.collapsed ?? {}
  const setGroupCollapsed = (groupId: string, closed: boolean) => {
    const next = { ...collapseState, [groupId]: closed }
    setCollapsed(next)
    if (!demo) void api.savePrefs(dashboardId, { ...prefs.data, collapsed: next }).catch(() => undefined)
  }

  const leaveEdit = () => {
    setDraft(null)
    setBase(null)
    setSearch({ edit: undefined })
  }
  const save = useMutation({
    mutationFn: ({ note, scope, baseVersion }: { note: string; scope: DashboardScope; baseVersion: number }) =>
      api.save(dashboardId, { spec: draft as DashboardSpec, scope, note, baseVersion }),
    onSuccess: (saved) => {
      queryClient.setQueryData(dashboardKeys.one(demo, dashboardId, undefined), saved)
      leaveEdit()
      setDialog(null)
      setMessage({ tone: 'info', text: `Saved version ${saved.version}.` })
      invalidateAll()
    },
    /**
     * A conflict loads the newest version, so the save dialog can offer it or save the draft on top of it.
     */
    onError: (error) => {
      if (!isConflict(error)) return
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.one(demo, dashboardId, undefined) })
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.versions(demo, dashboardId) })
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.list(demo) })
    },
  })
  const remove = useMutation({
    mutationFn: () => api.remove(dashboardId, (record as Dashboard).version),
    onSuccess: () => {
      invalidateAll()
      void navigate({ to: '/dashboards', search: demo ? { demo: true } : {} })
    },
  })
  const restore = useMutation({
    /**
     * The base of a restore is the newest version, also while the page shows an older one or the dashboard is deleted: the history reads both.
     */
    mutationFn: async (version: number) =>
      api.restore(dashboardId, version, (await api.versions(dashboardId))[0]?.version ?? version),
    onSuccess: (saved) => {
      setHistoryOpen(false)
      setSearch({ version: undefined })
      queryClient.setQueryData(dashboardKeys.one(demo, dashboardId, undefined), saved)
      setMessage({ tone: 'info', text: `Restored. The dashboard is now version ${saved.version}.` })
      invalidateAll()
    },
    onError: (error) => setMessage({ tone: 'error', text: error instanceof Error ? error.message : String(error) }),
  })
  const clone = useMutation({
    mutationFn: () => api.clone(dashboardId),
    onSuccess: (copy) => {
      invalidateAll()
      void navigate({
        to: '/dashboards/$dashboardId',
        params: { dashboardId: copy.dashboardId },
        search: demo ? { demo: true } : {},
      })
    },
    onError: (error) => setMessage({ tone: 'error', text: error instanceof Error ? error.message : String(error) }),
  })

  if (dashboard.isPending) {
    return (
      <div className="view dash-page" role="status">
        <p className="dash-widget-message">Loading the dashboard.</p>
      </div>
    )
  }
  if (dashboard.isError || !record || !spec) {
    return (
      <UnavailableDashboard
        api={api}
        demo={demo}
        dashboardId={dashboardId}
        error={dashboard.error}
        restoring={restore.isPending}
        restoreError={restore.error}
        onRestore={(version) => restore.mutate(version)}
        onView={(version) => setSearch({ version })}
      />
    )
  }

  const runQuery = (widget: Widget) => (current: VariableValues) => {
    if (widget.kind === WidgetKind.Note) return Promise.reject(new Error('A note runs no query.'))
    return editing ? api.runSql(widget.sql, current) : api.runWidget(dashboardId, widget.id, current, search.version)
  }
  const resultKey = [
    ...dashboardKeys.results(demo, dashboardId),
    editing ? 'draft' : (search.version ?? 'newest'),
  ] as const
  const applySpec = (next: DashboardSpec) => setDraft(next)
  const fullscreen = search.widget ? findWidget(spec, search.widget) : undefined

  const dropOn = (event: DragEvent, groupId: string, index?: number) => {
    const id = event.dataTransfer.getData(DRAG_TYPE)
    if (!id || !draft) return
    event.preventDefault()
    event.stopPropagation()
    const target = draft.groups.find((group) => group.id === groupId)
    const from = target?.widgets.findIndex((widget) => widget.id === id) ?? -1
    let at = index ?? target?.widgets.length ?? 0
    if (from !== -1 && from < at) at -= 1
    setDraft(moveWidget(draft, id, groupId, at))
    setDragging(null)
  }

  const renderWidget = (widget: Widget, index: number, groupId: string) => {
    const state = shown[widget.id] ?? {}
    const toggle = (key: 'data' | 'sql') =>
      setShown((current) => ({ ...current, [widget.id]: { ...current[widget.id], [key]: !current[widget.id]?.[key] } }))
    const group = spec.groups.find((item) => item.id === groupId)
    const count = group?.widgets.length ?? 0
    const menu: (MenuItem | false)[] = editing
      ? [
          { label: 'Edit', icon: PencilIcon, onSelect: () => setEditor({ widget, groupId }) },
          {
            label: 'Duplicate',
            icon: CopyIcon,
            onSelect: () => draft && setDraft(duplicateWidget(draft, widget.id).spec),
          },
          {
            label: 'Move earlier',
            icon: ArrowUpIcon,
            disabled: index === 0,
            onSelect: () => draft && setDraft(moveWidget(draft, widget.id, groupId, index - 1)),
          },
          {
            label: 'Move later',
            icon: ArrowDownIcon,
            disabled: index === count - 1,
            onSelect: () => draft && setDraft(moveWidget(draft, widget.id, groupId, index + 1)),
          },
          ...Object.values(WidgetWidth).map((width): MenuItem => ({
            label: `Width: ${WIDGET_WIDTH_LABEL[width]}`,
            checked: widthOf(widget) === width,
            onSelect: () => draft && setDraft(setWidgetWidth(draft, widget.id, width)),
          })),
          {
            label: 'Remove',
            icon: Trash2Icon,
            danger: true,
            onSelect: () => draft && setDraft(removeWidget(draft, widget.id)),
          },
        ]
      : [
          widget.kind !== WidgetKind.Note &&
            widget.kind !== WidgetKind.Table && {
              label: 'View data',
              checked: !!state.data,
              onSelect: () => toggle('data'),
            },
          widget.kind !== WidgetKind.Note && { label: 'View SQL', checked: !!state.sql, onSelect: () => toggle('sql') },
          { label: 'Full screen', icon: Maximize2Icon, onSelect: () => setSearch({ widget: widget.id }) },
          widget.kind !== WidgetKind.Note && {
            label: 'Open in the SQL page',
            icon: ExternalLinkIcon,
            onSelect: () => {
              handToSqlPage(inlineParams(widget.sql, widgetParams(values)))
              void navigate({ to: '/sql' })
            },
          },
        ]
    const onDragOver = (event: DragEvent) => {
      if (!editing || !event.dataTransfer.types.includes(DRAG_TYPE)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }
    const onDrop = (event: DragEvent<HTMLDivElement>) => {
      const box = event.currentTarget.getBoundingClientRect()
      const after = event.clientX > box.left + box.width / 2
      dropOn(event, groupId, after ? index + 1 : index)
    }
    return (
      <div
        key={widget.id}
        className="dash-cell"
        data-width={widthOf(widget)}
        data-dragging={dragging === widget.id || undefined}
        style={{ '--i': index } as CSSProperties}
        onDragOver={onDragOver}
        onDrop={editing ? onDrop : undefined}
      >
        <WidgetCard
          widget={widget}
          queryKey={resultKey}
          run={runQuery(widget)}
          values={values}
          offered={offered}
          showData={!!state.data}
          menu={menu}
          editing={editing}
          lead={
            editing ? (
              <button
                type="button"
                className="icon-button dash-drag"
                draggable
                aria-label={`Drag ${widget.title} to another place`}
                title="Drag to move. The menu also moves a widget."
                onDragStart={(event) => {
                  event.dataTransfer.setData(DRAG_TYPE, widget.id)
                  event.dataTransfer.effectAllowed = 'move'
                  setDragging(widget.id)
                }}
                onDragEnd={() => setDragging(null)}
              >
                <GripVerticalIcon aria-hidden />
              </button>
            ) : undefined
          }
        />
        {!editing && state.sql && 'sql' in widget ? (
          <div className="dash-cell-sql">
            <SqlWithCopy sql={widget.sql} />
          </div>
        ) : null}
      </div>
    )
  }

  const startEdit = () => {
    setDraft(record.spec)
    setBase({ version: record.version, spec: record.spec })
    setSearch({ edit: true })
  }
  const baseSpec = base?.spec ?? record.spec
  const changed = draft !== null && JSON.stringify(draft) !== JSON.stringify(baseSpec)
  const stopEdit = () => {
    if (changed) setDialog('discard')
    else leaveEdit()
  }
  const conflict: SaveConflict | null =
    save.error && isConflict(save.error)
      ? {
          message: save.error.message,
          newest: dashboard.isFetching || record.version <= (base?.version ?? record.version) ? null : record.version,
        }
      : null
  const toggleVariable = (name: VariableName) => {
    if (!draft) return
    const current = draft.variables ?? []
    setDraft({
      ...draft,
      variables: current.includes(name)
        ? current.filter((item) => item !== name)
        : VARIABLE_NAMES.filter((item) => item === name || current.includes(item)),
    })
  }

  const headerMenu: (MenuItem | false)[] = [
    { label: 'Version history', icon: HistoryIcon, onSelect: () => setHistoryOpen(true) },
    {
      label: 'Copy the link',
      icon: LinkIcon,
      onSelect: () => {
        const link = new URL(
          router.buildLocation({
            to: '/dashboards/$dashboardId',
            params: { dashboardId },
            search: shareSearch(values, search),
          }).publicHref,
          location.origin,
        ).href
        void navigator.clipboard?.writeText(link).then(() =>
          setMessage({
            tone: 'info',
            text: 'The link is on the clipboard. It opens this dashboard with the same time range and variable values.',
          }),
        )
      },
    },
    { label: 'Make a copy', icon: CopyIcon, onSelect: () => clone.mutate() },
    { label: 'Ask for a change', icon: MessageSquareTextIcon, onSelect: () => setDockOpen(true) },
    record.mine && { label: 'Delete', icon: Trash2Icon, danger: true, onSelect: () => setDialog('delete') },
  ]
  const back = demo ? { demo: true as const } : {}

  return (
    <div className="view dash-page" data-editing={editing || undefined}>
      <header className="dash-head">
        <Link to="/dashboards" search={back} className="dash-back">
          <ArrowLeftIcon aria-hidden />
          All dashboards
        </Link>
        {editing && draft ? (
          <div className="dash-head-edit">
            <label className="sr-only" htmlFor="dash-title">
              Title
            </label>
            <input
              id="dash-title"
              className="dash-title-input"
              value={draft.title}
              maxLength={200}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
            <label className="sr-only" htmlFor="dash-description">
              Description
            </label>
            <textarea
              id="dash-description"
              className="dash-description-input"
              value={draft.description ?? ''}
              rows={2}
              maxLength={2000}
              placeholder="What this dashboard answers, in one or two sentences."
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </div>
        ) : (
          <>
            <h1 tabIndex={-1} className="dash-title">
              {spec.title}
            </h1>
            {spec.description ? <p className="dash-description">{spec.description}</p> : null}
          </>
        )}
        <div className="dash-head-meta">
          <span
            className="dash-chip"
            data-scope={record.scope}
            title={
              record.scope === DashboardScope.Shared
                ? 'Every account sees this dashboard.'
                : 'Only its owner sees this dashboard.'
            }
          >
            {SCOPE_TEXT[record.scope]}
          </span>
          {!record.mine ? <span className="dash-head-fact">Owner {record.ownerName || 'another account'}</span> : null}
          <span className="dash-head-fact">
            Changed by {record.authorName || 'an account'}, <SavedTime value={record.updatedAt} />
          </span>
          <button
            type="button"
            className="dash-chip dash-chip-button"
            onClick={() => setHistoryOpen(true)}
            title="Open the version history"
          >
            <HistoryIcon aria-hidden />
            Version {record.version}
          </button>
          <span className="dash-head-fact">{countOf(widgetsOf(spec).length, 'widget', 'widgets')}</span>
        </div>
        {editing ? null : (
          <div className="dash-head-actions">
            {canEdit ? (
              <button type="button" className="text-button" onClick={startEdit}>
                <PencilIcon aria-hidden />
                Edit
              </button>
            ) : null}
            <button
              type="button"
              className="icon-button dash-pin"
              aria-pressed={pinned}
              aria-label={pinned ? `Remove ${spec.title} from the rail` : `Pin ${spec.title} to the rail`}
              title={pinned ? 'Remove from the rail' : 'Pin to the rail'}
              onClick={() => pin.mutate({ dashboardId, title: spec.title, pinned: !pinned })}
            >
              {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
            </button>
            <ActionMenu label="More dashboard actions" title={spec.title} items={headerMenu} />
          </div>
        )}
      </header>

      {search.version !== undefined ? (
        <div className="dash-callout dash-old" role="status">
          <span>
            You see version {record.version}, saved by {record.authorName || 'an account'} on{' '}
            <SavedTime value={record.updatedAt} />. It is read only.
          </span>
          <span className="dash-old-actions">
            {record.mine || record.scope === DashboardScope.Shared ? (
              <button
                type="button"
                className="text-button"
                disabled={restore.isPending}
                onClick={() => restore.mutate(record.version)}
              >
                <HistoryIcon aria-hidden />
                Restore this version
              </button>
            ) : null}
            <button type="button" className="text-button" onClick={() => setSearch({ version: undefined })}>
              Back to the newest
            </button>
          </span>
        </div>
      ) : null}

      {message ? (
        <p className="dash-callout" role={message.tone === 'error' ? 'alert' : 'status'} data-tone={message.tone}>
          {message.text}
          <button
            type="button"
            className="icon-button"
            aria-label="Close the message"
            title="Close the message"
            onClick={() => setMessage(null)}
          >
            <XIcon aria-hidden />
          </button>
        </p>
      ) : null}

      {editing && draft ? (
        <>
          <div className="sticky-bar dash-bar" data-level="1">
            <div className="sticky-bar-surface dash-editbar">
              <span className="dash-editbar-label">Editing</span>
              <button
                type="button"
                className="text-button"
                title="Add widget"
                onClick={() => setEditor({ widget: null, groupId: draft.groups.at(-1)?.id ?? '' })}
              >
                <PlusIcon aria-hidden />
                <span className="dash-editbar-text">Add widget</span>
              </button>
              <button
                type="button"
                className="text-button"
                title="Add group"
                onClick={() => setDraft(addGroup(draft, `Group ${draft.groups.length + 1}`).spec)}
              >
                <FolderPlusIcon aria-hidden />
                <span className="dash-editbar-text">Add group</span>
              </button>
              <span className="dash-editbar-gap" />
              <button type="button" className="text-button" onClick={stopEdit}>
                Cancel
              </button>
              <button
                type="button"
                className="text-button dash-primary"
                onClick={() => setDialog('save')}
                disabled={!changed}
              >
                <SaveIcon aria-hidden />
                Save
              </button>
            </div>
          </div>
          <div className="dash-settings">
            <fieldset className="dash-settings-vars">
              <legend>Variables on the bar</legend>
              {VARIABLE_NAMES.map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={(draft.variables ?? []).includes(name)}
                    onChange={() => toggleVariable(name)}
                  />
                  {VARIABLE_LABEL[name]}
                </label>
              ))}
            </fieldset>
            <div className="view-field view-field-inline">
              <label htmlFor="dash-default-time">Default time</label>
              <select
                className="menu-select"
                id="dash-default-time"
                value={draft.defaults?.time ?? TimePreset.Week}
                onChange={(event) =>
                  setDraft({ ...draft, defaults: { ...draft.defaults, time: event.target.value as TimePreset } })
                }
              >
                {Object.values(TimePreset).map((preset) => (
                  <option key={preset} value={preset}>
                    {TIME_PRESET_LABEL[preset]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <VariableBar
            values={values}
            offered={offered}
            hideNoProject={hideNoProject}
            onChange={changeVariables}
            refreshSeconds={0}
            lastRun={null}
            onRefresh={() => void refresh()}
            refreshing={refreshing}
          />
        </>
      ) : (
        <div className="sticky-bar dash-bar" data-level="1">
          <div className="sticky-bar-surface">
            <span className="dash-bar-title" aria-hidden="true">
              {spec.title}
            </span>
            <VariableBar
              values={values}
              offered={offered}
              hideNoProject={hideNoProject}
              onChange={changeVariables}
              refreshSeconds={search.refresh ?? 0}
              lastRun={lastRun}
              onRefresh={() => void refresh()}
              refreshing={refreshing}
            />
          </div>
        </div>
      )}

      <div className="dash-board">
        {spec.groups.map((group, index) => (
          <GroupSection
            key={group.id}
            dashboardId={dashboardId}
            group={group}
            index={index}
            groupCount={spec.groups.length}
            spec={spec}
            editing={editing}
            collapsed={collapseState[group.id] ?? group.collapsed ?? false}
            onCollapse={(closed) => setGroupCollapsed(group.id, closed)}
            renderWidget={renderWidget}
            onSpec={applySpec}
            onAdd={(groupId) => setEditor({ widget: null, groupId })}
            onDropEnd={(event, groupId) => dropOn(event, groupId)}
          />
        ))}
        {widgetsOf(spec).length === 0 && !editing ? (
          <div className="dash-empty">
            <LayoutDashboardIcon aria-hidden />
            <h2>This dashboard has no widgets yet</h2>
            <p>Add a widget, or ask Ask to build them: for example "Add the daily cost per model to {spec.title}".</p>
            <div className="dash-empty-actions">
              {canEdit ? (
                <button type="button" className="text-button" onClick={startEdit}>
                  <PencilIcon aria-hidden />
                  Edit the dashboard
                </button>
              ) : null}
              <button type="button" className="text-button" onClick={() => setDockOpen(true)}>
                <MessageSquareTextIcon aria-hidden />
                Ask for widgets
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {editor && draft ? (
        <WidgetEditor
          widget={editor.widget}
          groups={draft.groups}
          groupId={editor.groupId}
          values={values}
          run={(sql, current) => api.runSql(sql, current)}
          onApply={(widget, groupId) => {
            setDraft(editor.widget ? replaceWidget(draft, widget) : addWidget(draft, groupId, widget))
            setEditor(null)
          }}
          onClose={() => setEditor(null)}
        />
      ) : null}
      {dialog === 'save' && draft ? (
        <SaveDialog
          before={baseSpec}
          after={draft}
          scope={record.scope}
          mine={record.mine}
          saving={save.isPending}
          error={
            save.error && !conflict ? (save.error instanceof Error ? save.error.message : String(save.error)) : null
          }
          conflict={conflict}
          onSave={(note, scope, rebase) =>
            save.mutate({ note, scope, baseVersion: rebase ? record.version : (base?.version ?? record.version) })
          }
          onOpenNewest={() => {
            save.reset()
            setDialog(null)
            leaveEdit()
          }}
          onClose={() => {
            save.reset()
            setDialog(null)
          }}
        />
      ) : null}
      {dialog === 'delete' ? (
        <ConfirmDialog
          title={`Delete ${spec.title}?`}
          body={deleteQuestion(record.scope)}
          action="Delete"
          busy={remove.isPending}
          onConfirm={() => remove.mutate()}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'discard' ? (
        <ConfirmDialog
          title="Discard the changes?"
          body="The draft has changes that are not saved. Discard them and leave edit mode?"
          action="Discard"
          busy={false}
          onConfirm={() => {
            setDialog(null)
            leaveEdit()
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {fullscreen ? (
        <WidgetDialog
          widget={fullscreen}
          values={values}
          run={() => runQuery(fullscreen)(values)}
          onClose={() => setSearch({ widget: undefined })}
        />
      ) : null}
      <VersionHistory
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        api={api}
        demo={demo}
        dashboardId={dashboardId}
        viewing={search.version}
        canRestore={record.mine || record.scope === DashboardScope.Shared}
        onView={(version) => {
          setHistoryOpen(false)
          setSearch({ version })
        }}
        onRestore={(version) => restore.mutate(version)}
        restoring={restore.isPending}
      />
    </div>
  )
}
