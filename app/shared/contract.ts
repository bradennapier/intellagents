/**
 * Shared contract between the Ask server (`app/server/`, bundled to `explorer/server-ai/ai.mjs`) and the Ask UI (`app/src/ask/`).
 * - Source of truth for the shapes: the ask-agent spec, milestones M2 and M3 (not published, see `docs/specs/README.md`).
 * - Every REST route is under `/api/ai/`. The chat stream is `POST /api/chat`. All routes need HTTP Basic auth.
 * - Browser writes require `Sec-Fetch-Site: same-origin`. The MCP endpoint also accepts authenticated clients without browser origin headers.
 * <agent>Change a shape here first, then both sides. The server validates chart specs with {@link chartSpecSchema}; the UI renders only validated specs.</agent>
 */
import { z } from 'zod'
import { projectAiSchema, projectSummarySchema } from './ai-jobs'
import { chatSettingsSchema, DEFAULT_CHAT_SETTINGS } from './chat-settings'

/** Kinds that `classify()` (app/server/sql-guard.ts) returns for one SQL statement. */
export const SqlKind = {
  /** SELECT, WITH, SHOW, DESCRIBE, EXPLAIN. Runs as `reader` through `run_query`. */
  Read: 'read',
  /** Creates or adds outside the core databases. Runs as `agent` through `execute_additive_sql` under the default approval policy. */
  Write: 'write',
  /** Drops, truncates, replaces, deletes or rewrites. Runs as `agent` only after the user clicks Approve. */
  Destructive: 'destructive',
  /** Never runs: materialized, window or live views, forwarding engines, SYSTEM, GRANT and others. */
  Refused: 'refused',
} as const
export type SqlKind = (typeof SqlKind)[keyof typeof SqlKind]

/** Tool names the chat agent can call. The UI registers one tool card per name. */
export const ToolName = {
  DescribeData: 'describe_data',
  RunQuery: 'run_query',
  ExecuteSql: 'execute_sql',
  ExecuteAdditiveSql: 'execute_additive_sql',
  SaveNote: 'save_note',
  ListTags: 'list_tags',
  TagItems: 'tag_items',
  /**
   * Saved one name-based panel in `ai.panels`. History only: the server no longer offers it.
   * <agent>Old threads still hold calls of this tool, so the client keeps its card (`ask/toolkit.ts`). The dashboard tools below replace it.</agent>
   */
  SavePanel: 'save_panel',
  /** Removed one name-based panel. History only, as {@link ToolName.SavePanel}. */
  RemovePanel: 'remove_panel',
  /** Lists the dashboards the account can see, and the older panel groups. Reads only. */
  ListDashboards: 'list_dashboards',
  /** Reads one dashboard or one of its versions. Reads only. */
  ReadDashboard: 'read_dashboard',
  /** Creates a private or shared dashboard after every widget query runs. */
  CreateDashboard: 'create_dashboard',
  /** Changes a dashboard that the account owns, or a private one. Refuses a shared dashboard of another account. */
  UpdateDashboard: 'update_dashboard',
  /** Deletes a dashboard that the account owns. The history keeps it. */
  DeleteDashboard: 'delete_dashboard',
  /** Makes an older version of an owned dashboard the newest version. */
  RestoreDashboard: 'restore_dashboard',
  /** Changes or restores a shared dashboard of another account. Always asks the user first. */
  ChangeSharedDashboard: 'change_shared_dashboard',
  /** Builds an explorer URL and a Markdown link. Reads no data and needs no approval. */
  LinkTo: 'link_to',
} as const
export type ToolName = (typeof ToolName)[keyof typeof ToolName]

/** Tool names that only old threads hold. The server registers none of them. */
export const HISTORY_ONLY_TOOLS: ReadonlySet<ToolName> = new Set([ToolName.SavePanel, ToolName.RemovePanel])

/** Chart kinds the UI can draw with TanStack Charts. */
export const ChartKind = {
  Bar: 'bar',
  Line: 'line',
  Area: 'area',
  Scatter: 'scatter',
  Heatmap: 'heatmap',
  Histogram: 'histogram',
  Sankey: 'sankey',
} as const
export type ChartKind = (typeof ChartKind)[keyof typeof ChartKind]

