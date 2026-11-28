/**
 * @packageDocumentation
 * Pure changes of a dashboard spec. The browser editor (`src/views/dashboards/`) and the Ask tools (`app/server/dashboards-tools.ts`) call them.
 * - Each function returns a new spec and never changes its input.
 * - A change that names a missing widget or group throws {@link DashboardEditError} with a message for the user or the model.
 */
import { ChartKind, type Panel } from './contract'
import {
  AskChange,
  type AskChangeInput,
  type DashboardGroup,
  type DashboardSpec,
  type VariableName,
  type TimePreset,
  type Widget,
  type WidgetInput,
  type WidgetWidth,
  newGroupId,
  newWidgetId,
  SeriesStyle,
  WidgetKind,
  widgetsOf,
} from './dashboard'

/**
 * A widget of an older `ai.panels` panel: a bar, a time series for a line or an area, else a chart widget.
 */
export function widgetOfPanel(panel: Pick<Panel, 'title' | 'sql' | 'chart'>, id: string = newWidgetId()): Widget {
  const { chart } = panel
  const common = { id, title: panel.title, sql: panel.sql }
  if (chart.kind === ChartKind.Bar && !chart.logX && !chart.logY) {
    return {
      ...common,
      kind: WidgetKind.Bar,
      x: chart.x,
      y: chart.y,
      ...(chart.series ? { series: chart.series } : {}),
      ...(chart.barLayout ? { layout: chart.barLayout } : {}),
    }
  }
  if ((chart.kind === ChartKind.Line || chart.kind === ChartKind.Area) && !chart.logX && !chart.logY) {
    return {
      ...common,
      kind: WidgetKind.TimeSeries,
      x: chart.x,
      y: chart.y,
      ...(chart.series ? { series: chart.series } : {}),
      style: chart.kind === ChartKind.Area ? SeriesStyle.Area : SeriesStyle.Line,
    }
  }
  return { ...common, kind: WidgetKind.Chart, chart }
}

/**
 * A change that names something the spec does not have. The server answers it with status 400.
 */
export class DashboardEditError extends Error {}

/**
 * A new spec with one untitled group and no widgets.
 */
export function emptySpec(title: string): DashboardSpec {
  return { title, groups: [{ id: newGroupId(), title: '', widgets: [] }] }
}

/**
 * The stored form of an Ask widget: a new ID, and no group field.
 */
export function widgetFromInput(input: WidgetInput, id: string = newWidgetId()): Widget {
  const { group: _group, ...rest } = input
  return { ...rest, id } as Widget
}

const sameTitle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The group with this title (case is ignored), or a new group with it at the end.
 */
function groupByTitle(groups: DashboardGroup[], title: string | undefined): DashboardGroup {
  const wanted = title?.trim() ?? ''
  const found = groups.find((group) => sameTitle(group.title, wanted))
  if (found) return found
  const created: DashboardGroup = { id: newGroupId(), title: wanted, widgets: [] }
  groups.push(created)
  return created
}

/**
 * A deep copy of the groups, so a change can edit them in place.
 */
const copyGroups = (spec: DashboardSpec): DashboardGroup[] =>
  spec.groups.map((group) => ({ ...group, widgets: [...group.widgets] }))

/**
 * The spec of an Ask `create_dashboard` call. Widgets with the same `group` title go into one group, in the order of their first widget.
 */
export function specFromAsk(input: {
  title: string
  description?: string | undefined
  variables?: VariableName[] | undefined
  default_time?: TimePreset | undefined
  widgets: readonly WidgetInput[]
}): DashboardSpec {
  const groups: DashboardGroup[] = []
  for (const widget of input.widgets) groupByTitle(groups, widget.group).widgets.push(widgetFromInput(widget))
  return {
    title: input.title,
    ...(input.description ? { description: input.description } : {}),
    ...(input.variables?.length ? { variables: input.variables } : {}),
    ...(input.default_time ? { defaults: { time: input.default_time } } : {}),
    groups,
  }
}

/**
 * The group that holds widget `id`, and its index there. Throws when no group holds it.
 */
function locate(groups: DashboardGroup[], id: string): { group: DashboardGroup; index: number } {
  for (const group of groups) {
    const index = group.widgets.findIndex((widget) => widget.id === id)
    if (index !== -1) return { group, index }
  }
  throw new DashboardEditError(
    `The dashboard has no widget with the ID ${id}. Read the dashboard again to see its widget IDs.`,
  )
}

