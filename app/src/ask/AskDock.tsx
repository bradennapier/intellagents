import '../zod-jitless'
import './ask.css'
import { AssistantRuntimeProvider, AuiConfig, Tools, useAuiState } from '@assistant-ui/react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { ChevronLeftIcon, ListIcon } from 'lucide-react'
import { type MouseEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useExplorerAccount, type ExplorerAccount } from '../data/account'
import { useGlobalFilters } from '../data/client'
import { isTrueParam } from '../search-params'
import { usePageContext } from '../shell/agent-context'
import { DOCK_SHEET_MAX_VIEWPORT } from '../shell/dock/dock-state'
import { DockMode, getShare, loadDockThread, resetShare, setDockThread } from '../shell/dock/dock-store'
import { buildChatContext } from '../shell/dock/request-context'
import { ShareChips } from '../shell/dock/ShareChips'
import { effectiveFilters } from '../shell/filters'
import { usePhone } from '../shell/phone'
import { AskParam, withAsk } from '../shell/root-search'
import { useMediaQuery } from '../shell/useMediaQuery'
import { AskHttpError, createHttpApi } from './api'
import { AskShortcuts } from './AskShortcuts'
import { startersFor } from './starters'
import { ChatSettingsButton } from './ChatSettings'
import { useChatPreferences } from './chatSettingsStore'
import { ModelPicker } from './components/ModelPicker'
import { askModel, choiceOf } from './model-choice'
import { Thread } from './components/Thread'
import { SchemaBrowserButton } from './SchemaBrowserButton'
import { QueryHistoryButton } from './QueryHistory'
import { ThreadList, ThreadMenuContainer } from './components/ThreadList'
import { createDemoApi, DEMO_THREAD_ID } from './demo'
import { useAskRuntime } from './runtime'
import { askToolkit } from './toolkit'

/** The tool cards. The starter questions come from the open page ({@link startersFor}), so they are not part of this static config. */
const AUI_CONFIG = AuiConfig({ tools: Tools({ toolkit: askToolkit }) })

/**
 * One mount of the Ask runtime. A new `key` remounts it: the thread loads again from the server and a reply that still runs is rejoined.
 * - "Reconnect" (`errors.ts` `AskAction.Reconnect`) increments the key in {@link ReadyDock}.
 */
function AskRuntimeScope({ children, ...options }: Parameters<typeof useAskRuntime>[0] & { children: ReactNode }) {
  const runtime = useAskRuntime(options)
  return (
    <AssistantRuntimeProvider runtime={runtime} config={AUI_CONFIG}>
      {children}
    </AssistantRuntimeProvider>
  )
}

function ThreadTitle() {
  const title = useAuiState(
    (state) => state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId)?.title,
  )
  return <p className="ask-dock-title">{title || 'New thread'}</p>
}

/** A switch to another thread, or to a new one, turns both share chips on again (spec U4: a hidden context is never forgotten across threads). */
function ResetShareOnThreadChange() {
  const mainThreadId = useAuiState((state) => state.threads.mainThreadId)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    resetShare()
  }, [mainThreadId])
  return null
}

const askOf = (search: unknown) => (search as { ask?: string }).ask

/** The thread that `?ask=` names. `new` is a new thread (`undefined`). */
const threadOf = (ask: string) => (ask === AskParam.New ? undefined : ask)

interface AskDockProps {
  mode: DockMode
  /** The slot in the dock's header row (`Dock.tsx`). The thread list toggle, the thread title and the demo badge render there, so the dock has one header row. */
  headSlot: HTMLElement | null
}

/**
 * The Ask agent inside the dock: thread list, thread, share chips and composer. The dock loads it lazily on first open.
 * - Docked and sheet: the thread fills the panel; the "Threads" button in the dock header shows the list over it.
 * - Phone: the list is a second level. The header shows a back button and "Threads", and hides the "Ask" heading (`dock.css`).
 * - Expanded: the list sits beside the thread (`dock.css`).
 *
 * <agent>
 * - The dock never unmounts this component, so the runtime, the draft, the scroll position and the share chips survive every mode change.
 * - Thread id: React state here, controlled into `useRemoteThreadListRuntime` (`undefined` = a new thread). `?ask=<id>` sets it; `?ask=new` starts a new thread. When the runtime changes it (first send, a pick in the list), the expanded URL follows with `replace`.
 * - Demo mode (`?demo=1` when the dock first loads) stays for the page life: fixtures, and no stored thread id.
 * - Each send reads the filters, the page and the share chips at that moment ({@link buildChatContext}).
 * </agent>
 */
