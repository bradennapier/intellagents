/**
 * The model of the session Hooks tab (spec hook-inventory, spec ai-feature-followups M3): which hook sources apply to a session, how recorded runs join hook keys, and the event and source groups.
 * - Inputs: `queries/session_hook_runs.sql` (one row per hook that ran) and `queries/hook_inventory.sql` (each active source of the machine and agent, with its hook key).
 * - One card for each hook key, or for the keys that share a run group. The other cards go to the group {@link OTHER_RUNS}.
 * - Pure functions only. `SessionHooks.tsx` renders the cards.
 * @packageDocumentation
 */
import {
  type HookAnalysis,
  HookAgent,
  HookAnalysisStatus,
  HookSourceKind,
  ScriptStatus,
} from '../../../../shared/hook-analysis'

/** The saved queries of the tab. */
export const HooksQuery = {
  Runs: 'session_hook_runs',
  Inventory: 'hook_inventory',
  Version: 'hook_version',
} as const

/** A note that a card shows about its sources or its runs. */
export const SourceNote = {
  /** No applying source, but a source of another folder has the same command. */
  OtherFolder: 'other-folder',
  /** No source has the command: the hook was removed, or it comes from a source that the collector does not read. */
  NotInConfig: 'not-in-config',
  /** A run that does not name its command joined the card: exactly one applying key of the event matches the tool. */
  MatchedByEvent: 'matched-by-event',
  /** The runs of the event that do not name their command, and match no single key. */
  NoCommand: 'no-command',
} as const
export type SourceNote = (typeof SourceNote)[keyof typeof SourceNote]

/** The status chip of a card: the runs of this session. */
export const CardStatus = {
  /** A recorded run of this session failed. */
  Failed: 'failed',
  /** The hook has recorded runs in this session, and none failed. */
  Ran: 'ran',
  /** No recorded run in this session. */
  None: 'none',
} as const
export type CardStatus = (typeof CardStatus)[keyof typeof CardStatus]

/** What a card holds. */
export const CardKind = {
  /** One hook key, or the keys that share a run group. */
  Hook: 'hook',
  /** The runs of one event that name no command and match no single key. */
  NoCommand: 'no-command',
  /** A run whose command no source of the config has. */
  NotInConfig: 'not-in-config',
} as const
export type CardKind = (typeof CardKind)[keyof typeof CardKind]

/** The group id of the last group of an event: the runs that match no single key, and the runs that match no source. */
export const OTHER_RUNS = 'other'

/** The events in run order. Other events follow by name. */
export const EVENT_ORDER = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'PreCompact',
  'SessionEnd',
] as const

/** One plain line about when each event runs. */
const EVENT_WHEN: Readonly<Record<string, string>> = {
  SessionStart: 'Runs when a session starts or resumes.',
  UserPromptSubmit: 'Runs when the user sends a prompt, before the agent reads it.',
  PreToolUse: 'Runs before the agent uses a tool. A hook can block the tool.',
  PermissionRequest: 'Runs when the agent asks for permission to use a tool.',
  PostToolUse: 'Runs after a tool completes.',
  PostToolUseFailure: 'Runs after a tool fails.',
  Notification: 'Runs when the agent sends a notification.',
  SubagentStart: 'Runs when a subagent starts.',
  SubagentStop: 'Runs when a subagent finishes.',
  Stop: 'Runs when the agent finishes a reply. A hook can make the agent continue.',
  PreCompact: 'Runs before the agent compacts the context.',
  SessionEnd: 'Runs when the session ends.',
}

/** The events whose matcher names tools. */
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'])

/** The source kinds in group order, after the plugins. */
const KIND_ORDER: readonly string[] = [
  HookSourceKind.Plugin,
  HookSourceKind.User,
  HookSourceKind.Project,
  HookSourceKind.Local,
  HookSourceKind.Managed,
  HookSourceKind.System,
]

/** The plain name of each source kind. A plugin source adds the plugin name ({@link sourceName}). */
export const SOURCE_NAMES: Readonly<Record<string, string>> = {
  [HookSourceKind.Plugin]: 'Plugin',
  [HookSourceKind.User]: 'Your settings',
  [HookSourceKind.Project]: 'Project settings',
  [HookSourceKind.Local]: 'Local project settings',
  [HookSourceKind.Managed]: 'Managed policy',
  [HookSourceKind.System]: 'System settings',
}