/**
 * Groups with widgets, and the first group even when it is empty: a dashboard keeps one group at least.
 */
const dropEmptyGroups = (groups: DashboardGroup[]): DashboardGroup[] =>
  groups.filter((group, index) => index === 0 || group.widgets.length > 0 || group.title !== '')

/**
 * Inserts `widget` into `group` at `position` (clamped), or at the end.
 */
const insertAt = (group: DashboardGroup, widget: Widget, position: number | undefined) =>
  group.widgets.splice(
    position === undefined ? group.widgets.length : Math.min(position, group.widgets.length),
    0,
    widget,
  )

/**
 * The spec after the changes of an Ask `update_dashboard` call, in order.
 * - A replace keeps the widget ID and its place. A widget with a `group` title moves to that group.
 * - The dashboard fields (title, description, variables, default time) change when the input sets them.
 */
export function applyAskChanges(
  spec: DashboardSpec,
  input: {
    changes?: readonly AskChangeInput[] | undefined
    title?: string | undefined
    description?: string | undefined
    variables?: VariableName[] | undefined
    default_time?: TimePreset | undefined
  },
): DashboardSpec {
  const groups = copyGroups(spec)
  for (const change of input.changes ?? []) {
    switch (change.op) {
      case AskChange.AddWidget: {
        insertAt(
          groupByTitle(groups, change.widget.group ?? groups[0]?.title),
          widgetFromInput(change.widget),
          change.position,
        )
        break
      }
      case AskChange.ReplaceWidget: {
        const { group, index } = locate(groups, change.widget_id)
        const widget = widgetFromInput(change.widget, change.widget_id)
        if (change.widget.group !== undefined && !sameTitle(change.widget.group, group.title)) {
          group.widgets.splice(index, 1)
          groupByTitle(groups, change.widget.group).widgets.push(widget)
        } else {
          group.widgets[index] = widget
        }
        break
      }
      case AskChange.RemoveWidget: {
        const { group, index } = locate(groups, change.widget_id)
        group.widgets.splice(index, 1)
        break
      }
      case AskChange.MoveWidget: {
        const { group, index } = locate(groups, change.widget_id)
        const [widget] = group.widgets.splice(index, 1)
        if (!widget) break
        insertAt(change.group === undefined ? group : groupByTitle(groups, change.group), widget, change.position)
        break
      }
      case AskChange.RenameGroup: {
        const group = groups.find((item) => sameTitle(item.title, change.group))
        if (!group) throw new DashboardEditError(`The dashboard has no group named "${change.group}".`)
        group.title = change.new_title
        break
      }
    }
  }
  const defaults = input.default_time ? { ...spec.defaults, time: input.default_time } : spec.defaults
  return {
    ...spec,
    ...(input.title ? { title: input.title } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.variables ? { variables: input.variables } : {}),
    ...(defaults ? { defaults } : {}),
    groups: dropEmptyGroups(groups),
  }
}

/**
 * Adds `widget` to the group `groupId` at `index`, or at the end.
 */
export function addWidget(spec: DashboardSpec, groupId: string, widget: Widget, index?: number): DashboardSpec {
  const groups = copyGroups(spec)
  const group = groups.find((item) => item.id === groupId) ?? groups[0]
  if (!group) throw new DashboardEditError('The dashboard has no group.')
  insertAt(group, widget, index)
  return { ...spec, groups }
}

/**
 * Puts `widget` in the place of the widget with the same ID.
 */
export function replaceWidget(spec: DashboardSpec, widget: Widget): DashboardSpec {
  const groups = copyGroups(spec)
  const { group, index } = locate(groups, widget.id)
  group.widgets[index] = widget
  return { ...spec, groups }
}

export function removeWidget(spec: DashboardSpec, id: string): DashboardSpec {
  const groups = copyGroups(spec)
  const { group, index } = locate(groups, id)
  group.widgets.splice(index, 1)
  return { ...spec, groups }
}

/**
 * Moves widget `id` to `index` of group `groupId`. The index counts the widgets of the target group without the moved widget.
 */
export function moveWidget(spec: DashboardSpec, id: string, groupId: string, index: number): DashboardSpec {
  const groups = copyGroups(spec)
  const { group, index: from } = locate(groups, id)
  const [widget] = group.widgets.splice(from, 1)
  const target = groups.find((item) => item.id === groupId)
  if (!widget || !target) throw new DashboardEditError('The dashboard has no group with this ID.')
  insertAt(target, widget, Math.max(0, index))
  return { ...spec, groups }
}

