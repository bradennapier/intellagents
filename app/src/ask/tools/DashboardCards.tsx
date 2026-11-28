/**
 * @packageDocumentation
 * The Ask cards of the dashboard tools (spec `combined-explorer` WS5): list, read, create, update, delete, restore and change a shared dashboard.
 * - A write card says who will see the change before the approval: private (only the owner) or shared (every account).
 * - A finished write marks every dashboard read stale, so an open dashboard page, its list and the rail pins load the new version.
 * - An update card reads the version that the change starts from, so it names the dashboard, its owner and each widget by title before the approval.
 *
 * <agent>The tool inputs are `shared/dashboard.ts` (`createDashboardDefinition`, `updateDashboardInputSchema`). The labels are pure functions, so `panel-cards.test.ts` checks them without the chat provider. The card head and the status chip are `ToolCard.tsx` (Ask area).</agent>
 */
import type { ToolCallMessagePartComponent, ToolCallMessagePartProps } from '@assistant-ui/react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from 'lucide-react'
import { type ReactNode, useEffect, useMemo } from 'react'
import { z } from 'zod'
import {
  AskChange,
  type AskChangeInput,
  DashboardScope,
  dashboardWriteOutputSchema,
  type WidgetInput,
  WIDGET_KIND_LABEL,
  widgetsOf,
} from '../../../shared/dashboard'
import { queryClient } from '../../data/client'
import { createHttpDashboardsApi, dashboardKeys } from '../../views/dashboards/api'
import { ApprovalControls } from './ApprovalControls'
import { CardTone, errorText, MetaChip, SqlWithCopy, toneOf, ToolCard } from './ToolCard'

/**
 * The words for a scope in a card.
 */
export function scopeSentence(scope: unknown): string {
  return scope === DashboardScope.Shared
    ? 'Shared: every account sees this dashboard and its data.'
    : 'Private: only your account sees this dashboard.'
}

/**
 * The label of a write card from its state.
 */
export function writeLabel(action: string, state: { rejected: boolean; done: boolean }): string {
  if (state.rejected) return `${action} rejected`
  if (state.done) return `${action} saved`
  return action
}

/**
 * One line for each Ask change: "Add key number: Cost per day", "Remove "About"".
 * - `titles`: widget ID to title in the version that the change starts from. A widget that the map does not have shows its ID.
 */
export function changeText(change: AskChangeInput, titles: ReadonlyMap<string, string> = new Map()): string {
  const name = (id: string) => {
    const title = titles.get(id)
    return title ? `"${title}"` : id
  }
  switch (change.op) {
    case AskChange.AddWidget:
      return `Add ${WIDGET_KIND_LABEL[change.widget.kind].toLowerCase()}: ${change.widget.title}${change.widget.group ? ` (group ${change.widget.group})` : ''}`
    case AskChange.ReplaceWidget:
      return `Replace ${name(change.widget_id)} with ${WIDGET_KIND_LABEL[change.widget.kind].toLowerCase()}: ${change.widget.title}`
    case AskChange.RemoveWidget:
      return `Remove ${name(change.widget_id)}`
    case AskChange.MoveWidget:
      return `Move ${name(change.widget_id)}${change.group ? ` to group ${change.group}` : ''}${change.position !== undefined ? ` at place ${change.position + 1}` : ''}`
    case AskChange.RenameGroup:
      return `Rename group ${change.group} to ${change.new_title}`
  }
}

const Body = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-2 text-md text-ink-2">{children}</div>
)
const Failure = ({ result }: { result: unknown }) => (
  <p className="text-md text-destructive">{errorText(result) ?? 'The call failed.'}</p>
)

/**
 * Marks the dashboard reads stale once, after a write finished.
 */
function useRefreshDashboards(done: boolean, id: string | undefined) {
  useEffect(() => {
    if (done && id) void queryClient.invalidateQueries({ queryKey: ['dashboards'] }, { cancelRefetch: false })
  }, [done, id])
}

/**
 * The link to a written dashboard.
 */
function OpenLink({ dashboardId }: { dashboardId: string }) {
  return (
    <Link
      to="/dashboards/$dashboardId"
      params={{ dashboardId }}
      className="inline-flex w-fit items-center gap-1 text-md font-medium text-accent hover:underline"
    >
      Open the dashboard <ArrowUpRightIcon aria-hidden className="size-4" />
    </Link>
  )
}

/**
 * The widgets of a create call, each with its SQL behind a disclosure.
 */