/** One row of `session_hook_runs`. */
export interface RunGroup {
  harness: string
  host: string
  event: string
  /** The command, or `''` when no record of the group names it. */
  command: string
  /** The hook name of a group with no command. */
  groupName: string
  runs: number
  failures: number
  avgMs: number | null
  maxMs: number | null
  firstTs: string
  lastTs: string
  lastPart: string
  lastFailurePart: string
  lastNode: string
  hookNames: string[]
  exitCodes: number[]
}

/** One row of `hook_inventory`: an active source with its version facts, its hook key and the stored analysis of the key. */
export interface InventoryRow {
  sourceKind: string
  sourcePath: string
  sourceLabel: string
  folder: string
  disabledIn: string[]
  versionId: string
  /** The hook key of the version (`stack/sql/103-hook-keys.sql`). `''` before the key query runs. */
  hookKey: string
  event: string
  matcher: string
  /** The `if` rule of the handler, for example `Bash(git push*)`. */
  ifRule: string
  command: string
  expandedCommand: string
  scriptPath: string
  handlerType: string
  scriptStatus: string
  scriptBytes: number
  /** The newest analysis row of any version of the key. */
  analysis: HookAnalysis | null
  allRuns: number
  allFailures: number
  commandlessRuns: number
}

/** The machine, agent and folder of the session that the tab shows: its root node. */
export interface SessionScope {
  host: string
  harness: string
  cwd: string
}

/** The link target of a run: the part and the node that holds it. `part` is `''` when there is none. */
export interface RunLink {
  part: string
  node: string
}

/** The recorded runs of a card in this session: the sum of its run groups. */
export interface CardRuns {
  runs: number
  failures: number
  /** The average of the run groups, weighted by their runs. */
  avgMs: number | null
  maxMs: number | null
  lastTs: string
  exitCodes: number[]
  last: RunLink
  lastFailure: RunLink
}

export interface HookCard {
  /** A stable React key. */
  id: string
  event: string
  kind: CardKind
  /** The heading of the card ({@link hookName}). */
  name: string
  /** The command, or `''` for the card of the runs that name no command. */
  command: string
  /** The hook keys of the card. Empty for a card of {@link OTHER_RUNS}. */
  keys: string[]
  /** The sources of the keys in group order: the applying ones, else the ones of another folder. */
  sources: InventoryRow[]
  /** The level 2 group: the group of the first source ({@link groupOf}), or {@link OTHER_RUNS}. */
  group: string
  status: CardStatus
  runs: CardRuns | null
  /** The tools of the recorded runs. A card with no run lists the tools that its matchers name. */
  tools: string[]
  notes: SourceNote[]
  /** The runs of the same event that do not name their hook. One of them can be this hook. */
  commandlessRuns: number
}

/** One level 2 group of an event. */
export interface HookGroup {
  id: string
  /** The source kind of the group, or {@link OTHER_RUNS}. */
  kind: string
  /** "Plugin security-guidance", "Your settings", "Other runs". */
  name: string
  /** The plugin name of a plugin group, else `''`. */
  plugin: string
  /** Small secondary text: the marketplace of a plugin. */
  extra: string
  cards: HookCard[]
}

/** One level 1 section: an event that has a hook in the session. */
export interface EventSection {
  event: string
  when: string
  /** The open state at the first render. */
  open: boolean
  status: CardStatus
  hooks: number
  runs: number
  failures: number
  groups: HookGroup[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value))
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0)
const maybe = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : num(value)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)]

export function parseRunGroups(rows: readonly Record<string, unknown>[]): RunGroup[] {
  return rows.map((row) => ({
    harness: text(row.harness),
    host: text(row.host),
    event: text(row.event),
    command: text(row.hook_command),
    groupName: text(row.group_name),
    runs: num(row.runs),
    failures: num(row.failures),
    avgMs: maybe(row.avg_ms),
    maxMs: maybe(row.max_ms),
    firstTs: text(row.first_ts),
    lastTs: text(row.last_ts),
    lastPart: text(row.last_part),
    lastFailurePart: text(row.last_failure_part),
    lastNode: text(row.last_node),
    hookNames: list(row.hook_names).map(text),
    exitCodes: list(row.exit_codes).map(num),
  }))
}