/**
 * A copy of widget `id` right after it, with a new ID and "(copy)" after the title.
 */
export function duplicateWidget(spec: DashboardSpec, id: string): { spec: DashboardSpec; widgetId: string } {
  const groups = copyGroups(spec)
  const { group, index } = locate(groups, id)
  const source = group.widgets[index] as Widget
  const widgetId = newWidgetId()
  group.widgets.splice(index + 1, 0, { ...source, id: widgetId, title: `${source.title} (copy)`.slice(0, 200) })
  return { spec: { ...spec, groups }, widgetId }
}

export function setWidgetWidth(spec: DashboardSpec, id: string, width: WidgetWidth): DashboardSpec {
  const groups = copyGroups(spec)
  const { group, index } = locate(groups, id)
  group.widgets[index] = { ...(group.widgets[index] as Widget), width }
  return { ...spec, groups }
}

/**
 * A new empty group at the end.
 */
export function addGroup(spec: DashboardSpec, title: string): { spec: DashboardSpec; groupId: string } {
  const groupId = newGroupId()
  return {
    spec: { ...spec, groups: [...copyGroups(spec), { id: groupId, title: title.trim(), widgets: [] }] },
    groupId,
  }
}

export function renameGroup(spec: DashboardSpec, groupId: string, title: string): DashboardSpec {
  return {
    ...spec,
    groups: spec.groups.map((group) => (group.id === groupId ? { ...group, title: title.trim() } : group)),
  }
}

/**
 * Removes group `groupId`. Its widgets join the group before it (or after it, for the first group), so a removal never loses a widget.
 * - The last group stays: a dashboard has one group at least.
 */
export function removeGroup(spec: DashboardSpec, groupId: string): DashboardSpec {
  if (spec.groups.length <= 1) return spec
  const groups = copyGroups(spec)
  const index = groups.findIndex((group) => group.id === groupId)
  if (index === -1) return spec
  const [removed] = groups.splice(index, 1)
  const target = groups[Math.max(0, index - 1)] as DashboardGroup
  target.widgets.push(...(removed?.widgets ?? []))
  return { ...spec, groups }
}

/**
 * Moves group `groupId` one place up (-1) or down (+1).
 */
export function moveGroup(spec: DashboardSpec, groupId: string, step: -1 | 1): DashboardSpec {
  const groups = [...spec.groups]
  const index = groups.findIndex((group) => group.id === groupId)
  const target = index + step
  if (index === -1 || target < 0 || target >= groups.length) return spec
  ;[groups[index], groups[target]] = [groups[target] as DashboardGroup, groups[index] as DashboardGroup]
  return { ...spec, groups }
}

/**
 * A short list of what differs between two specs, for a default change note: "Added Cost by day. Removed Errors."
 */
export function describeChanges(before: DashboardSpec, after: DashboardSpec): string {
  const old = new Map(widgetsOf(before).map((widget) => [widget.id, widget]))
  const now = new Map(widgetsOf(after).map((widget) => [widget.id, widget]))
  const parts: string[] = []
  const added = [...now.values()].filter((widget) => !old.has(widget.id)).map((widget) => widget.title)
  const removed = [...old.values()].filter((widget) => !now.has(widget.id)).map((widget) => widget.title)
  const changed = [...now.values()]
    .filter((widget) => old.has(widget.id) && JSON.stringify(old.get(widget.id)) !== JSON.stringify(widget))
    .map((widget) => widget.title)
  if (before.title !== after.title) parts.push(`Renamed to ${after.title}.`)
  if (added.length) parts.push(`Added ${added.join(', ')}.`)
  if (removed.length) parts.push(`Removed ${removed.join(', ')}.`)
  if (changed.length) parts.push(`Changed ${changed.join(', ')}.`)
  const order = (spec: DashboardSpec) =>
    spec.groups
      .map((group) => `${group.id}:${group.title}:${group.widgets.map((widget) => widget.id).join(',')}`)
      .join('|')
  if (!added.length && !removed.length && order(before) !== order(after)) parts.push('Changed the layout.')
  if (
    JSON.stringify(before.variables ?? []) !== JSON.stringify(after.variables ?? []) ||
    JSON.stringify(before.defaults ?? {}) !== JSON.stringify(after.defaults ?? {})
  )
    parts.push('Changed the variables.')
  if ((before.description ?? '') !== (after.description ?? '')) parts.push('Changed the description.')
  return parts.join(' ').slice(0, 300) || 'No change to the widgets.'
}
