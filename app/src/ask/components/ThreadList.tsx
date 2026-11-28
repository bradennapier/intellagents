import { createContext, useContext } from 'react'

import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '../../lib/utils'
import {
  AuiIf,
  ThreadListItemMorePrimitive,
  ThreadListItemPrimitive,
  ThreadListPrimitive,
  useAui,
  useAuiState,
} from '@assistant-ui/react'
import {
  ArchiveIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  UsersIcon,
} from 'lucide-react'
import {
  forwardRef,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type FC,
} from 'react'
import { ThreadOwnership, ThreadScope } from '../../../shared/threads'
import { threadAccessOf, type ThreadAccess } from '../adapters'

/**
 * Thread list, vendored from the assistant-ui registry component `thread-list` (r.assistant-ui.com/thread-list.json, for `@assistant-ui/react` 0.15.36).
 * - Changes: relative imports, the Ask labels, the last-activity time on each row, and the thread scope (a shared mark, "Share with every account" and "Make private"). Archived threads stay out of the list, as in the registry.
 * - No list motion: rows change at once.
 */
export const ThreadList: FC = () => {
  const [search, setSearch] = useState('')
  const hasThreads = useAuiState((s) => s.threads.threadIds.length > 0)

  return (
    <ThreadListRoot>
      <ThreadListNew />
      {hasThreads && <ThreadListSearch value={search} onValueChange={setSearch} />}
      <ThreadListItems searchQuery={hasThreads ? search : ''} />
    </ThreadListRoot>
  )
}

export const ThreadListSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<typeof Input>, 'value' | 'onChange'> & {
    value: string
    onValueChange: (value: string) => void
  }
>(({ className, value, onValueChange, ...props }, ref) => {
  return (
    <div data-slot="aui_thread-list-search" className="relative px-0.5 py-1">
      <SearchIcon
        data-slot="aui_thread-list-search-icon"
        className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
      />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-label="Search threads"
        placeholder="Search threads"
        className={cn('h-7 ps-8 text-md', className)}
        {...props}
      />
    </div>
  )
})

ThreadListSearch.displayName = 'ThreadListSearch'

export const ThreadListRoot: FC<ComponentPropsWithoutRef<typeof ThreadListPrimitive.Root>> = ({
  className,
  ...props
}) => {
  return (
    <ThreadListPrimitive.Root
      data-slot="aui_thread-list-root"
      className={cn('flex flex-col gap-0.5', className)}
      {...props}
    />
  )
}

export const ThreadListItems: FC<ComponentPropsWithoutRef<'div'> & { searchQuery?: string }> = ({
  className,
  searchQuery = '',
  ...props
}) => {
  return (
    <div data-slot="aui_thread-list-items" className={cn('flex flex-col gap-0.5', className)} {...props}>
      <AuiIf condition={(s) => s.threads.isLoading}>
        <ThreadListSkeleton />
      </AuiIf>
      <AuiIf condition={(s) => !s.threads.isLoading}>
        <ThreadListItemGroups searchQuery={searchQuery} />
      </AuiIf>
    </div>
  )
}

const dateGroupLabel = (date: Date | undefined, startOfToday: number, startOfYesterday: number): string => {
  if (!date || date.getTime() >= startOfToday) return 'Today'
  if (date.getTime() >= startOfYesterday) return 'Yesterday'
  return 'Earlier'
}

const startOfLocalDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

const subscribeToNextDay = (onDayChange: () => void) => {
  let timeout: number
  const scheduleNextDay = () => {
    const now = new Date()
    const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
    timeout = window.setTimeout(() => {
      onDayChange()
      scheduleNextDay()
    }, startOfTomorrow - now.getTime())
  }
  scheduleNextDay()
  return () => window.clearTimeout(timeout)
}

const getStartOfToday = () => startOfLocalDay(new Date())

// A server render and hydration see no day start, so a prerender never reads
// the clock; a client-only mount groups on its first render.
const getServerStartOfToday = () => undefined

