import { defineChart } from '@tanstack/charts'
import { treemap } from '@tanstack/charts/hierarchy/treemap'
import { Chart } from '@tanstack/charts/react'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { useMemo } from 'react'
import { CardSpan, ChartCard } from '../components/ChartCard'
import { Align, DataTable } from '../components/DataTable'
import { Legend } from '../components/Legend'
import { Segmented } from '../components/Segmented'
import { useCardTransition } from '../components/useCardTransition'
import type { SubagentRow } from '../data'
import { cleanTitle, formatCompact, formatCount, formatPercent, formatTokens, sessionUrl, sum } from '../format'
import { AGENT_KIND_COLORS, NEUTRAL } from '../palette'
import { useChartHeight, useTapToConfirm } from '../../shell/chart/touch'
import { SessionLink } from '../../data/session-links'

/** Agent types that Claude Code and Codex ship. Any other non-empty type is a named agent that a prompt or workflow defined. */
const BUILT_IN_TYPES = new Set(['fork', 'Explore', 'Plan', 'explore', 'statusline-setup', 'claude-code-guide'])
const GENERAL_PURPOSE = 'general-purpose'

/** Second level of the treemap. Each kind is one rectangle group with one color. */
const AgentKind = {
  main: 'Main session',
  named: 'Named subagents',
  general: 'General-purpose subagents',
  builtIn: 'Other built-in subagents',
} as const
type AgentKind = (typeof AgentKind)[keyof typeof AgentKind]

const KIND_ORDER: readonly AgentKind[] = [AgentKind.main, AgentKind.named, AgentKind.general, AgentKind.builtIn]
const KIND_COLORS: Record<AgentKind, string> = {
  [AgentKind.main]: AGENT_KIND_COLORS[2],
  [AgentKind.named]: AGENT_KIND_COLORS[1],
  [AgentKind.general]: AGENT_KIND_COLORS[0],
  [AgentKind.builtIn]: NEUTRAL,
}

function kindOf(row: SubagentRow): AgentKind {
  if (row.parent_session_id === '') return AgentKind.main
  if (row.agent_type === GENERAL_PURPOSE) return AgentKind.general
  if (row.agent_type === '' || BUILT_IN_TYPES.has(row.agent_type)) return AgentKind.builtIn
  return AgentKind.named
}

/** Short in-cell name: the agent type when it is a name, else the task description. */
function shortName(row: SubagentRow, kind: AgentKind): string {
  if (kind === AgentKind.main) return 'Main session'
  if (kind === AgentKind.named) return row.agent_type
  return row.description || row.agent_type || 'Unnamed subagent'
}

/** In-cell label. The treemap drops a label that does not fit, so long names are cut to keep medium cells labeled. */
const CELL_LABEL_CHARS = 14
const cellLabel = (name: string): string =>
  name.length > CELL_LABEL_CHARS ? `${name.slice(0, CELL_LABEL_CHARS - 1).trimEnd()}…` : name

interface TreeNodeRow {
  nodeId: string
  parentId: string | null
  value: number
  kind: AgentKind | null
  session: SubagentRow | null
}

interface TreeSummary {
  rootId: string
  title: string
  total: number
  sessions: readonly SubagentRow[]
}