function analysisOf(row: Record<string, unknown>): HookAnalysis | null {
  const status = text(row.analysis_status)
  if (status !== HookAnalysisStatus.Done && status !== HookAnalysisStatus.Failed) return null
  return {
    status,
    model: text(row.analysis_model),
    sent_script: num(row.sent_script) === 1,
    executes: text(row.executes),
    effect: text(row.effect),
    purpose: text(row.purpose),
    unexpected: num(row.unexpected) === 1,
    unexpected_reason: text(row.unexpected_reason),
    unused: num(row.unused) === 1,
    unused_reason: text(row.unused_reason),
    error: text(row.analysis_error),
    updated_at: text(row.analyzed_at),
  }
}

export function parseInventory(rows: readonly Record<string, unknown>[]): InventoryRow[] {
  return rows.map((row) => ({
    sourceKind: text(row.source_kind),
    sourcePath: text(row.source_path),
    sourceLabel: text(row.source_label),
    folder: text(row.folder),
    disabledIn: list(row.disabled_in).map(text),
    versionId: text(row.version_id),
    hookKey: text(row.hook_key),
    event: text(row.event),
    matcher: text(row.matcher),
    ifRule: text(row.if_rule),
    command: text(row.command),
    expandedCommand: text(row.expanded_command),
    scriptPath: text(row.script_path),
    handlerType: text(row.handler_type),
    scriptStatus: text(row.script_status),
    scriptBytes: num(row.script_bytes),
    analysis: analysisOf(row),
    allRuns: num(row.all_runs),
    allFailures: num(row.all_failures),
    commandlessRuns: num(row.commandless_runs),
  }))
}

/** True when the source applies to the session: same machine and agent (the query), and a global source not turned off for the folder, or a source of the folder itself. */
export function appliesTo(source: InventoryRow, scope: SessionScope): boolean {
  return source.folder === '' ? !source.disabledIn.includes(scope.cwd) : source.folder === scope.cwd
}

/**
 * True when a matcher matches a tool name, by the Claude Code rule: `''` or `*` matches every tool; else a whole-name regular
 * expression; a matcher that is not a valid regular expression must equal the name.
 */
export function matcherMatches(matcher: string, tool: string): boolean {
  if (!matcher || matcher === '*') return true
  if (!tool) return false
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool)
  } catch {
    return matcher === tool
  }
}

/** The tool of a hook name such as `PostToolUse:Write`. `''` for a name with no tool. */
export function toolOf(hookName: string): string {
  const index = hookName.indexOf(':')
  return index === -1 ? '' : hookName.slice(index + 1)
}

/** The key of a source. A row with no key (an explorer before the key query) counts its version as its key. */
const keyOf = (source: InventoryRow) => source.hookKey || source.versionId

/** The heading of a card: the file name of the script, else the command. */
export function hookName(command: string, scriptPath: string): string {
  return scriptPath ? scriptPath.slice(scriptPath.lastIndexOf('/') + 1) || scriptPath : command
}

/** The name and the marketplace of a plugin source label (`name@marketplace`). */
export function pluginOf(label: string): { name: string; marketplace: string } {
  const at = label.lastIndexOf('@')
  return at <= 0 ? { name: label, marketplace: '' } : { name: label.slice(0, at), marketplace: label.slice(at + 1) }
}

/** The plain name of a source: "Plugin security-guidance", "Your settings". */
export function sourceName(source: Pick<InventoryRow, 'sourceKind' | 'sourceLabel'>): string {
  const kind = SOURCE_NAMES[source.sourceKind] ?? source.sourceKind
  return source.sourceKind === HookSourceKind.Plugin ? `${kind} ${pluginOf(source.sourceLabel).name}`.trim() : kind
}

/** The level 2 group of a source: `plugin:<name>` for a plugin, else the source kind. */
export function groupOf(source: InventoryRow): string {
  return source.sourceKind === HookSourceKind.Plugin
    ? `${HookSourceKind.Plugin}:${pluginOf(source.sourceLabel).name}`
    : source.sourceKind
}

const kindRank = (kind: string) => {
  const index = KIND_ORDER.indexOf(kind)
  return index === -1 ? KIND_ORDER.length : index
}

/** Group order: plugins by name, then the kinds of {@link KIND_ORDER}, then the folder and the path. */
function compareSources(a: InventoryRow, b: InventoryRow): number {
  return (
    kindRank(a.sourceKind) - kindRank(b.sourceKind) ||
    groupOf(a).localeCompare(groupOf(b)) ||
    a.folder.localeCompare(b.folder) ||
    a.sourcePath.localeCompare(b.sourcePath)
  )
}

