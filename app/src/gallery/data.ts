import { useQueuedQuery } from '../views/home/query-queue'

/**
 * Field kinds that {@link parseRows} checks.
 */
const Field = {
  string: 'string',
  number: 'number',
} as const
type Field = (typeof Field)[keyof typeof Field]

type Shape = Readonly<Record<string, Field>>
type RowOf<S extends Shape> = { readonly [K in keyof S]: S[K] extends typeof Field.string ? string : number }

function isRow<S extends Shape>(value: unknown, shape: S): value is RowOf<S> {
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(shape).every(([key, kind]) => {
    const field = Reflect.get(value, key)
    return kind === Field.number ? typeof field === 'number' && Number.isFinite(field) : typeof field === kind
  })
}

/** Checks every row of a query result against its field list, so a changed query fails loudly here and not inside a chart. */
function parseRows<S extends Shape>(query: string, rows: readonly unknown[], shape: S): readonly RowOf<S>[] {
  const out: RowOf<S>[] = []
  for (const [index, row] of rows.entries()) {
    if (!isRow(row, shape)) throw new Error(`${query}: row ${index} does not match the fields of the chart.`)
    out.push(row)
  }
  return out
}

const { string: S, number: N } = Field

/**
 * The saved queries of the Charts page (`queries/*.sql`), in the load order of its gate: the light ones first, then the two that read the whole history.
 * - Each value is also the gate slot of its query.
 *
 * <agent>
 * - `chart_subagent_tree` reads the whole `idb.sessions` view and `shell_failures` every tool result of the history: about 0.5 GiB each on a large install. Keep them last.
 * - Token parts stay separate: uncached input, cache writes, cache reads, output. Never sum cache reads into one token total.
 * </agent>
 */
export const ChartQuery = {
  IdleGap: 'chart_idle_gap',
  ModelMix: 'chart_model_mix',
  Heatmap: 'chart_heatmap',
  ToolMix: 'chart_tool_mix',
  Flow: 'chart_flow',
  Trees: 'chart_trees',
  ContextGrowth: 'chart_context_growth',
  SubagentTree: 'chart_subagent_tree',
  /** Home reads it too ("Tool errors", "Shell commands"), so the two pages share one result for the same filters. */
  ShellFailures: 'shell_failures',
} as const
export type ChartQuery = (typeof ChartQuery)[keyof typeof ChartQuery]

/** The gate order of the Charts page. */
export const CHART_QUERIES: readonly ChartQuery[] = Object.values(ChartQuery)

/**
 * Chart queries that run at one time on the Charts page.
 * - The 3 largest chart queries take about 1.3 GiB together on a large install, worst case. The filter bar's `filter_values` can run next to them.
 */
export const CHART_QUERY_LIMIT = 3

/** Field lists of the chart queries. */
export const SHAPES = {
  idleGap: { harness: S, gap_s: N, requests: N, cache_read: N, input_total: N, input_uncached: N, cache_write: N },
  trees: {
    id: S,
    project: S,
    origin: S,
    title: S,
    requests: N,
    avg_context: N,
    cache_read: N,
    cache_write: N,
    input: N,
    output: N,
    first_ts: S,
    subagents: N,
    model: S,
    harness: S,
  },
  contextGrowth: { session_id: S, n: N, ts: S, context: N, cache_read: N },
  heatmap: { dow: N, hour: N, requests: N, output: N, sessions: N },
  toolMix: { week: S, grp: S, calls: N, errors: N },
  modelMix: { week: S, model: S, harness: S, requests: N, output: N, cache_read: N },
  flow: { project: S, model: S, grp: S, calls: N },
  subagentTree: {
    session_id: S,
    parent_session_id: S,
    root_session_id: S,
    agent_type: S,
    description: S,
    title: S,
    requests: N,
    cache_read: N,
    output: N,
    tool_calls: N,
    first_ts: S,
  },
} as const satisfies Record<string, Shape>

/** One idle-time bin of one harness. `gap_s` is the lower edge of a bin that is 0.1 wide in log10 seconds. */
export type IdleGapRow = RowOf<typeof SHAPES.idleGap>
/** One session tree (a root session with its subagents) active in the range, with 2 or more requests. Totals cover the whole tree. */
export type TreeRow = RowOf<typeof SHAPES.trees>
/** One request of one of the 10 top-level sessions with the most cache reads in the range. A session keeps at most 900 rows. */
export type ContextGrowthRow = RowOf<typeof SHAPES.contextGrowth>
/** Requests per weekday (1 = Monday) and hour, in the browser time zone. */
export type HeatmapRow = RowOf<typeof SHAPES.heatmap>
/** Tool calls per Monday week and tool group. */
export type ToolMixRow = RowOf<typeof SHAPES.toolMix>
/** Requests per Monday week and model. */
export type ModelMixRow = RowOf<typeof SHAPES.modelMix>
/** Tool calls per project, model and tool group. */
export type FlowRow = RowOf<typeof SHAPES.flow>
/** One session in one of the 3 trees with the most cache reads in the range. */
export type SubagentRow = RowOf<typeof SHAPES.subagentTree>

/** The query name and the state of a chart query, with no field list: what `components/LiveChart.tsx` reads. */
export type ChartStatus = Pick<ChartData<Shape>, 'query' | 'state'>

/** One chart query: its name, its field list and its state behind the Charts gate. */
export interface ChartData<S extends Shape> {
  query: ChartQuery
  shape: S
  state: ReturnType<typeof useQueuedQuery>
}

/**
 * Runs one chart query behind the Charts gate with the global filters.
 * - Call it where it always stays mounted (the page), never inside a chart's error boundary: a slot with no user blocks the slots after it.
 * - Read the rows with {@link chartRows} inside the boundary.
 */
export function useChartRows<S extends Shape>(query: ChartQuery, shape: S): ChartData<S> {
  const state = useQueuedQuery(query, query)
  return { query, shape, state }
}

/** Checked rows per result rows array, so a page render does not check the same rows again and the cards keep their memos. */
const checked = new WeakMap<object, readonly unknown[]>()

/**
 * The checked rows of a chart query, or null before the first result.
 * - A row that does not match the shape throws, so call it inside the chart's error boundary.
 */
export function chartRows<S extends Shape>(data: ChartData<S>): readonly RowOf<S>[] | null {
  const rows = data.state.data?.rows
  if (!rows) return null
  const cached = checked.get(rows) as readonly RowOf<S>[] | undefined
  if (cached) return cached
  const out = parseRows(data.query, rows, data.shape)
  checked.set(rows, out)
  return out
}
