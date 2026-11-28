import { exportUrl } from './export-files'
import { loadShellFailures, type ShellFailureData } from './shellFailuresData'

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
  return Object.entries(shape).every(([key, kind]) => typeof Reflect.get(value, key) === kind)
}

/** Checks every row of an exported file against its field list, so a changed export fails loudly here and not inside a chart. */
function parseRows<S extends Shape>(file: string, value: unknown, shape: S): readonly RowOf<S>[] {
  if (!Array.isArray(value)) throw new Error(`${file}: the file must hold a JSON array.`)
  const rows: RowOf<S>[] = []
  for (const [index, row] of value.entries()) {
    if (!isRow(row, shape)) throw new Error(`${file}: row ${index} does not match the expected fields.`)
    rows.push(row)
  }
  return rows
}

const { string: S, number: N } = Field

/**
 * Field lists of the exported files.
 *
 * <agent>
 * - The export scripts are not in this repository. `export.py` writes most files. `export_fixes.py` writes `idle_gap`, `tool_mix`, `model_mix` and `flow`: split input columns, tool errors from tool results, whole weeks, and the model of each tool call.
 * - Token parts stay separate: uncached input, cache writes, cache reads, output. Never sum cache reads into one token total.
 * </agent>
 */
const SHAPES = {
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
/** One session tree (a root session with its subagents) from the last 90 days with 2 or more requests. */
export type TreeRow = RowOf<typeof SHAPES.trees>
/** One request of one of the 10 interactive trees with the most cache reads. Long sessions are sampled down to about 1,500 rows. */
export type ContextGrowthRow = RowOf<typeof SHAPES.contextGrowth>
/** Interactive requests per weekday (1 = Monday) and hour, in the time zone that the export used. */
export type HeatmapRow = RowOf<typeof SHAPES.heatmap>
/** Interactive tool calls per Monday week and tool group. */
export type ToolMixRow = RowOf<typeof SHAPES.toolMix>
/** Interactive requests per Monday week and model. */
export type ModelMixRow = RowOf<typeof SHAPES.modelMix>
/** Tool calls per project, model and tool group, all origins. */
export type FlowRow = RowOf<typeof SHAPES.flow>
/** One session in one of the 3 interactive trees with the most cache reads. */
export type SubagentRow = RowOf<typeof SHAPES.subagentTree>

export interface GalleryData {
  /**
   * The export files that are not in `app/src/gallery/data/`, for example `trees.json`.
   * - Each missing file gives an empty list (or `shellFailures: null`).
   * - {@link GalleryPage} shows "No chart data yet" when this list is not empty, because the cards expect one complete export.
   */
  missing: readonly string[]
  /** `null` when `shell_failures.json` is missing. */
  shellFailures: ShellFailureData | null
  idleGap: readonly IdleGapRow[]
  trees: readonly TreeRow[]
  contextGrowth: readonly ContextGrowthRow[]
  heatmap: readonly HeatmapRow[]
  toolMix: readonly ToolMixRow[]
  modelMix: readonly ModelMixRow[]
  flow: readonly FlowRow[]
  subagentTree: readonly SubagentRow[]
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

/** The export files, in the order of {@link loadGalleryData}. */
const FILES = [
  'idle_gap.json',
  'trees.json',
  'context_growth.json',
  'heatmap.json',
  'tool_mix.json',
  'model_mix.json',
  'flow.json',
  'subagent_tree.json',
] as const

/**
 * Route loader: fetches every export file once. Vite emits each file as its own asset, so the script bundle stays small.
 * - A missing file gives an empty list and its name in {@link GalleryData.missing}. A fresh clone has no `data/` folder.
 */
export async function loadGalleryData(): Promise<GalleryData> {
  const [shellFailures, files] = await Promise.all([
    loadShellFailures(),
    Promise.all(
      FILES.map((file) => {
        const url = exportUrl(file)
        return url === undefined ? Promise.resolve([]) : fetchJson(url)
      }),
    ),
  ])
  const [idleGap, trees, contextGrowth, heatmap, toolMix, modelMix, flow, subagentTree] = files
  const missing = [...FILES, 'shell_failures.json'].filter((file) => exportUrl(file) === undefined)
  return {
    missing,
    shellFailures,
    idleGap: parseRows('idle_gap.json', idleGap, SHAPES.idleGap),
    trees: parseRows('trees.json', trees, SHAPES.trees),
    contextGrowth: parseRows('context_growth.json', contextGrowth, SHAPES.contextGrowth),
    heatmap: parseRows('heatmap.json', heatmap, SHAPES.heatmap),
    toolMix: parseRows('tool_mix.json', toolMix, SHAPES.toolMix),
    modelMix: parseRows('model_mix.json', modelMix, SHAPES.modelMix),
    flow: parseRows('flow.json', flow, SHAPES.flow),
    subagentTree: parseRows('subagent_tree.json', subagentTree, SHAPES.subagentTree),
  }
}