/** The tools that simple matchers name, such as `Edit|Write`. A pattern or an empty matcher names none. */
function matcherTools(event: string, matchers: readonly string[]): string[] {
  if (!TOOL_EVENTS.has(event)) return []
  return unique(
    matchers.flatMap((matcher) => (/^[A-Za-z0-9_]+(\|[A-Za-z0-9_]+)*$/.test(matcher) ? matcher.split('|') : [])),
  ).sort()
}

const runNameOf = (group: RunGroup) => group.groupName || group.hookNames[0] || ''

/** The tools of the runs of a tool event. The name suffix of another event is not a tool (`SessionStart:startup`). */
function toolsOfRuns(groups: readonly RunGroup[]): string[] {
  return unique(
    groups
      .filter((group) => TOOL_EVENTS.has(group.event))
      .flatMap((group) => [...group.hookNames, group.groupName].map(toolOf))
      .filter(Boolean),
  ).sort()
}

function sumRuns(groups: readonly RunGroup[]): CardRuns | null {
  if (!groups.length) return null
  const newest = (items: readonly RunGroup[], part: (group: RunGroup) => string): RunLink => {
    const best = items
      .filter((group) => part(group))
      .reduce<RunGroup | null>((top, group) => (!top || group.lastTs > top.lastTs ? group : top), null)
    return best ? { part: part(best), node: best.lastNode } : { part: '', node: '' }
  }
  const timed = groups.filter((group) => group.avgMs !== null)
  const timedRuns = timed.reduce((sum, group) => sum + group.runs, 0)
  const maxes = groups.flatMap((group) => (group.maxMs === null ? [] : [group.maxMs]))
  return {
    runs: groups.reduce((sum, group) => sum + group.runs, 0),
    failures: groups.reduce((sum, group) => sum + group.failures, 0),
    avgMs: timedRuns ? timed.reduce((sum, group) => sum + (group.avgMs ?? 0) * group.runs, 0) / timedRuns : null,
    maxMs: maxes.length ? Math.max(...maxes) : null,
    lastTs: groups.reduce((top, group) => (group.lastTs > top ? group.lastTs : top), ''),
    exitCodes: unique(groups.flatMap((group) => group.exitCodes)).sort((a, b) => a - b),
    last: newest(groups, (group) => group.lastPart),
    lastFailure: newest(
      groups.filter((group) => group.failures > 0),
      (group) => group.lastFailurePart,
    ),
  }
}

const statusOf = (runs: CardRuns | null): CardStatus =>
  !runs ? CardStatus.None : runs.failures ? CardStatus.Failed : CardStatus.Ran

/**
 * The cards of the tab: one for each hook key that applies to the session or ran in it.
 * - A run group with a command joins the keys of the applying sources with an equal `command` or `expanded_command`, else the keys of any source with that command ({@link SourceNote.OtherFolder}). Else it is a card of {@link OTHER_RUNS}.
 * - A run group with no command joins the one applying key of its event whose matcher matches its tool. Else its runs go to one card of the event in {@link OTHER_RUNS}, with all its tools.
 * - The keys that share a run group make one card, so each run group counts once.
 */