/** How a bar chart arranges several series. */
export const BarLayout = {
  /** Series stack into one bar: parts of a total. */
  Stacked: 'stacked',
  /** Series stand side by side: compare values. */
  Grouped: 'grouped',
} as const
export type BarLayout = (typeof BarLayout)[keyof typeof BarLayout]

/**
 * A chart over one query result. Every field name must be a column of that result; the server checks this
 * (`validateChartColumns`) before the spec reaches the UI.
 */
export const chartSpecSchema = z.object({
  kind: z.enum([
    ChartKind.Bar,
    ChartKind.Line,
    ChartKind.Area,
    ChartKind.Scatter,
    ChartKind.Heatmap,
    ChartKind.Histogram,
    ChartKind.Sankey,
  ]),
  /** Category or time column. For sankey: the source column. */
  x: z.string().min(1),
  /** Value column. For sankey: the target column. */
  y: z.string().min(1),
  /** Optional column that splits the marks into colored series. For sankey: the value column. */
  series: z.string().min(1).optional(),
  /** How a bar chart arranges several series. Older charts stack by default. */
  barLayout: z.enum(BarLayout).optional(),
  logX: z.boolean().optional(),
  logY: z.boolean().optional(),
  title: z.string().max(200).optional(),
})
export type ChartSpec = z.infer<typeof chartSpecSchema>

/** One column of a query result, with its ClickHouse type name. */
export const resultColumnSchema = z.object({ name: z.string(), type: z.string() })
export type ResultColumn = z.infer<typeof resultColumnSchema>

/**
 * Output of the `run_query` tool as the UI receives it.
 * - `rows` holds at most 500 rows; `rowCount` is the full count (capped by the server row cap of 10,000).
 * - The model receives a shorter form (columns, row count, elapsed time, at most 50 rows) in the model input.
 */
export const runQueryOutputSchema = z.object({
  title: z.string(),
  sql: z.string(),
  columns: z.array(resultColumnSchema),
  rows: z.array(z.record(z.string(), z.unknown())),
  rowCount: z.number().int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  chart: chartSpecSchema.optional(),
})
export type RunQueryOutput = z.infer<typeof runQueryOutputSchema>

/** Output of `execute_sql`. A destructive statement runs only after approval. */
export const executeSqlOutputSchema = z.object({
  sql: z.string(),
  kind: z.enum([SqlKind.Read, SqlKind.Write, SqlKind.Destructive, SqlKind.Refused]),
  ok: z.boolean(),
  message: z.string(),
})
export type ExecuteSqlOutput = z.infer<typeof executeSqlOutputSchema>

/** Note kinds that `save_note` accepts. */
export const NoteKind = {
  Summary: 'summary',
  Answer: 'answer',
  Finding: 'finding',
  Headline: 'headline',
  KeyPoints: 'key-points',
  /** Replaces the default title for a session or subagent session in every list. */
  Title: 'title',
} as const
export type NoteKind = (typeof NoteKind)[keyof typeof NoteKind]

/** Upper size of the serialized `context` of a chat request, in UTF-16 code units. The dock trims to it; the server caps its data block to it. */
export const CHAT_CONTEXT_MAX = 8192

const filterValue = z.string().max(500).optional()

/**
 * The effective global filters that the dock sends with a message: defaults applied, `from` and `to` as UTC ISO times.
 * - Each field name equals the saved-query parameter it feeds. `origin` `''` means all origins. `project` `(none)` means sessions without a project.
 * - Absent from the request: the user hid the filters, so the agent answers unfiltered.
 */
export const chatFiltersSchema = z.object({
  range: filterValue,
  from: filterValue,
  to: filterValue,
  tz: filterValue,
  origin: filterValue,
  project: filterValue,
  host: filterValue,
  harness: filterValue,
  client: filterValue,
  model: filterValue,
  ticket: filterValue,
  pr: filterValue,
})
export type ChatFilters = z.infer<typeof chatFiltersSchema>