const useStartOfToday = () =>
  useSyncExternalStore<number | undefined>(subscribeToNextDay, getStartOfToday, getServerStartOfToday)

export type ThreadListGroup = { label: string; indices: number[] }

/**
 * Filters the thread list by title and buckets the matches by last activity
 * (Today, Yesterday, Earlier). `groups` is null when no thread carries a date
 * or while the local day start is unknown during server render and hydration,
 * in which case `filteredIndices` keeps the runtime order.
 */
export const useThreadListGroups = (searchQuery = '') => {
  const threadIds = useAuiState((s) => s.threads.threadIds)
  const threadItems = useAuiState((s) => s.threads.threadItems)

  const query = searchQuery.trim().toLowerCase()
  const startOfToday = useStartOfToday()

  return useMemo(() => {
    const itemsById = new Map(threadItems.map((item) => [item.id, item]))
    const dates = threadIds.map((id) => itemsById.get(id)?.lastMessageAt)
    const filteredIndices = threadIds
      .map((id, index) => ({ id, index }))
      .filter(({ id }) => !query || (itemsById.get(id)?.title || 'New thread').toLowerCase().includes(query))
      .map(({ index }) => index)
    if (startOfToday === undefined || !filteredIndices.some((index) => dates[index])) {
      return { threadIds, filteredIndices, groups: null }
    }

    const yesterday = new Date(startOfToday)
    yesterday.setDate(yesterday.getDate() - 1)
    const startOfYesterday = yesterday.getTime()
    const time = (index: number) => dates[index]?.getTime() ?? Number.MAX_SAFE_INTEGER
    const sorted = [...filteredIndices].sort((a, b) => time(b) - time(a))

    const result: ThreadListGroup[] = []
    for (const index of sorted) {
      const label = dateGroupLabel(dates[index], startOfToday, startOfYesterday)
      const lastGroup = result[result.length - 1]
      if (lastGroup?.label === label) {
        lastGroup.indices.push(index)
      } else {
        result.push({ label, indices: [index] })
      }
    }
    return { threadIds, filteredIndices, groups: result }
  }, [threadIds, threadItems, query, startOfToday])
}

const ThreadListItemGroups: FC<{ searchQuery?: string }> = ({ searchQuery = '' }) => {
  const { threadIds, filteredIndices, groups } = useThreadListGroups(searchQuery)
  const query = searchQuery.trim()

  if (query && filteredIndices.length === 0) {
    return (
      <div data-slot="aui_thread-list-empty" className="text-muted-foreground px-2 py-4 text-md">
        No threads found
      </div>
    )
  }

  if (!groups) {
    return filteredIndices.map((index) => (
      <ThreadListPrimitive.ItemByIndex key={threadIds[index]} index={index} components={{ ThreadListItem }} />
    ))
  }

  return groups.map((group) => (
    <Fragment key={group.label}>
      <div data-slot="aui_thread-list-group-label" className="text-muted-foreground px-2 pt-3 pb-1 text-xs font-medium">
        {group.label}
      </div>
      {group.indices.map((index) => (
        <ThreadListPrimitive.ItemByIndex key={threadIds[index]} index={index} components={{ ThreadListItem }} />
      ))}
    </Fragment>
  ))
}

export const ThreadListNew = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { labelClassName?: string }
>(({ className, labelClassName, children, ...props }, ref) => {
  return (
    <ThreadListPrimitive.New asChild>
      <Button
        ref={ref}
        variant="ghost"
        data-slot="aui_thread-list-new"
        className={cn(
          'hover:bg-muted data-active:bg-muted h-7 justify-start gap-2 rounded-md px-2 text-md font-normal',
          className,
        )}
        {...props}
      >
        {children ?? (
          <>
            <PlusIcon data-slot="aui_thread-list-new-icon" className="size-4 shrink-0" />
            <span data-slot="aui_thread-list-new-label" className={cn('whitespace-nowrap', labelClassName)}>
              New thread
            </span>
          </>
        )}
      </Button>
    </ThreadListPrimitive.New>
  )
})