export function AskDock(props: AskDockProps) {
  const router = useRouter()
  const [demo] = useState(() => isTrueParam((router.state.location.search as Record<string, unknown>).demo))
  const account = useExplorerAccount(!demo)
  if (demo) return <SettingsDock {...props} />
  if (!account.isSuccess)
    return (
      <p role="status" className="ask-dock-status">
        {account.isError ? (
          <>
            Ask could not verify your account. Sign in and{' '}
            <button onClick={() => void account.refetch()}>try again</button>.
          </>
        ) : (
          'Checking your explorer account…'
        )}
      </p>
    )
  return <SettingsDock key={account.data.id} {...props} account={account.data} />
}

function SettingsDock(props: AskDockProps & { account?: ExplorerAccount }) {
  const saved = useChatPreferences(props.account?.id)
  if (!saved.ready)
    return (
      <p role="status" className="ask-dock-status">
        {saved.storageError ? (
          <>
            {saved.storageError} <button onClick={saved.retry}>Reload settings</button>
          </>
        ) : (
          'Loading your Ask settings…'
        )}
      </p>
    )
  return <ReadyDock {...props} saved={saved} />
}

function ReadyDock({
  mode,
  headSlot,
  account,
  saved,
}: AskDockProps & {
  account?: ExplorerAccount
  saved: ReturnType<typeof useChatPreferences>
}) {
  const router = useRouter()
  const navigate = useNavigate()
  const ask = useRouterState({ select: (state) => askOf(state.location.search) })
  const demo = !account
  const api = useMemo(() => (demo ? createDemoApi() : createHttpApi()), [demo])
  const {
    data: models = [],
    error: catalogError,
    isSuccess: catalogLoaded,
  } = useQuery({
    queryKey: ['ask-models', demo],
    queryFn: () => api.listModels(),
    enabled: mode !== DockMode.Closed,
    refetchInterval: demo ? false : 60_000,
    refetchOnWindowFocus: true,
  })
  const error = catalogError
    ? catalogError instanceof AskHttpError && catalogError.status === 503 && /not deployed/i.test(catalogError.message)
      ? 'Ask is not deployed on this server yet.'
      : catalogError instanceof AskHttpError &&
          catalogError.status === 503 &&
          /not connected/i.test(catalogError.message)
        ? catalogError.message
        : 'The model list could not refresh. Ask will try again.'
    : catalogLoaded && !models.some((item) => !item.unavailableReason)
      ? 'The model providers have no chat models available.'
      : undefined
  const { preferences, updatePreferences, storageError } = saved
  const current = askModel(models, preferences.defaultModel)
  const model = useMemo(() => current && choiceOf(current), [current])
  const modelGone =
    catalogLoaded && !!preferences.defaultModel && !current
      ? 'Your Ask model is not available now. Ask sends nothing until you choose a model.'
      : undefined
  const [threadId, setThreadId] = useState<string | undefined>(() =>
    ask ? threadOf(ask) : demo ? DEMO_THREAD_ID : loadDockThread(),
  )
  const [threadsOpen, setThreadsOpen] = useState(false)
  const [menuHost, setMenuHost] = useState<HTMLElement | null>(null)
  const threadsId = useId()
  const phone = usePhone()
  const sideBySide = useMediaQuery(`(width >= ${DOCK_SHEET_MAX_VIEWPORT}px)`) && mode === DockMode.Expanded
  const threadListVisible = threadsOpen || sideBySide
  /** Phone only: the list replaces the thread, and the header shows a back button in place of the list toggle. */
  const listLevel = phone && threadsOpen
  const toggleRef = useRef<HTMLButtonElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  /** The control that had focus leaves the DOM when the phone header switches, so focus moves to the control that replaces it. */
  const moveFocus = useRef(false)
  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    ;(listLevel ? backRef : toggleRef).current?.focus({ preventScroll: true })
  }, [listLevel, threadsOpen])
  const showThreads = (open: boolean) => {
    if (open === threadsOpen) return
    const active = document.activeElement
    moveFocus.current = phone
      ? rootRef.current?.closest('dialog')?.contains(active) === true
      : !open && threadListRef.current?.contains(active) === true
    setThreadsOpen(open)
  }

  const seenAsk = useRef(ask)
  useEffect(() => {
    if (ask === seenAsk.current) return
    seenAsk.current = ask
    if (ask !== undefined) setThreadId(threadOf(ask))
  }, [ask])

  useEffect(() => setDockThread(threadId, !demo), [threadId, demo])

  const onThreadIdChange = useCallback(
    (next: string | undefined) => {
      setThreadId(next)
      const current = askOf(router.state.location.search)
      const value = next ?? AskParam.New
      if (current === undefined || current === value) return
      seenAsk.current = value
      void navigate({
        to: '.',
        search: (previous) => withAsk(previous, value) as never,
        replace: true,
        resetScroll: false,
      })
    },
    [navigate, router],
  )

  const rootRef = useRef<HTMLDivElement>(null)
  const threadListRef = useRef<HTMLElement>(null)
  const globalFilters = useGlobalFilters()
  const page = usePageContext()
  const sendState = useRef({ globalFilters, page })
  sendState.current = { globalFilters, page }
  const getChatContext = useCallback(
    () =>
      buildChatContext({
        filters: effectiveFilters(sendState.current.globalFilters),
        context: sendState.current.page,
        share: getShare(),
      }),
    [],
  )

  /** Each Reconnect remounts {@link AskRuntimeScope} with a new key. */
  const [session, setSession] = useState(0)
  const onReconnect = useCallback(() => setSession((value) => value + 1), [])
  const starters = useMemo(() => startersFor(page), [page])

  /** "Ask about this" on a page sets a new focus chip: move focus to the composer, so the user can type at once (also when the dock was already open). */
  const seenFocus = useRef(page.focus)
  useEffect(() => {
    if (!page.focus || page.focus === seenFocus.current) return
    seenFocus.current = page.focus
    rootRef.current?.closest('dialog')?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
  }, [page.focus])

  /** The lazy load finishes after the dock opened and focused its close button. Move focus to the composer when the user is in the dock. */
  useEffect(() => {
    const dialog = rootRef.current?.closest('dialog')
    setMenuHost(dialog ?? null)
    if (dialog?.contains(document.activeElement))
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
  }, [])

  /** A pick in the list overlay (docked and sheet) shows the thread again. */
  const closeOnPick = (event: MouseEvent<HTMLElement>) => {
    if (sideBySide) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('[data-slot="aui_thread-list-item-trigger"], [data-slot="aui_thread-list-new"]'))
      showThreads(false)
  }

  return (
    <AskRuntimeScope
      key={session}
      api={api}
      accountId={account?.id}
      model={model}
      settings={preferences.settings}
      threadId={threadId}
      onThreadIdChange={onThreadIdChange}
      getChatContext={getChatContext}
      onReconnect={onReconnect}
    >
      <ResetShareOnThreadChange />
      <AskShortcuts root={rootRef} />
      <div
        ref={rootRef}
        className="ask-dock ask-shell"
        data-mode={mode}
        data-threads={threadListVisible ? 'open' : undefined}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || !threadsOpen || sideBySide) return
          event.preventDefault()
          showThreads(false)
        }}
      >
        {headSlot
          ? createPortal(
              listLevel ? (
                <>
                  <button
                    ref={backRef}
                    type="button"
                    className="icon-button ask-dock-back"
                    aria-label="Back to the thread"
                    title="Back to the thread"
                    onClick={() => showThreads(false)}
                  >
                    <ChevronLeftIcon aria-hidden />
                  </button>
                  <p className="ask-dock-title ask-dock-level">Threads</p>
                </>
              ) : (
                <>
                  <ThreadTitle />
                  <SchemaBrowserButton demo={demo} />
                  <QueryHistoryButton threadId={threadId} demo={demo} />
                  {demo ? <span className="ask-dock-demo">Demo data</span> : null}
                  <button
                    ref={toggleRef}
                    type="button"
                    className="icon-button ask-dock-threads-toggle"
                    aria-label="Threads"
                    title="Threads"
                    aria-expanded={threadsOpen}
                    aria-controls={threadsId}
                    onClick={() => showThreads(!threadsOpen)}
                  >
                    <ListIcon aria-hidden />
                  </button>
                </>
              ),
              headSlot,
            )
          : null}
        <aside
          ref={threadListRef}
          id={threadsId}
          className="ask-dock-threads ask-thread-list"
          aria-label="Threads"
          inert={!threadListVisible}
          data-keep-scroll='[data-slot="aui_thread-list-item"]'
          onClick={closeOnPick}
        >
          <ThreadMenuContainer.Provider value={menuHost}>
            <ThreadList />
          </ThreadMenuContainer.Provider>
        </aside>
        <div className="ask-dock-chat" inert={threadsOpen && !sideBySide}>
          {storageError && <p role="alert">{storageError}</p>}
          {error || modelGone ? (
            <p role="alert" className="border-b bg-destructive/10 px-4 py-2 text-md text-destructive">
              {error ?? modelGone}
            </p>
          ) : null}
          <div className="ask-chat-pane">
            <Thread
              starters={starters}
              composerTop={<ShareChips />}
              composerStart={
                <>
                  <ModelPicker
                    disabled={saved.saving}
                    models={models}
                    value={model ?? (catalogLoaded ? preferences.defaultModel : undefined)}
                    onChange={(defaultModel) => updatePreferences({ ...preferences, defaultModel })}
                  />
                  <ChatSettingsButton
                    account={account}
                    revision={saved.revision}
                    legacy={saved.legacy}
                    saving={saved.saving}
                    demo={demo}
                    models={models}
                    preferences={preferences}
                    onChange={updatePreferences}
                    storageError={storageError}
                  />
                </>
              }
            />
          </div>
        </div>
      </div>
    </AskRuntimeScope>
  )
}