/** The "Ask about this" target of a chat request. Mirrors `AgentFocus` in `app/src/shell/agent-context.ts`. */
export const chatFocusSchema = z.object({
  kind: z.string().max(40),
  title: z.string().max(500),
  queryName: z.string().max(200).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  summary: z.string().max(CHAT_CONTEXT_MAX).optional(),
})

/**
 * The page the user has open when they send a message. Every field is optional: the user can hide the page from the agent.
 * @see {@link CHAT_CONTEXT_MAX} for the size limit.
 */
export const chatContextSchema = z.object({
  /** Path and search of the page, without the `/app` base, the filter keys when filters are hidden, and `ask`. */
  route: z.string().max(4000).optional(),
  sessionId: z.string().max(200).optional(),
  partUid: z.string().max(200).optional(),
  focus: chatFocusSchema.optional(),
})
export type ChatContext = z.infer<typeof chatContextSchema>

/** Ask fields after the server reads the TanStack chat request and its forwarded properties. */
export const chatRequestSchema = z.object({
  threadId: z.string().min(1),
  /** The TanStack request parser checks the wire messages before Ask reads them. */
  messages: z.array(z.unknown()),
  /** One id from `GET /api/ai/models`. */
  model: z.string().min(1),
  /**
   * The `providerId` of the model in `GET /api/ai/models`.
   * - Absent: the first provider whose list has `model`, so a client of the time before providers keeps working.
   */
  provider: z.string().min(1).max(64).optional(),
  settings: chatSettingsSchema.default(DEFAULT_CHAT_SETTINGS),
  /**
   * The effective filters of the page, unless the user turned the filters chip off.
   * <agent>Model input only: `chat.ts` adds it as a data block to the newest user message and never stores it.</agent>
   */
  filters: chatFiltersSchema.optional(),
  /** The page context, unless the user turned the page chip off. Same handling as {@link chatRequestSchema} `filters`. */
  context: chatContextSchema.optional(),
})
export type ChatRequest = z.infer<typeof chatRequestSchema>

/** `GET /api/ai/models` items. The first item is the default. */
export const modelInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  /**
   * The `owned_by` of the catalog row, else `proxy`. Always `anthropic` for an `anthropic-compatible` provider.
   * - The value `anthropic` selects the Anthropic adapter (`shared/model-adapter.ts`).
   */
  provider: z.string().min(1),
  /** The provider that serves the model: an ID of `GET /api/ai/providers`, or `installer`. */
  providerId: z.string().min(1),
  /** The provider name, for the group label of a model picker. */
  providerName: z.string(),
  unavailableReason: z.string().optional(),
})
export type ModelInfo = z.infer<typeof modelInfoSchema>