ThreadListNew.displayName = 'ThreadListNew'

const ThreadListSkeleton: FC = () => {
  return (
    <div role="status" aria-label="Loading the threads." className="flex flex-col gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-slot="aui_thread-list-skeleton-wrapper"
          className="flex h-7 items-center px-2"
        >
          <Skeleton data-slot="aui_thread-list-skeleton" className="h-3.5 w-full" />
        </div>
      ))}
    </div>
  )
}

/** The second step that a row shows in place of its title. */
const RowConfirm = {
  /** "Delete for everyone?" or "Delete this thread?". */
  Delete: 'delete',
  /** "Share with all?": a shared thread shows its messages and tool results to every account. */
  Share: 'share',
} as const
type RowConfirm = (typeof RowConfirm)[keyof typeof RowConfirm]

export const ThreadListItem: FC = () => {
  const isRunning = useAuiState((s) => s.threadListItem.isRunning)
  const access = threadAccessOf(useAuiState((s) => s.threadListItem.custom))
  const [isRenaming, setIsRenaming] = useState(false)
  const [confirm, setConfirm] = useState<RowConfirm | undefined>(undefined)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)

  useEffect(() => {
    if (isRenaming || confirm || !restoreFocusRef.current) return
    restoreFocusRef.current = false
    triggerRef.current?.focus()
  }, [isRenaming, confirm])
  const closeConfirm = () => {
    setConfirm(undefined)
    restoreFocusRef.current = true
  }

  return (
    <ThreadListItemPrimitive.Root
      data-slot="aui_thread-list-item"
      className="ask-thread-row group hover:bg-muted focus-visible:bg-muted data-active:bg-muted has-focus-visible:bg-muted has-data-[state=open]:bg-muted relative flex h-7 items-center rounded-md focus-visible:outline-none"
    >
      {confirm === RowConfirm.Delete ? (
        <ThreadListItemConfirmDelete shared={access.scope === ThreadScope.Shared} onCancel={closeConfirm} />
      ) : confirm === RowConfirm.Share ? (
        <ThreadListItemConfirmShare onDone={closeConfirm} />
      ) : isRenaming ? (
        <ThreadListItemRename
          onDone={(restoreFocus) => {
            restoreFocusRef.current = restoreFocus
            setIsRenaming(false)
          }}
        />
      ) : (
        <ThreadListItemPrimitive.Trigger
          ref={triggerRef}
          data-slot="aui_thread-list-item-trigger"
          className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center rounded-md px-2 text-start text-md outline-none group-hover:pe-9 group-has-focus-visible:pe-9 group-has-data-[state=open]:pe-9 group-data-active:pe-9 focus-visible:ring-1"
        >
          {isRunning && (
            <Loader2Icon
              aria-hidden
              data-slot="aui_thread-list-item-running"
              className="text-muted-foreground me-1.5 size-3.5 shrink-0 animate-spin"
            />
          )}
          <span data-slot="aui_thread-list-item-title" className="min-w-0 flex-1 truncate">
            <ThreadListItemPrimitive.Title fallback="New thread" />
          </span>
          {access.scope === ThreadScope.Shared && <ThreadListItemShared ownership={access.ownership} />}
          <ThreadListItemTime />
          {isRunning && <span className="sr-only">Running</span>}
        </ThreadListItemPrimitive.Trigger>
      )}
      {!confirm && (
        <ThreadListItemMore
          access={access}
          onRename={() => setIsRenaming(true)}
          onShare={() => setConfirm(RowConfirm.Share)}
          onDelete={() => setConfirm(RowConfirm.Delete)}
        />
      )}
    </ThreadListItemPrimitive.Root>
  )
}