export function buildHookCards(
  groups: readonly RunGroup[],
  inventory: readonly InventoryRow[],
  scope: SessionScope,
): HookCard[] {
  const applying = inventory.filter((source) => appliesTo(source, scope))
  const sameCommand = (source: InventoryRow, group: RunGroup) =>
    source.event === group.event && (source.command === group.command || source.expandedCommand === group.command)
  /** Union-find over keys: the keys that share a run group get one root. */
  const parent = new Map<string, string>()
  const root = (key: string): string => {
    let top = key
    while (parent.has(top) && parent.get(top) !== top) top = parent.get(top)!
    parent.set(key, top)
    return top
  }
  const join = (keys: readonly string[]) => {
    for (const key of keys) if (!parent.has(key)) parent.set(key, key)
    for (const key of keys.slice(1)) parent.set(root(key), root(keys[0]!))
  }
  const joined: { keys: string[]; group: RunGroup; otherFolder: boolean; byEvent: boolean }[] = []
  const unnamed = new Map<string, RunGroup[]>()
  const cards: HookCard[] = []
  for (const group of groups) {
    if (group.command) {
      const own = applying.filter((source) => sameCommand(source, group))
      const other = own.length ? [] : inventory.filter((source) => sameCommand(source, group))
      const keys = unique((own.length ? own : other).map(keyOf))
      if (keys.length) {
        join(keys)
        joined.push({ keys, group, otherFolder: !own.length, byEvent: false })
        continue
      }
      const runs = sumRuns([group])
      cards.push({
        id: `not-in-config:${group.event}:${group.command}`,
        event: group.event,
        kind: CardKind.NotInConfig,
        name: group.command,
        command: group.command,
        keys: [],
        sources: [],
        group: OTHER_RUNS,
        status: statusOf(runs),
        runs,
        tools: toolsOfRuns([group]),
        notes: [SourceNote.NotInConfig],
        commandlessRuns: 0,
      })
      continue
    }
    const tool = toolOf(runNameOf(group))
    const keys = unique(
      applying.filter((source) => source.event === group.event && matcherMatches(source.matcher, tool)).map(keyOf),
    )
    if (keys.length === 1) {
      join(keys)
      joined.push({ keys, group, otherFolder: false, byEvent: true })
    } else unnamed.set(group.event, [...(unnamed.get(group.event) ?? []), group])
  }
  for (const source of applying) join([keyOf(source)])
  const components = new Map<string, string[]>()
  for (const key of parent.keys()) components.set(root(key), [...(components.get(root(key)) ?? []), key])
  for (const keys of components.values()) {
    const keySet = new Set(keys)
    const own = joined.filter((item) => keySet.has(item.keys[0]!))
    const applies = applying.filter((source) => keySet.has(keyOf(source)))
    const sources = (applies.length ? applies : inventory.filter((source) => keySet.has(keyOf(source)))).sort(
      compareSources,
    )
    const first = sources[0]!
    const runs = sumRuns(own.map((item) => item.group))
    const notes: SourceNote[] = []
    if (own.some((item) => item.otherFolder)) notes.push(SourceNote.OtherFolder)
    if (own.some((item) => item.byEvent)) notes.push(SourceNote.MatchedByEvent)
    const orderedKeys = unique(sources.map(keyOf))
    cards.push({
      id: `key:${orderedKeys.join(',')}`,
      event: first.event,
      kind: CardKind.Hook,
      name: hookName(first.command, first.scriptPath),
      command: first.command,
      keys: orderedKeys,
      sources,
      group: groupOf(first),
      status: statusOf(runs),
      runs,
      tools: runs
        ? toolsOfRuns(own.map((item) => item.group))
        : matcherTools(
            first.event,
            sources.map((source) => source.matcher),
          ),
      notes,
      commandlessRuns: 0,
    })
  }
  for (const [event, items] of unnamed) {
    const runs = sumRuns(items)
    cards.push({
      id: `no-command:${event}`,
      event,
      kind: CardKind.NoCommand,
      name: 'Runs that name no command',
      command: '',
      keys: [],
      sources: [],
      group: OTHER_RUNS,
      status: statusOf(runs),
      runs,
      tools: toolsOfRuns(items),
      notes: [SourceNote.NoCommand],
      commandlessRuns: 0,
    })
  }
  for (const card of cards)
    if (card.kind === CardKind.Hook)
      card.commandlessRuns = (unnamed.get(card.event) ?? []).reduce((sum, group) => sum + group.runs, 0)
  return cards
}

/**
 * The analysis that a card shows: the newest `done` analysis of its keys, else the newest row of any status.
 * - `overrides`: the results of the analyses that this page view started, by key. They replace the stored row of the key.
 */
export function cardAnalysis(card: HookCard, overrides: ReadonlyMap<string, HookAnalysis>): HookAnalysis | null {
  const byKey = card.keys.flatMap((key) => {
    const analysis = overrides.get(key) ?? card.sources.find((source) => keyOf(source) === key)?.analysis
    return analysis ? [analysis] : []
  })
  const newest = (items: HookAnalysis[]) =>
    items.reduce<HookAnalysis | null>(
      (top, item) => (!top || Date.parse(item.updated_at) > Date.parse(top.updated_at) ? item : top),
      null,
    )
  return newest(byKey.filter((item) => item.status === HookAnalysisStatus.Done)) ?? newest(byKey)
}

/** The key and the version that the Analyze buttons of a card post. */
export interface AnalyzeTarget {
  key: string
  versionId: string
}

/**
 * The source whose script a card shows and analyzes: the first source with a stored script, else the first with a script path, else the first.
 * - A card of 2 keys (the same command in user settings, status `unresolved`, and in project settings, status `stored`) so shows and sends the readable copy.
 */