function WidgetList({ widgets }: { widgets: readonly Partial<WidgetInput>[] }) {
  return (
    <ol className="ms-5 flex list-decimal flex-col gap-2">
      {widgets.map((widget, index) => (
        <li key={index} className="min-w-0 break-words">
          <details className="disclose group">
            <summary className="flex min-h-9 cursor-pointer items-center gap-2 rounded-sm px-1">
              <ChevronRightIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
              />
              <span>{widget.title || `Widget ${index + 1}`}</span>
              {widget.kind ? (
                <span className="text-xs text-muted-foreground">{WIDGET_KIND_LABEL[widget.kind]}</span>
              ) : null}
            </summary>
            {'sql' in widget && typeof widget.sql === 'string' ? (
              <SqlWithCopy sql={widget.sql} highlight={false} />
            ) : null}
            {'markdown' in widget && typeof widget.markdown === 'string' ? (
              <p className="whitespace-pre-wrap px-1 text-sm">{widget.markdown}</p>
            ) : null}
          </details>
        </li>
      ))}
    </ol>
  )
}

const listOutputSchema = z.looseObject({
  dashboards: z.array(
    z.looseObject({
      dashboard_id: z.string(),
      title: z.string(),
      scope: z.string(),
      owner_name: z.string(),
      owned_by_you: z.boolean(),
    }),
  ),
  older_panel_groups: z.array(z.looseObject({ name: z.string() })).optional(),
})

export const ListDashboardsCard: ToolCallMessagePartComponent<{ query?: string }, unknown> = (part) => {
  const list = listOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  return (
    <ToolCard
      icon={LayoutDashboardIcon}
      kind="Dashboards"
      title={part.args.query ? `Find "${part.args.query}"` : 'Every dashboard'}
      tone={tone}
      meta={list ? <MetaChip>{list.dashboards.length} found</MetaChip> : null}
    >
      {tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : list ? (
        <ul className="flex flex-col gap-1 text-md">
          {list.dashboards.map((item) => (
            <li key={item.dashboard_id} className="flex flex-wrap items-baseline gap-2">
              <Link
                to="/dashboards/$dashboardId"
                params={{ dashboardId: item.dashboard_id }}
                className="font-medium text-accent hover:underline"
              >
                {item.title}
              </Link>
              <span className="text-xs text-muted-foreground">
                {item.scope === DashboardScope.Shared ? 'Shared' : 'Private'}
                {item.owned_by_you ? '' : `, owner ${item.owner_name || 'another account'}`}
              </span>
            </li>
          ))}
          {list.older_panel_groups?.length ? (
            <li className="text-xs text-muted-foreground">{list.older_panel_groups.length} older panel groups</li>
          ) : null}
        </ul>
      ) : (
        <p>Reading the dashboards.</p>
      )}
    </ToolCard>
  )
}

const readOutputSchema = z.looseObject({
  title: z.string(),
  version: z.number(),
  scope: z.string(),
  owner_name: z.string(),
  owned_by_you: z.boolean(),
  groups: z.array(z.looseObject({ widgets: z.array(z.unknown()) })),
})

export const ReadDashboardCard: ToolCallMessagePartComponent<{ dashboard_id?: string; version?: number }, unknown> = (
  part,
) => {
  const read = readOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  const widgets = read?.groups.reduce((sum, group) => sum + group.widgets.length, 0) ?? 0
  return (
    <ToolCard
      icon={LayoutDashboardIcon}
      kind="Dashboard read"
      title={read?.title ?? part.args.dashboard_id ?? 'Dashboard'}
      tone={tone}
      meta={read ? <MetaChip>Version {read.version}</MetaChip> : null}
    >
      {tone === CardTone.Failed ? (
        <Failure result={part.result} />
      ) : read ? (
        <Body>
          <p className="text-xs text-muted-foreground">
            {widgets} widgets. {read.scope === DashboardScope.Shared ? 'Shared' : 'Private'}
            {read.owned_by_you ? ', owned by you.' : `, owned by ${read.owner_name || 'another account'}.`}
          </p>
          {part.args.dashboard_id ? <OpenLink dashboardId={part.args.dashboard_id} /> : null}
        </Body>
      ) : (
        <p>Reading the dashboard.</p>
      )}
    </ToolCard>
  )
}

type CreateArgs = { title?: string; description?: string; scope?: string; widgets?: Partial<WidgetInput>[] }