/** The mark of a shared thread on its row. A private thread has no mark: private is the default. */
const ThreadListItemShared: FC<{ ownership: ThreadOwnership }> = ({ ownership }) => {
  const label = ownership === ThreadOwnership.Other ? 'Shared by another account' : 'Shared with every account'
  return (
    <span className="text-muted-foreground ms-1.5 inline-flex shrink-0" title={label}>
      <UsersIcon aria-hidden className="size-3.5" />
      <span className="sr-only">{label}.</span>
    </span>
  )
}

const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayOfYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

/** Last activity of the row's thread: the time of day for today, else the date. Hidden while the row shows its menu button. */
const ThreadListItemTime: FC = () => {
  const date = useAuiState((s) => s.threads.threadItems.find((item) => item.id === s.threadListItem.id)?.lastMessageAt)
  const startOfToday = useStartOfToday()
  if (!date) return null
  return (
    <time
      dateTime={date.toISOString()}
      className="text-muted-foreground ms-2 shrink-0 text-xs tabular-nums group-hover:invisible group-has-focus-visible:invisible group-has-data-[state=open]:invisible group-data-active:invisible"
    >
      {startOfToday !== undefined && date.getTime() >= startOfToday ? timeOfDay.format(date) : dayOfYear.format(date)}
    </time>
  )
}

const ThreadListItemRename: FC<{
  onDone: (restoreFocus: boolean) => void
}> = ({ onDone }) => {
  const aui = useAui()
  const title = useAuiState((s) => s.threadListItem.title) ?? ''
  const [value, setValue] = useState(title)
  const inputRef = useRef<HTMLInputElement>(null)
  const settledRef = useRef(false)

  useEffect(() => {
    inputRef.current?.select()
  }, [])

  const commit = (restoreFocus: boolean) => {
    if (settledRef.current) return
    settledRef.current = true

    const next = value.trim()
    if (!next || next === title) {
      onDone(restoreFocus)
      return
    }

    // Deferred so a synchronous throw lands on the rejection path too.
    Promise.resolve()
      .then(() => aui.threadListItem.rename(next))
      .then(
        () => onDone(restoreFocus),
        () => {
          settledRef.current = false
          if (restoreFocus) inputRef.current?.focus()
        },
      )
  }

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onDone(true)
  }

  return (
    <Input
      ref={inputRef}
      autoFocus
      data-slot="aui_thread-list-item-rename"
      aria-label="Rename thread"
      value={value}
      className="h-7 min-w-0 flex-1 ps-2.5 pe-9 text-md"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          cancel()
        }
      }}
    />
  )
}

/**
 * The second step of a delete: the row asks first. A shared thread asks "Delete for everyone?", because a delete removes it for every account.
 * - Focus starts on Cancel, so a second Enter does not delete. Escape cancels.
 */
const ThreadListItemConfirmDelete: FC<{ shared: boolean; onCancel: () => void }> = ({ shared, onCancel }) => {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
  }, [])
  return (
    <div
      role="group"
      aria-label="Delete this thread?"
      data-slot="aui_thread-list-item-confirm"
      className="ask-thread-confirm"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
    >
      {shared ? (
        <span
          className="ask-thread-confirm-text"
          title="Every account sees this thread. A delete removes it for all of them."
        >
          Delete for everyone?
        </span>
      ) : (
        <span className="ask-thread-confirm-text" title="Only you see this thread. A delete removes it.">
          Delete this thread?
        </span>
      )}
      <Button ref={cancelRef} variant="ghost" size="sm" onClick={onCancel}>
        Cancel
      </Button>
      <ThreadListItemPrimitive.Delete asChild>
        <Button variant="destructive" size="sm">
          Delete
        </Button>
      </ThreadListItemPrimitive.Delete>
    </div>
  )
}

/**
 * The second step of "Share with every account": every account then sees the messages and tool results of the thread, also the results from connected services.
 * - Focus starts on Cancel. Escape cancels. "Make private" needs no second step.
 */
