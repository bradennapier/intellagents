import { defineChart, link, rect, text } from '@tanstack/charts'
import { d3Curve } from '@tanstack/charts/d3/shape'
import { sankeyDiagram } from '@tanstack/charts/network/sankey'
import { Chart } from '@tanstack/charts/react'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { curveBumpX } from 'd3-shape'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend } from '../components/Legend'
import type { FlowRow } from '../data'
import { formatCompact, formatCount, formatPercent, ModelFamily, modelFamily, projectLabel, sum } from '../format'
import { NEUTRAL } from '../palette'
import { modelSeries } from './models'

/** Left column: the top projects by tool calls, then "Other projects". */
const TOP_PROJECTS = 6
const OTHER_PROJECTS = 'Other projects'
/** A model needs this share of all tool calls for its own node. */
const MIN_MODEL_SHARE = 0.01

const Column = {
  project: 'project',
  model: 'model',
  group: 'group',
} as const
type Column = (typeof Column)[keyof typeof Column]

interface FlowNode {
  id: string
  label: string
  column: Column
  /** Paint of the node and of the links that touch this model. Projects and tool groups stay neutral. */
  color: string
}

interface FlowLink {
  source: string
  target: string
  calls: number
  /** Model of the link: the target for project links, the source for tool links. Sets the link color. */
  color: string
}

const nodeId = (column: Column, name: string) => `${column}:${name}`
/** Tool group name from the export's `multiIf`. */
const SHELL = 'Shell'