export function scriptSource(card: HookCard): HookCard['sources'][number] | undefined {
  return (
    card.sources.find((source) => source.scriptStatus === ScriptStatus.Stored) ??
    card.sources.find((source) => source.scriptPath) ??
    card.sources[0]
  )
}

/**
 * The analysis target of a card: the key and version of its {@link scriptSource}.
 * - One target for each card: the card shows the newest `done` analysis of all its keys ({@link cardAnalysis}). `null` for a card of {@link OTHER_RUNS}.
 */
export function analyzeTarget(card: HookCard): AnalyzeTarget | null {
  const target = scriptSource(card)
  return card.kind === CardKind.Hook && target ? { key: keyOf(target), versionId: target.versionId } : null
}

const statusRank: Record<CardStatus, number> = { [CardStatus.Failed]: 0, [CardStatus.Ran]: 1, [CardStatus.None]: 2 }

function groupHead(card: HookCard): Omit<HookGroup, 'cards'> {
  if (card.group === OTHER_RUNS) return { id: OTHER_RUNS, kind: OTHER_RUNS, name: 'Other runs', plugin: '', extra: '' }
  const first = card.sources[0]!
  return {
    id: card.group,
    kind: first.sourceKind,
    name: sourceName(first),
    plugin: first.sourceKind === HookSourceKind.Plugin ? pluginOf(first.sourceLabel).name : '',
    extra:
      first.sourceKind === HookSourceKind.Plugin && pluginOf(first.sourceLabel).marketplace
        ? `from ${pluginOf(first.sourceLabel).marketplace}`
        : '',
  }
}

/**
 * The level 1 sections in run order ({@link EVENT_ORDER}, then other events by name), each with its level 2 groups.
 * - Group order: plugins by name, the other kinds in {@link KIND_ORDER}, then {@link OTHER_RUNS}. Card order: failed, then cards with runs, then the rest.
 * - A section starts open when a card has a recorded run, when the agent records no runs (Codex), or when `flagged` is true for a card.
 */
export function buildSections(
  cards: readonly HookCard[],
  harness: string,
  flagged: (card: HookCard) => boolean,
): EventSection[] {
  const rank = (event: string) => {
    const index = (EVENT_ORDER as readonly string[]).indexOf(event)
    return index === -1 ? EVENT_ORDER.length : index
  }
  const events = unique(cards.map((card) => card.event)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return events.map((event) => {
    const own = cards.filter((card) => card.event === event)
    const groups = new Map<string, HookGroup>()
    for (const card of own) {
      const head = groupHead(card)
      const group = groups.get(head.id) ?? { ...head, cards: [] }
      group.cards.push(card)
      groups.set(head.id, group)
    }
    const groupRank = (group: HookGroup) => (group.id === OTHER_RUNS ? KIND_ORDER.length + 1 : kindRank(group.kind))
    const ordered = [...groups.values()].sort((a, b) => groupRank(a) - groupRank(b) || a.id.localeCompare(b.id))
    for (const group of ordered)
      group.cards.sort((a, b) => statusRank[a.status] - statusRank[b.status] || a.name.localeCompare(b.name))
    const runs = own.reduce((sum, card) => sum + (card.runs?.runs ?? 0), 0)
    const failures = own.reduce((sum, card) => sum + (card.runs?.failures ?? 0), 0)
    return {
      event,
      when: EVENT_WHEN[event] ?? `Runs at the ${event} event.`,
      open: runs > 0 || harness === HookAgent.Codex || own.some(flagged),
      status: failures ? CardStatus.Failed : runs ? CardStatus.Ran : CardStatus.None,
      hooks: own.length,
      runs,
      failures,
      groups: ordered,
    }
  })
}

/** The text of a source note. Plain text: no model or hook text goes through HTML. */
export function sourceNoteText(note: SourceNote): string {
  switch (note) {
    case SourceNote.OtherFolder:
      return 'Configured in another folder.'
    case SourceNote.NotInConfig:
      return 'Not in the hook config that the collector read.'
    case SourceNote.MatchedByEvent:
      return 'Matched by event: the transcript does not name the command.'
    case SourceNote.NoCommand:
      return 'Hook output with no command: the transcript does not name the hook.'
    default:
      return ''
  }
}

/** The note about how the agent of the session records hook runs. */
export function runRuleNote(harness: string): string {
  return harness === HookAgent.Codex
    ? 'Codex does not record hook runs in its session files. The list shows the active Codex hooks.'
    : 'Claude Code records a hook run only when the hook writes output or fails.'
}