const ThreadListItemConfirmShare: FC<{ onDone: () => void }> = ({ onDone }) => {
  const aui = useAui()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
  }, [])
  const share = () => {
    const custom = aui.threadListItem.getState().custom
    aui.threadListItem.updateCustom({ ...custom, scope: ThreadScope.Shared })
    onDone()
  }
  return (
    <div
      role="group"
      aria-label="Share this thread with every account?"
      data-slot="aui_thread-list-item-confirm"
      data-tone="share"
      className="ask-thread-confirm"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onDone()
      }}
    >
      <span
        className="ask-thread-confirm-text"
        title="Every account then sees its messages and tool results, also the results from connected services."
      >
        Share with all?
      </span>
      <Button ref={cancelRef} variant="ghost" size="sm" onClick={onDone}>
        Cancel
      </Button>
      <Button size="sm" onClick={share}>
        Share
      </Button>
    </div>
  )
}

/**
 * Where thread menus render. The mobile drawer is a native modal `<dialog>`, so a menu portalled to `document.body`
 * sits behind its backdrop in the inert page; the drawer provides itself here. Elsewhere the menu uses the default.
 */
export const ThreadMenuContainer = createContext<HTMLElement | null>(null)

/**
 * The row menu. The scope items show only to the account that started the thread, and Delete hides for a thread of another account: the server refuses both (`server/store.ts`).
 */
const ThreadListItemMore: FC<{
  access: ThreadAccess
  onRename: () => void
  onShare: () => void
  onDelete: () => void
}> = ({ access, onRename, onShare, onDelete }) => {
  const container = useContext(ThreadMenuContainer)
  const aui = useAui()
  const mine = access.ownership === ThreadOwnership.Mine
  const makePrivate = () => {
    const custom = aui.threadListItem.getState().custom
    aui.threadListItem.updateCustom({ ...custom, scope: ThreadScope.Private })
  }
  return (
    <ThreadListItemMorePrimitive.Root sharedFocusGroup>
      <ThreadListItemMorePrimitive.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-slot="aui_thread-list-item-more"
          className="data-[state=open]:bg-accent absolute end-1.5 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 group-data-active:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontalIcon className="size-3.5" />
          <span className="sr-only">More options</span>
        </Button>
      </ThreadListItemMorePrimitive.Trigger>
      <ThreadListItemMorePrimitive.Content
        portalProps={container ? { container } : {}}
        side="right"
        align="start"
        sideOffset={6}
        data-slot="aui_thread-list-item-more-content"
        className="overlay-surface text-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-32 overflow-hidden rounded-lg p-1"
      >
        <ThreadListItemMorePrimitive.Item
          data-slot="aui_thread-list-item-more-item"
          className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-md px-2 py-1 text-md outline-none select-none"
          onSelect={onRename}
        >
          <PencilIcon className="size-4" />
          Rename
        </ThreadListItemMorePrimitive.Item>
        <ThreadListItemPrimitive.Archive asChild>
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-md px-2 py-1 text-md outline-none select-none"
          >
            <ArchiveIcon className="size-4" />
            Archive
          </ThreadListItemMorePrimitive.Item>
        </ThreadListItemPrimitive.Archive>
        {mine && (
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-md px-2 py-1 text-md outline-none select-none"
            onSelect={access.scope === ThreadScope.Private ? onShare : makePrivate}
          >
            {access.scope === ThreadScope.Private ? <UsersIcon className="size-4" /> : <LockIcon className="size-4" />}
            {access.scope === ThreadScope.Private ? 'Share with every account…' : 'Make private'}
          </ThreadListItemMorePrimitive.Item>
        )}
        {access.ownership !== ThreadOwnership.Other && (
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive flex items-center gap-2 rounded-md px-2 py-1 text-md outline-none select-none"
            onSelect={onDelete}
          >
            <TrashIcon className="size-4" />
            Delete…
          </ThreadListItemMorePrimitive.Item>
        )}
      </ThreadListItemMorePrimitive.Content>
    </ThreadListItemMorePrimitive.Root>
  )
}