export const CreateDashboardCard: ToolCallMessagePartComponent<CreateArgs, unknown> = (part) => {
  const saved = dashboardWriteOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  const rejected = part.approval?.approved === false
  const widgets = Array.isArray(part.args.widgets)
    ? part.args.widgets.filter((widget) => widget && typeof widget === 'object')
    : []
  useRefreshDashboards(tone === CardTone.Done, saved?.dashboardId)
  return (
    <ToolCard
      icon={LayoutDashboardIcon}
      kind={writeLabel('New dashboard', { rejected, done: !!saved })}
      title={saved?.title ?? part.args.title ?? 'Dashboard'}
      tone={tone}
      meta={<MetaChip>{part.args.scope === DashboardScope.Shared ? 'Shared' : 'Private'}</MetaChip>}
      actions={
        <ApprovalControls
          part={part}
          description={`Review each query before Ask saves the dashboard. ${scopeSentence(part.args.scope)}`}
        />
      }
    >
      <Body>
        {tone === CardTone.Failed ? <Failure result={part.result} /> : null}
        <p className="text-xs text-muted-foreground">{scopeSentence(part.args.scope)}</p>
        {typeof part.args.description === 'string' ? <p className="break-words">{part.args.description}</p> : null}
        {saved ? (
          <OpenLink dashboardId={saved.dashboardId} />
        ) : !rejected && widgets.length > 0 ? (
          <WidgetList widgets={widgets} />
        ) : null}
      </Body>
    </ToolCard>
  )
}

export type UpdateArgs = {
  dashboard_id?: string
  base_version?: number
  note?: string
  changes?: AskChangeInput[]
  scope?: string
  title?: string
  variables?: string[]
  default_time?: string
  restore_version?: number
}

/**
 * The lines of an update input: each change, then the dashboard fields. `titles` names widgets by title ({@link changeText}).
 */
export function updateLines(args: UpdateArgs, titles: ReadonlyMap<string, string> = new Map()): string[] {
  const lines = (Array.isArray(args.changes) ? args.changes : []).flatMap((change) => {
    try {
      return [changeText(change, titles)]
    } catch {
      return []
    }
  })
  if (args.title) lines.push(`Rename the dashboard to ${args.title}`)
  if (args.variables) lines.push(`Variables: ${args.variables.length ? args.variables.join(', ') : 'none'}`)
  if (args.default_time) lines.push(`Default time: ${args.default_time}`)
  if (args.scope)
    lines.push(
      args.scope === DashboardScope.Shared
        ? 'Make it shared: every account will see it'
        : 'Make it private: only the owner will see it',
    )
  if (args.restore_version) lines.push(`Restore version ${args.restore_version}`)
  return lines
}

/**
 * The widgets that an update adds or puts in place of another, so the user can read their SQL or Markdown before the approval.
 */
function newWidgets(args: UpdateArgs): Partial<WidgetInput>[] {
  return (Array.isArray(args.changes) ? args.changes : []).flatMap((change) =>
    (change?.op === AskChange.AddWidget || change?.op === AskChange.ReplaceWidget) &&
    change.widget &&
    typeof change.widget === 'object'
      ? [change.widget]
      : [],
  )
}

/**
 * The client of the update cards. A read only, so it needs no expected-account header.
 */
const cardsApi = createHttpDashboardsApi()

/**
 * The version that an update starts from: its title, its owner and its widget titles. It loads only while the call waits or runs, so an old card in a thread sends no request.
 */