export function FlowCard({ rows }: { rows: readonly FlowRow[] }) {
  const graph = useMemo(() => {
    const projectTotals = new Map<string, number>()
    for (const row of rows) projectTotals.set(row.project, (projectTotals.get(row.project) ?? 0) + row.calls)
    const topProjects = new Set(
      [...projectTotals.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, TOP_PROJECTS)
        .map(([project]) => project),
    )
    const projectOf = (project: string) => (topProjects.has(project) ? projectLabel(project) : OTHER_PROJECTS)
    const models = modelSeries(rows, ['calls'], MIN_MODEL_SHARE)
    const modelColor = new Map(models.list.map((entry) => [entry.key, entry.color]))

    const groupTotals = new Map<string, number>()
    for (const row of rows) groupTotals.set(row.grp, (groupTotals.get(row.grp) ?? 0) + row.calls)
    const groups = [...groupTotals.entries()].sort((a, b) => b[1] - a[1]).map(([group]) => group)

    const nodes: FlowNode[] = [
      ...[...[...topProjects].map(projectLabel), OTHER_PROJECTS].map((name) => ({
        id: nodeId(Column.project, name),
        label: name,
        column: Column.project,
        color: NEUTRAL,
      })),
      ...models.list.map((entry) => ({
        id: nodeId(Column.model, entry.key),
        label: entry.label,
        column: Column.model,
        color: entry.color,
      })),
      ...groups.map((group) => ({
        id: nodeId(Column.group, group),
        label: group,
        column: Column.group,
        color: NEUTRAL,
      })),
    ]
    const linkTotals = new Map<string, FlowLink>()
    const add = (source: string, target: string, calls: number, color: string) => {
      const key = `${source}>${target}`
      const existing = linkTotals.get(key)
      linkTotals.set(key, { source, target, calls: (existing?.calls ?? 0) + calls, color })
    }
    for (const row of rows) {
      const model = models.seriesOf(row.model)
      const color = modelColor.get(model) ?? NEUTRAL
      add(nodeId(Column.project, projectOf(row.project)), nodeId(Column.model, model), row.calls, color)
      add(nodeId(Column.model, model), nodeId(Column.group, row.grp), row.calls, color)
    }
    const used = new Set([...linkTotals.values()].flatMap((flow) => [flow.source, flow.target]))
    return {
      nodes: nodes.filter((node) => used.has(node.id)),
      links: [...linkTotals.values()].filter((flow) => flow.calls > 0),
      models,
      total: sum(rows.map((row) => row.calls)),
    }
  }, [rows])

  const labelOf = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node.label])), [graph])

  const takeaway = useMemo(() => {
    const projectLinks = graph.links.filter((flow) => flow.source.startsWith(`${Column.project}:`))
    const biggest = [...projectLinks].sort((a, b) => b.calls - a.calls)[0]
    const shellCalls = sum(
      graph.links.filter((flow) => flow.target === nodeId(Column.group, SHELL)).map((flow) => flow.calls),
    )
    if (!biggest) return 'No tool calls in the period.'
    return (
      `${labelOf.get(biggest.source)} with ${labelOf.get(biggest.target)} made ${formatPercent(biggest.calls / graph.total)} of all ${formatCompact(graph.total)} tool calls. ` +
      `Shell commands took ${formatPercent(shellCalls / graph.total)} of the calls.`
    )
  }, [graph, labelOf])

  const insight = useMemo(() => {
    const byFamily = (family: ModelFamily) => rows.filter((row) => modelFamily(row.model) === family)
    const gpt = byFamily(ModelFamily.gpt)
    const gptCalls = sum(gpt.map((row) => row.calls))
    if (graph.total === 0 || gptCalls === 0) return null
    const gptShell = sum(gpt.filter((row) => row.grp === SHELL).map((row) => row.calls)) / gptCalls
    const opusShell =
      sum(
        byFamily(ModelFamily.opus)
          .filter((row) => row.grp === SHELL)
          .map((row) => row.calls),
      ) / Math.max(1, sum(byFamily(ModelFamily.opus).map((row) => row.calls)))
    return {
      text:
        `GPT models made ${formatPercent(gptCalls / graph.total)} of the tool calls, and ${formatPercent(gptShell)} of their calls were shell commands. ` +
        `For Opus models the shell share is ${formatPercent(opusShell)}.`,
    }
  }, [rows, graph])

  const definition = useMemo(
    () =>
      defineChart(
        {
          chart: ({ width }) => {
            const narrow = width < 640
            return {
              marks: [
                sankeyDiagram({
                  nodes: graph.nodes,
                  links: graph.links,
                  nodeKey: 'id',
                  source: 'source',
                  target: 'target',
                  value: 'calls',
                  align: 'justify',
                  nodeWidth: 12,
                  nodePadding: narrow ? 10 : 14,
                  inset: { top: 8, bottom: 8, left: 4, right: 4 },
                  marks: ({ nodes, links }) =>
                    [
                      link(links, {
                        x1: 'x1',
                        y1: 'y1',
                        x2: 'x2',
                        y2: 'y2',
                        key: 'key',
                        stroke: (flow) => flow.data.color,
                        strokeOpacity: 0.38,
                        strokeWidth: (flow) => Math.max(1, flow.width),
                        lineCap: 'butt',
                        curve: d3Curve(curveBumpX),
                      }),
                      rect(nodes, {
                        x1: 'x0',
                        x2: 'x1',
                        y1: 'y0',
                        y2: 'y1',
                        key: 'key',
                        color: (node) => node.data.id,
                        inset: 0,
                        radius: 2,
                      }),
                      text(nodes, {
                        x: (node) => (node.data.column === Column.group ? node.x0 - 6 : node.x1 + 6),
                        y: 'y',
                        text: (node) => (narrow ? node.data.label : `${node.data.label} ${formatCompact(node.value)}`),
                        anchor: (node) => (node.data.column === Column.group ? 'end' : 'start'),
                        fill: 'currentColor',
                        fontSize: narrow ? 10.5 : 12,
                        fontWeight: 600,
                        key: 'key',
                      }),
                    ] as const,
                }),
              ],
              scales: { x: null, y: null },
              guides: false,
              margin: 0,
              color: { domain: graph.nodes.map((node) => node.id), range: graph.nodes.map((node) => node.color) },
            }
          },
        },
        {
          tooltip: {
            use: tooltip,
            portal,
            content: (points) => {
              const datum = points[0]?.datum
              if (!datum) return { rows: [] }
              if (datum.kind === 'link') {
                const sourceTotal = sum(
                  graph.links.filter((flow) => flow.source === datum.data.source).map((flow) => flow.calls),
                )
                return {
                  title: `${labelOf.get(datum.data.source)} to ${labelOf.get(datum.data.target)}`,
                  rows: [
                    { label: 'Tool calls', value: formatCount(datum.value) },
                    {
                      label: `Share of ${labelOf.get(datum.data.source)}`,
                      value: formatPercent(datum.value / sourceTotal),
                    },
                    { label: 'Share of all calls', value: formatPercent(datum.value / graph.total) },
                  ],
                }
              }
              return {
                title: datum.data.label,
                rows: [
                  { label: 'Tool calls', value: formatCount(datum.value) },
                  { label: 'Share of all calls', value: formatPercent(datum.value / graph.total) },
                ],
              }
            },
          },
        },
      ),
    [graph, labelOf],
  )

  return (
    <ChartCard
      span={CardSpan.full}
      question="Tool calls by project, model and tool group"
      takeaway={takeaway}
      insight={insight}
      legend={
        <Legend
          label="Model"
          items={graph.models.list
            .filter((entry) => graph.nodes.some((node) => node.id === nodeId(Column.model, entry.key)))
            .map((entry) => ({ label: entry.label, color: entry.color }))}
        />
      }
      note={`Tool calls in the last 90 days, all session origins. Projects run from the left, models sit in the middle, and tool groups end on the right. Line width shows tool calls. Older model versions, and models under ${formatPercent(MIN_MODEL_SHARE)} of all calls, join Other models.`}
      table={
        <DataTable
          caption="Tool calls per flow"
          rows={[...graph.links].sort((a, b) => b.calls - a.calls)}
          rowKey={(flow) => `${flow.source}>${flow.target}`}
          columns={[
            { header: 'Flow', value: (flow) => `${labelOf.get(flow.source)} to ${labelOf.get(flow.target)}` },
            { header: 'Tool calls', align: Align.num, value: (flow) => formatCount(flow.calls) },
            {
              header: 'Share of all calls',
              align: Align.num,
              value: (flow) => formatPercent(flow.calls / graph.total),
            },
          ]}
        />
      }
    >
      <div
        className="chart-scroll"
        role="region"
        aria-label="Sankey diagram, scrolls sideways on narrow screens"
        tabIndex={0}
      >
        <div className="chart-frame chart-frame--wide">
          <Chart
            definition={definition}
            height={540}
            ariaLabel="Sankey diagram. Tool calls flow from project to model to tool group."
          />
        </div>
      </div>
    </ChartCard>
  )
}