/** `GET /api/ai/threads` items, newest first. */
export const threadSummarySchema = z.object({
  threadId: z.string(),
  title: z.string(),
  model: z.string(),
  archived: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type ThreadSummary = z.infer<typeof threadSummarySchema>

/** `POST /api/ai/threads` body; the server answers with a {@link ThreadSummary}. */
export const createThreadSchema = z.object({
  threadId: z.string().min(1).optional(),
  title: z.string().max(200).optional(),
  model: z.string().optional(),
  /** The `providerId` of `model`. Same rule as {@link chatRequestSchema} `provider`. */
  provider: z.string().min(1).max(64).optional(),
})

/** `PATCH /api/ai/threads/:id` body. */
export const updateThreadSchema = z.object({ title: z.string().max(200).optional(), archived: z.boolean().optional() })

export type { StoredMessage } from './history'

/** `GET /api/ai/tags` items. */
export const tagCountSchema = z.object({
  tag: z.string(),
  sessions: z.number().int().nonnegative(),
  parts: z.number().int().nonnegative(),
})
export type TagCount = z.infer<typeof tagCountSchema>

/** `GET /api/ai/notes` items (filter with `?session_id=`). */
export const noteSchema = z.object({
  noteId: z.string(),
  kind: z.enum([
    NoteKind.Summary,
    NoteKind.Answer,
    NoteKind.Finding,
    NoteKind.Headline,
    NoteKind.KeyPoints,
    NoteKind.Title,
  ]),
  sessionId: z.string(),
  partUid: z.string(),
  threadId: z.string(),
  title: z.string(),
  body: z.string(),
  model: z.string(),
  createdAt: z.string(),
})
export type Note = z.infer<typeof noteSchema>

/** `GET /api/ai/panels` items: saved dashboard panels. */
export const panelSchema = z.object({
  panelId: z.string(),
  dashboard: z.string(),
  title: z.string(),
  sql: z.string(),
  chart: chartSpecSchema,
  threadId: z.string(),
  createdAt: z.string(),
})
export type Panel = z.infer<typeof panelSchema>

/** Tabs of the Saved page. The value is the `tab` search param of `/app/saved`. */
export const SavedTab = {
  /** Notes from `save_note`, grouped by kind. The default tab. */
  Notes: 'notes',
  /** Tags from `tag_items`, each with the sessions it marks. */
  Tags: 'tags',
  /** Panels from `save_panel`, grouped by dashboard. Each panel runs its SQL when the tab opens. */
  Dashboards: 'dashboards',
} as const
export type SavedTab = (typeof SavedTab)[keyof typeof SavedTab]

/**
 * Explorer pages that `link_to` can link to.
 * <agent>`buildLink` in `app/server/links.ts` maps each view to a URL for each link style. Add a view there and in its tests in the same change.</agent>
 */
export const LinkView = {
  /** The overview page with the filters. */
  Overview: 'overview',
  /** The sessions list. Takes `q` as its text search. */
  Sessions: 'sessions',
  /** One session transcript. Needs `sessionId`. Takes `partUid` to open at a part and `find` to mark text. */
  Session: 'session',
  /** Full-text search over content parts. Takes `q` and `kind`. */
  Search: 'search',
  /** The compare page. Takes `metric`, `dim` and `split`. Only the old explorer has it. */
  Compare: 'compare',
  /** One saved query page. Needs `queryName`. Only the old explorer has it. */
  Query: 'query',
  /** An Ask thread. Takes `threadId`. */
  Ask: 'ask',
  /** The Saved page: notes, tags and dashboards. Takes `tab` and `tag`. */
  Saved: 'saved',
  /** The chart gallery. */
  Charts: 'charts',
} as const
export type LinkView = (typeof LinkView)[keyof typeof LinkView]

/** Output of `link_to`. The model copies `markdown` into its answer. */
export const linkOutputSchema = z.object({
  /** Absolute explorer URL. Every value in it is percent-encoded. */
  url: z.url(),
  /** `[label](url)`, with brackets, backslashes, and table separators escaped in the label. */
  markdown: z.string().min(1),
  label: z.string().min(1),
})
export type LinkOutput = z.infer<typeof linkOutputSchema>

/** The longest stored URL in {@link projectSettingsInputSchema}. */
export const PROJECT_URL_MAX = 300
/** The most ticket prefixes that one project can store. */
export const TICKET_PREFIXES_MAX = 10
/**
 * One ticket prefix, after the server changes it to upper case: 2 to 10 letters.
 * <agent>The same form as the candidates that `idb_tickets` extracts (`stack/sql/001-schema.sql`) and as the regular expression of `idb_project_tickets` (`stack/sql/097-projects.sql`). Change all three together.</agent>
 */
export const TICKET_PREFIX_PATTERN = /^[A-Z]{2,10}$/
/**
 * The prefixes that `idb_tickets` never extracts, because they start standard names such as UTF-8 or SHA-256. A stored prefix from this list would have no effect.
 * <agent>A copy of the exclusion list of `idb_tickets` in `stack/sql/001-schema.sql`. `app/server/projects.test.ts` compares the two lists.</agent>
 */
export const TICKET_PREFIX_EXCLUDED: readonly string[] = [
  'UTF',
  'SHA',
  'ISO',
  'GPT',
  'RFC',
  'CVE',
  'AES',
  'RSA',
  'TLS',
  'HTTP',
  'UTC',
  'GMT',
  'PEP',
  'ES',
  'MD',
  'IP',
  'IPV',
  'SSL',
  'H',
  'P',
  'X',
  'V',
  'R',
  'T',
  'TOP',
  'PHASE',
  'STEP',
  'ROUND',
  'M',
  'DNS',
  'NO',
]
/** The longest project name in the `/api/ai/projects/<project>` path, after decoding. */
export const PROJECT_NAME_MAX = 200
/** The longest project alias. */
export const PROJECT_ALIAS_MAX = 80
/** The placeholder that a ticket link template must contain exactly one time. */
export const TICKET_ID_PLACEHOLDER = '{id}'

/**
 * Project names with a special meaning in `ai.projects` and in the `/api/ai/projects/<project>` path.
 * <agent>The SQL ticket rule (`idb_project_ticket_prefixes` in `stack/sql/097-projects.sql`) also reads `'*'` as the defaults. Change both together.</agent>
 */
export const ProjectKey = {
  /** The defaults for every project. A DELETE of it is refused. */
  Defaults: '*',
  /** The stored name of the "no project" row: the sessions whose `project` is empty. */
  None: '',
  /** The path segment for {@link ProjectKey.None}, because a path segment cannot be empty. The filter bar uses the same word. */
  NonePath: '(none)',
} as const
export type ProjectKey = (typeof ProjectKey)[keyof typeof ProjectKey]

/**
 * The ingest choice of a project: the `ingest` column of `ai.projects` (`stack/sql/100-discovery.sql`).
 * - The collector reads it through `idb.ingest_rules` before each sweep (`bin/idb` IngestRules). Off stops new lines only: stored lines stay.
 */
export const IngestMode = {
  /** Follow the {@link ProjectKey.Defaults} row: "Ingest all discovered projects and sessions". The defaults row never has this value. */
  Inherit: 'inherit',
  /** The collector sends the sessions of the project, also when the defaults row is off. */
  On: 'on',
  /** The collector sends no new line of the project, also when the defaults row is on. */
  Off: 'off',
} as const
export type IngestMode = (typeof IngestMode)[keyof typeof IngestMode]

function isHttpUrl(text: string): boolean {
  try {
    const { protocol } = new URL(text)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** White space or a control character. `new URL` drops some of them before it parses, so the parsed URL would differ from the stored text. */
const URL_UNSAFE_CHARACTER = /[\s\u0000-\u001F\u007F]/

const storedUrl = (name: string) =>
  z
    .string()
    .trim()
    .max(PROJECT_URL_MAX, `The ${name} must have ${PROJECT_URL_MAX} characters or fewer.`)
    .refine(
      (text) => !URL_UNSAFE_CHARACTER.test(text),
      `The ${name} must not contain spaces, tabs or control characters.`,
    )
    .refine((text) => text === '' || isHttpUrl(text), `The ${name} must be empty or an http: or https: URL.`)

/** The error text of a Defaults save with no prefix. */
export const DEFAULTS_NEED_PREFIX = 'The defaults need at least one ticket prefix.'

/**
 * `PUT /api/ai/projects/<project>` body. Empty values mean "use the detected repository" or "use the defaults".
 * - Each field is optional. The server keeps the stored value of each field that the body does not have (`ProjectStore.put`).
 * - The URLs are stored as typed (trimmed), never normalized: `new URL().href` would encode `{id}`.
 * - The defaults row has its own rule: {@link defaultsSettingsInputSchema}.
 */
export const projectSettingsInputSchema = z
  .object({
    repo_url: storedUrl('repository URL'),
    /** Changed to upper case, then duplicates removed, in input order. */
    ticket_prefixes: z
      .array(
        z
          .string()
          .trim()
          .toUpperCase()
          .regex(TICKET_PREFIX_PATTERN, 'Each ticket prefix must be 2 to 10 letters, for example ENG.')
          .refine(
            (prefix) => !TICKET_PREFIX_EXCLUDED.includes(prefix),
            'The ticket finder skips this prefix, because it starts standard names such as UTF-8 or SHA-256. Choose another prefix.',
          ),
      )
      .max(TICKET_PREFIXES_MAX, `Give ${TICKET_PREFIXES_MAX} ticket prefixes or fewer.`)
      .transform((prefixes) => [...new Set(prefixes)]),
    ticket_url: storedUrl('ticket link').refine(
      (text) => text === '' || text.split(TICKET_ID_PLACEHOLDER).length === 2,
      `The ticket link must contain ${TICKET_ID_PLACEHOLDER} exactly one time.`,
    ),
    /** The display name. `''` shows the project name. Filters, URLs and queries always use the project name. */
    alias: z
      .string()
      .trim()
      .max(PROJECT_ALIAS_MAX, `An alias must have ${PROJECT_ALIAS_MAX} characters or fewer.`)
      .refine((text) => !/[\u0000-\u001F\u007F]/.test(text), 'An alias must not contain control characters.'),
    /**
     * True: the row filters of the `reader` and `agent` users remove the data of the project (`stack/clickhouse/users.d/idb.xml`).
     * The data stays stored, and the collector still sends it.
     */
    hidden: z.boolean(),
    /** The ingest choice. `*` takes only {@link IngestMode.On} or {@link IngestMode.Off}. */
    ingest: z.enum(IngestMode),
  })
  .partial()

/**
 * `PUT /api/ai/projects/*` body: the defaults need 1 or more prefixes.
 * <agent>With 0 default prefixes, `idb_project_tickets` finds no ticket in any project, and the ticket check of `migrate` (`scripts/stack.py`) stops.</agent>
 */
export const defaultsSettingsInputSchema = projectSettingsInputSchema
  .refine((input) => input.ticket_prefixes === undefined || input.ticket_prefixes.length > 0, {
    path: ['ticket_prefixes'],
    message: DEFAULTS_NEED_PREFIX,
  })
  .refine((input) => !input.alias && !input.hidden, 'The defaults cannot have an alias and cannot be hidden.')
  .refine((input) => input.ingest !== IngestMode.Inherit, {
    path: ['ingest'],
    message: 'The defaults are on or off. Only a project can follow the defaults.',
  })

/** The schema of a PUT body for one project name: {@link defaultsSettingsInputSchema} for `*`, else {@link projectSettingsInputSchema}. */
export function settingsInputSchemaFor(
  project: string,
): typeof projectSettingsInputSchema | typeof defaultsSettingsInputSchema {
  return project === ProjectKey.Defaults ? defaultsSettingsInputSchema : projectSettingsInputSchema
}
export type ProjectSettingsInput = z.infer<typeof projectSettingsInputSchema>

/** The ticket settings that apply to a project: its own non-empty values, else the defaults. */
export const ticketSettingsSchema = z.object({ ticket_prefixes: z.array(z.string()), ticket_url: z.string() })
export type TicketSettings = z.infer<typeof ticketSettingsSchema>

/** One machine of a project in {@link projectItemSchema}: its top-level sessions and its project folder. */
export const projectHostSchema = z.object({
  /** The machine name (`idb.sessions.host`). */
  host: z.string(),
  /** Top-level sessions of the project on this machine. */
  sessions: z.number().int().nonnegative(),
  /** First and last activity on this machine (ISO times). */
  first_ts: z.string(),
  last_ts: z.string(),
  /**
   * The folder of the main checkout on this machine, as stored, or `''`.
   * - The non-worktree folder whose last path part equals the project name, else the most frequent non-worktree folder.
   * - A folder under `.claude/worktrees/`, `.t3/worktrees/` or `.worktrees/` never counts, also when the session has no `worktree` value.
   * - `''` for a machine with sessions only in worktrees, and always for the "no project" row.
   */
  folder: z.string(),
  /** Sessions with `folder` as their folder and no worktree. 0 when `folder` is `''`. */
  folder_sessions: z.number().int().nonnegative(),
  /** Different session folders of the project on this machine, worktree folders included. */
  folders: z.number().int().nonnegative(),
  /** Sessions that ran in a linked worktree (`worktree != ''`). */
  worktree_sessions: z.number().int().nonnegative(),
})
export type ProjectHost = z.infer<typeof projectHostSchema>

/** One agent program of a project in {@link projectItemSchema}. */
export const projectAgentSchema = z.object({
  /** `claude-code` or `codex` (`idb.sessions.harness`). */
  harness: z.string(),
  /** Top-level sessions of the project with this program. */
  sessions: z.number().int().nonnegative(),
  /** The model of most of these sessions, for the mark of the program (`HarnessMark`). `''` when no session has a model. */
  model: z.string(),
})
export type ProjectAgent = z.infer<typeof projectAgentSchema>

/**
 * One item of `GET /api/ai/projects`, and the answer of a PUT.
 * <agent>The server always sends `hosts`, `agents`, `worktrees`, `branches`, `first_ts`, `alias` and `hidden`. They are optional only so that older literals of this type still compile.</agent>
 */
export const projectItemSchema = z.object({
  /** The project name as in `idb.sessions.project`. `''` = the sessions with no project. `'*'` only in the answer of a PUT of the defaults. */
  project: z.string(),
  /** Top-level sessions of the project, for all time. */
  sessions: z.number().int().nonnegative(),
  /** The newest activity of a top-level session (ISO time), or `''` for a project with a settings row and no sessions. */
  last_ts: z.string(),
  /** The most frequent `owner/name` repository among the project's top-level sessions, or `''`. */
  detected_repo: z.string(),
  /** `https://github.com/<detected_repo>`, or `''`. */
  detected_repo_url: z.string(),
  /** The stored values. Empty = not set. */
  repo_url: z.string(),
  ticket_prefixes: z.array(z.string()),
  ticket_url: z.string(),
  /** True when the project has its own settings row. A row that holds only an alias, the hidden state or AI job settings does not count. */
  configured: z.boolean(),
  /** The values that apply: the stored value when set, else the detected URL or the defaults. */
  effective: ticketSettingsSchema.extend({ repo_url: z.string() }),
  /** The first activity of a top-level session (ISO time), or `''` like {@link projectItemSchema} `last_ts`. */
  first_ts: z.string().optional(),
  /** One entry per machine with top-level sessions of the project, most sessions first. */
  hosts: z.array(projectHostSchema).optional(),
  /** One entry per agent program, most sessions first. */
  agents: z.array(projectAgentSchema).optional(),
  /** Different worktree names of the project's top-level sessions (`worktree != ''`). */
  worktrees: z.number().int().nonnegative().optional(),
  /** Different branch names (not empty, not `HEAD`). Each session counts with its last branch (`idb.agents`), so a branch that a session left counts only through other sessions. */
  branches: z.number().int().nonnegative().optional(),
  /** The display name, or `''` for none. The UI shows it in place of `project`, with `project` in a tooltip. */
  alias: z.string().optional(),
  /**
   * True when the owner hid the project.
   * - The row filters remove its sessions, so `sessions` is 0 and `hosts` and `agents` are empty.
   * - Settings shows only its name. No other page lists it.
   */
  hidden: z.boolean().optional(),
  /** The stored AI job settings (spec settings-onboarding M5). A project with no row inherits each value. */
  ai: projectAiSchema.optional(),
  /** The newest project summary, or `null`. Always `null` for a hidden project: the row filter removes its summaries. */
  summary: projectSummarySchema.nullable().optional(),
  /** The own ingest choice of the project. The collector applies the defaults row when it is {@link IngestMode.Inherit}. */
  ingest: z.enum(IngestMode).optional(),
})
export type ProjectItem = z.infer<typeof projectItemSchema>

/**
 * `GET /api/ai/projects`. `projects` is newest activity first.
 * - `canChange`: true for an owner account. `PUT` and `DELETE` answer 403 for another account.
 */
export const projectListSchema = z.object({
  defaults: ticketSettingsSchema,
  projects: z.array(projectItemSchema),
  canChange: z.boolean().optional(),
  /** The AI job settings of the `*` row, with the app defaults in place of `inherit` (`resolvedDefaults` in `ai-jobs.ts`). */
  ai_defaults: projectAiSchema.optional(),
})
export type ProjectList = z.infer<typeof projectListSchema>