function useBaseDashboard(args: UpdateArgs, active: boolean) {
  const id = typeof args.dashboard_id === 'string' ? args.dashboard_id : ''
  const version = typeof args.base_version === 'number' ? args.base_version : undefined
  const read = useQuery({
    queryKey: dashboardKeys.one(false, id, version),
    queryFn: () => cardsApi.get(id, version),
    enabled: active && id !== '',
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const titles = useMemo(
    () => new Map((read.data ? widgetsOf(read.data.spec) : []).map((widget) => [widget.id, widget.title])),
    [read.data],
  )
  return { dashboard: read.data, titles }
}

function UpdateBody({
  args,
  saved,
  failed,
  result,
  titles,
}: {
  args: UpdateArgs
  saved: z.infer<typeof dashboardWriteOutputSchema> | undefined
  failed: boolean
  result: unknown
  titles: ReadonlyMap<string, string>
}) {
  const lines = updateLines(args, titles)
  const widgets = newWidgets(args)
  return (
    <Body>
      {failed ? <Failure result={result} /> : null}
      {args.note ? <p className="break-words">{args.note}</p> : null}
      {lines.length ? (
        <ul className="ms-5 list-disc text-sm">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {!saved && widgets.length > 0 ? <WidgetList widgets={widgets} /> : null}
      {saved ? <OpenLink dashboardId={saved.dashboardId} /> : null}
    </Body>
  )
}

/**
 * The shared form of the two update cards.
 * - While the call waits for approval, the change list shows under the closed card next to Approve and Reject, so the user sees what they approve without a click.
 */
function UpdateCard({
  part,
  icon,
  kind,
  shared,
  describe,
}: {
  part: ToolCallMessagePartProps<UpdateArgs, unknown>
  icon: typeof LayoutDashboardIcon
  kind: string
  /**
   * The card of `change_shared_dashboard`: it names the owner before the approval.
   */
  shared: boolean
  describe: (target: { title: string; owner: string; version: string }) => string
}) {
  const saved = dashboardWriteOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  const rejected = part.approval?.approved === false
  const pending = tone === CardTone.NeedsApproval
  const { dashboard, titles } = useBaseDashboard(part.args, !rejected && part.result === undefined)
  useRefreshDashboards(tone === CardTone.Done, saved?.dashboardId)
  const title = saved?.title ?? dashboard?.spec.title ?? part.args.dashboard_id ?? 'Dashboard'
  const owner = saved?.ownerName ?? dashboard?.ownerName
  const body = (
    <UpdateBody args={part.args} saved={saved} failed={tone === CardTone.Failed} result={part.result} titles={titles} />
  )
  const target = {
    title: dashboard ? `"${dashboard.spec.title}"` : (part.args.dashboard_id ?? 'the dashboard'),
    owner: owner || 'another account',
    version: part.args.base_version ? `version ${part.args.base_version}` : 'the newest version',
  }
  return (
    <ToolCard
      icon={icon}
      kind={writeLabel(kind, { rejected, done: !!saved })}
      title={title}
      tone={tone}
      meta={
        <>
          {shared && owner ? <MetaChip>Owner {owner}</MetaChip> : null}
          {saved ? (
            <MetaChip>Version {saved.version}</MetaChip>
          ) : part.args.base_version ? (
            <MetaChip>From version {part.args.base_version}</MetaChip>
          ) : null}
        </>
      }
      actions={
        <>
          {pending ? <div className="border-t px-3 py-2">{body}</div> : null}
          <ApprovalControls part={part} description={describe(target)} />
        </>
      }
    >
      {pending ? null : body}
    </ToolCard>
  )
}

export const UpdateDashboardCard: ToolCallMessagePartComponent<UpdateArgs, unknown> = (part) => (
  <UpdateCard
    part={part}
    icon={LayoutDashboardIcon}
    kind="Dashboard change"
    shared={false}
    describe={(target) =>
      `Change ${target.title} from ${target.version}. Review the change before Ask saves a new version. The history keeps the old version.`
    }
  />
)

export const ChangeSharedDashboardCard: ToolCallMessagePartComponent<UpdateArgs, unknown> = (part) => (
  <UpdateCard
    part={part}
    icon={ShieldAlertIcon}
    kind="Shared dashboard change"
    shared
    describe={(target) =>
      `Change the shared dashboard ${target.title}, owned by ${target.owner}, from ${target.version}. Every account and the owner will see the change. The history keeps the old version.`
    }
  />
)

export const DeleteDashboardCard: ToolCallMessagePartComponent<
  { dashboard_id?: string; title?: string; note?: string },
  unknown
> = (part) => {
  const saved = dashboardWriteOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  useRefreshDashboards(tone === CardTone.Done, saved?.dashboardId)
  return (
    <ToolCard
      icon={Trash2Icon}
      kind={
        part.approval?.approved === false
          ? 'Dashboard delete rejected'
          : saved
            ? 'Dashboard deleted'
            : 'Dashboard delete'
      }
      title={part.args.title ?? 'Dashboard'}
      tone={tone}
      actions={
        <ApprovalControls
          part={part}
          description={`Review the delete of "${part.args.title ?? 'the dashboard'}". It leaves the dashboard list. Its owner can restore it from "Recently deleted" on the Dashboards page, or Ask can restore it.`}
        />
      }
    >
      <Body>
        {tone === CardTone.Failed ? <Failure result={part.result} /> : null}
        <p className="text-xs text-muted-foreground">
          The dashboard leaves the list. Its owner can restore it from "Recently deleted" on the Dashboards page, or Ask
          can restore it from its history.
        </p>
      </Body>
    </ToolCard>
  )
}

export const RestoreDashboardCard: ToolCallMessagePartComponent<
  { dashboard_id?: string; version?: number; note?: string },
  unknown
> = (part) => {
  const saved = dashboardWriteOutputSchema.safeParse(part.result).data
  const tone = toneOf(part)
  useRefreshDashboards(tone === CardTone.Done, saved?.dashboardId)
  return (
    <ToolCard
      icon={HistoryIcon}
      kind={writeLabel('Dashboard restore', { rejected: part.approval?.approved === false, done: !!saved })}
      title={saved?.title ?? part.args.dashboard_id ?? 'Dashboard'}
      tone={tone}
      meta={part.args.version ? <MetaChip>Version {part.args.version}</MetaChip> : null}
      actions={
        <ApprovalControls
          part={part}
          description="Review the restore. It saves the old version as a new version, so it can be undone."
        />
      }
    >
      <Body>
        {tone === CardTone.Failed ? <Failure result={part.result} /> : null}
        {part.args.note ? <p>{part.args.note}</p> : null}
        {saved ? <OpenLink dashboardId={saved.dashboardId} /> : null}
      </Body>
    </ToolCard>
  )
}
