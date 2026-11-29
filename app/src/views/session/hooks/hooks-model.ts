/**
 * The model of the session Hooks tab (spec hook-inventory): which hook sources apply to a session, and how recorded runs join them.
 * - Inputs: `queries/session_hook_runs.sql` (one row per hook that ran) and `queries/hook_inventory.sql` (each active source of the machine and agent).
 * - Pure functions only. `SessionHooks.tsx` renders the cards.
 * @packageDocumentation
 */
import { type HookAnalysis, HookAgent, HookAnalysisStatus } from '../../../../shared/hook-analysis'

/** The saved queries of the tab. */
export const HooksQuery = {
  Runs: 'session_hook_runs',
  Inventory: 'hook_inventory',
  Version: 'hook_version',
} as const

/** How a card relates to the hook config that the collector read. */
export const SourceNote = {
  /** A source that applies to this session has the same command. */
  Applies: 'applies',
  /** No applying source, but a source of another folder has the same command. */
  OtherFolder: 'other-folder',
  /** No source has the command: the hook was removed, or it comes from a source that the collector does not read. */
  NotInConfig: 'not-in-config',
  /** The transcript does not name the command. Exactly one applying source of the event matches the tool. */
  MatchedByEvent: 'matched-by-event',
  /** The transcript does not name the command, and zero or several applying sources of the event match. */
  NoCommand: 'no-command',
  /** An active hook that applies to the session and has no recorded run in it (section 2). */
  NoRun: 'no-run',
} as const
export type SourceNote = (typeof SourceNote)[keyof typeof SourceNote]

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

/** One row of `hook_inventory`: an active source with its version facts and its stored analysis. */
export interface InventoryRow {
  sourceKind: string
  sourcePath: string
  sourceLabel: string
  folder: string
  disabledIn: string[]
  versionId: string
  event: string
  matcher: string
  command: string
  expandedCommand: string
  scriptPath: string
  handlerType: string
  scriptStatus: string
  scriptBytes: number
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

export interface HookCard {
  key: string
  event: string
  /** The command of the card, or the hook name of a group with no command. */
  command: string
  note: SourceNote
  /** The recorded runs in this session. `null` for an active hook with no run (section 2). */
  group: RunGroup | null
  /** The sources that the card shows: applying ones first, else the ones of another folder. */
  sources: InventoryRow[]
  /** The distinct hook versions of {@link HookCard.sources}, in order. */
  versionIds: string[]
  /** Runs of the same event in this session that do not name their hook. One of them can be this hook. */
  commandlessRuns: number
}

const text = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value))
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0)
const maybe = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : num(value)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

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
    event: text(row.event),
    matcher: text(row.matcher),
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

const versionsOf = (sources: readonly InventoryRow[]) => [...new Set(sources.map((source) => source.versionId))]

/**
 * The cards of the tab: section 1 (`ran`, one card per run group) and section 2 (`active`, one card per applying hook version with no run).
 * - A group with a command joins the applying sources with an equal `command` or `expanded_command`, else any source with that command.
 * - A group with no command joins the one applying version of its event whose matcher matches its tool. Else it stays its own card, and
 *   each card of that event counts its runs in `commandlessRuns`.
 */
export function buildHookCards(
  groups: readonly RunGroup[],
  inventory: readonly InventoryRow[],
  scope: SessionScope,
): { ran: HookCard[]; active: HookCard[] } {
  const applying = inventory.filter((source) => appliesTo(source, scope))
  const sameCommand = (source: InventoryRow, group: RunGroup) =>
    source.event === group.event && (source.command === group.command || source.expandedCommand === group.command)
  const ran: HookCard[] = []
  const unnamed = new Map<string, number>()
  for (const group of groups) {
    if (group.command) {
      const own = applying.filter((source) => sameCommand(source, group))
      const other = own.length ? [] : inventory.filter((source) => sameCommand(source, group))
      const sources = own.length ? own : other
      ran.push({
        key: `ran:${group.event}:${group.command}`,
        event: group.event,
        command: group.command,
        note: own.length ? SourceNote.Applies : other.length ? SourceNote.OtherFolder : SourceNote.NotInConfig,
        group,
        sources,
        versionIds: versionsOf(sources),
        commandlessRuns: 0,
      })
      continue
    }
    const name = group.groupName || group.hookNames[0] || ''
    const candidates = applying.filter(
      (source) => source.event === group.event && matcherMatches(source.matcher, toolOf(name)),
    )
    const versions = versionsOf(candidates)
    if (versions.length === 1) {
      ran.push({
        key: `ran:${group.event}:#${name}`,
        event: group.event,
        command: candidates[0]!.command,
        note: SourceNote.MatchedByEvent,
        group,
        sources: candidates,
        versionIds: versions,
        commandlessRuns: 0,
      })
    } else {
      unnamed.set(group.event, (unnamed.get(group.event) ?? 0) + group.runs)
      ran.push({
        key: `ran:${group.event}:#${name}`,
        event: group.event,
        command: name,
        note: SourceNote.NoCommand,
        group,
        sources: [],
        versionIds: [],
        commandlessRuns: 0,
      })
    }
  }
  const ranVersions = new Set(ran.flatMap((card) => (card.note === SourceNote.OtherFolder ? [] : card.versionIds)))
  const active: HookCard[] = []
  for (const versionId of versionsOf(applying)) {
    if (ranVersions.has(versionId)) continue
    const sources = applying.filter((source) => source.versionId === versionId)
    const first = sources[0]!
    active.push({
      key: `active:${versionId}`,
      event: first.event,
      command: first.command,
      note: SourceNote.NoRun,
      group: null,
      sources,
      versionIds: [versionId],
      commandlessRuns: 0,
    })
  }
  for (const card of [...ran, ...active])
    if (card.note !== SourceNote.NoCommand) card.commandlessRuns = unnamed.get(card.event) ?? 0
  return { ran, active }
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
    case SourceNote.NoRun:
      return 'No recorded run in this session.'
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