export function SubagentCard({
  rows,
  treeId,
  onTree,
}: {
  rows: readonly SubagentRow[]
  treeId: string | undefined
  onTree: (id: string) => Promise<unknown>
}) {
  const tap = useTapToConfirm()
  const plotHeight = useChartHeight(520)
  const [cardRef, transition] = useCardTransition<HTMLElement>()
  const trees = useMemo((): TreeSummary[] => {
    const byRoot = new Map<string, SubagentRow[]>()
    for (const row of rows) byRoot.set(row.root_session_id, [...(byRoot.get(row.root_session_id) ?? []), row])
    return [...byRoot.entries()]
      .map(([rootId, sessions]) => {
        const root = sessions.find((session) => session.session_id === rootId)
        return {
          rootId,
          title: cleanTitle(root?.title ?? '', 70),
          total: sum(sessions.map((session) => session.cache_read)),
          sessions,
        }
      })
      .sort((a, b) => b.total - a.total)
  }, [rows])

  const selected = trees.find((tree) => tree.rootId === treeId) ?? trees[0]
  /** True when every subagent's parent is the root session: the hierarchy has one level. */
  const flat = trees.every((tree) =>
    tree.sessions.every((session) => session.parent_session_id === '' || session.parent_session_id === tree.rootId),
  )
  const options = trees.map((tree, index) => ({
    value: tree.rootId,
    label: `Tree ${index + 1}: ${formatCompact(tree.total)}`,
  }))

  const nodes = useMemo((): TreeNodeRow[] => {
    if (!selected) return []
    const kinds = new Set(selected.sessions.map(kindOf))
    return [
      { nodeId: 'root', parentId: null, value: 0, kind: null, session: null },
      ...KIND_ORDER.filter((kind) => kinds.has(kind)).map((kind) => ({
        nodeId: `kind:${kind}`,
        parentId: 'root',
        value: 0,
        kind,
        session: null,
      })),
      ...[...selected.sessions]
        .sort((a, b) => b.cache_read - a.cache_read)
        .map((session) => ({
          nodeId: session.session_id,
          parentId: `kind:${kindOf(session)}`,
          value: session.cache_read,
          kind: kindOf(session),
          session,
        })),
    ]
  }, [selected])

  const kindTotals = useMemo(
    () =>
      KIND_ORDER.map((kind) => {
        const members = nodes.filter((node) => node.session && node.kind === kind)
        return { kind, count: members.length, value: sum(members.map((node) => node.value)) }
      }).filter((entry) => entry.count > 0),
    [nodes],
  )

  const takeaway = useMemo(() => {
    if (!selected) return 'No subagent trees in the data.'
    const main = kindTotals.find((entry) => entry.kind === AgentKind.main)?.value ?? 0
    const subagents = selected.sessions.length - 1
    const topTen = sum(
      [...selected.sessions]
        .filter((session) => session.parent_session_id !== '')
        .sort((a, b) => b.cache_read - a.cache_read)
        .slice(0, 10)
        .map((session) => session.cache_read),
    )
    return (
      `The main session made ${formatPercent(main / Math.max(1, selected.total))} of the ${formatTokens(selected.total)} in cache reads. ` +
      `${formatCount(subagents)} subagents made the rest, and the 10 largest of them made ${formatPercent(topTen / Math.max(1, selected.total))}.`
    )
  }, [selected, kindTotals])

  const insight = useMemo(() => {
    if (!selected || selected.total === 0) return null
    const main = (kindTotals.find((entry) => entry.kind === AgentKind.main)?.value ?? 0) / selected.total
    return main <= 0.5
      ? {
          text:
            `Subagents carried ${formatPercent(1 - main)} of the cache reads in this tree, so the main session kept ${formatPercent(main)}. ` +
            'Hand long, separate tasks to subagents to keep the main context small.',
        }
      : {
          text: `The main session made ${formatPercent(main)} of the cache reads in this tree. Hand long, separate tasks to subagents to keep the main context small.`,
        }
  }, [selected, kindTotals])

  const definition = useMemo(
    () =>
      defineChart(
        {
          marks: [
            treemap(nodes, {
              nodeId: 'nodeId',
              parentId: 'parentId',
              value: 'value',
              paddingInner: 2,
              paddingOuter: 0,
              // Fractional container widths must keep fractional edges inside the chart bounds.
              round: false,
              color: (node) => node.data?.kind ?? null,
              stroke: 'var(--surface)',
              strokeWidth: 1,
              inset: 0,
              radius: 2,
              label: (node) =>
                node.data?.session && node.data.kind ? cellLabel(shortName(node.data.session, node.data.kind)) : null,
              fillOpacity: 0.8,
              labelFill: '#ffffff',
              labelFontSize: 11,
              labelFontWeight: 600,
              labelPadding: 5,
            }),
          ],
          scales: { x: null, y: null },
          guides: false,
          margin: 0,
          color: { domain: KIND_ORDER, range: KIND_ORDER.map((kind) => KIND_COLORS[kind]) },
        },
        {
          tooltip: {
            use: tooltip,
            portal,
            content: (points) => {
              const node = points[0]?.datum
              const session = node?.data?.session
              if (!node || !session || !selected) return { rows: [] }
              const kind = kindOf(session)
              return {
                title:
                  kind === AgentKind.main
                    ? cleanTitle(session.title)
                    : session.description || session.agent_type || 'Unnamed subagent',
                rows: [
                  { label: 'Cache reads', value: formatTokens(session.cache_read) },
                  { label: 'Share of the tree', value: formatPercent(session.cache_read / selected.total) },
                  { label: 'Kind', value: kind },
                  ...(session.agent_type ? [{ label: 'Subagent type', value: session.agent_type }] : []),
                  { label: 'Requests', value: formatCount(session.requests) },
                  { label: 'Tool calls', value: formatCount(session.tool_calls) },
                  { label: 'Output', value: formatTokens(session.output) },
                ],
              }
            },
          },
        },
      ),
    [nodes, selected],
  )

  return (
    <ChartCard
      span={CardSpan.full}
      question="Subagent share of the largest session trees"
      takeaway={takeaway}
      ref={cardRef}
      insight={insight}
      controls={
        <Segmented
          legend="Session tree"
          options={options}
          value={selected?.rootId ?? ''}
          onChange={(next) => transition(() => onTree(next))}
        />
      }
      legend={
        <Legend
          label="Kind of session"
          items={kindTotals.map((entry) => ({
            label: `${entry.kind}: ${formatCount(entry.count)}`,
            color: KIND_COLORS[entry.kind],
          }))}
        />
      }
      note={
        <>
          {selected ? <>First prompt of the tree: “{selected.title.replace(/[.…]+$/, '')}”. </> : null}
          {flat
            ? `A treemap, because every subagent in these trees hangs directly below the main session. A sunburst would show one ring of about ${formatCount(selected?.sessions.length ?? 0)} thin slices, and a tidy tree would show that many leaves on one level. Area compares better than arc length, and the kind of session adds a second level. `
            : 'Some subagents in this tree start their own subagents. The treemap groups every session by its kind, not by its parent. '}
          Area shows cache reads. Activate a rectangle to open that session.
        </>
      }
      table={
        <DataTable
          caption="Sessions in the selected tree, most cache reads first"
          rows={nodes.flatMap((node) =>
            node.session && node.kind ? [{ session: node.session, kind: node.kind }] : [],
          )}
          rowKey={(entry) => entry.session.session_id}
          columns={[
            {
              header: 'Session',
              value: (entry) => (
                <SessionLink sessionId={entry.session.session_id} title={shortName(entry.session, entry.kind)} />
              ),
            },
            { header: 'Kind', value: (entry) => entry.kind },
            { header: 'Cache reads', align: Align.num, value: (entry) => formatCount(entry.session.cache_read) },
            {
              header: 'Share of the tree',
              align: Align.num,
              value: (entry) => formatPercent(entry.session.cache_read / (selected?.total || 1)),
            },
            { header: 'Requests', align: Align.num, value: (entry) => formatCount(entry.session.requests) },
            { header: 'Tool calls', align: Align.num, value: (entry) => formatCount(entry.session.tool_calls) },
          ]}
        />
      }
    >
      <div className="chart-frame" {...tap.frameProps}>
        <Chart
          definition={definition}
          height={plotHeight}
          ariaLabel="Treemap. Cache reads per session in the selected session tree, grouped by kind of session. Activate a rectangle to open the session."
          onSelect={(point) => {
            const session = point?.datum.data?.session
            if (session && point && tap.shouldAct(point.key))
              window.open(sessionUrl(session.session_id), '_blank', 'noopener')
          }}
        />
      </div>
    </ChartCard>
  )
}
