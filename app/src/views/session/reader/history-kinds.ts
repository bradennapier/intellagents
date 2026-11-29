import { EventLook } from './event-look'
import { type MediaGrouping, messageIdOf } from './media/media-model'
import { PartRole, PartType, type TranscriptRow } from './transcript-model'

/**
 * @packageDocumentation The history parts of docs/specs/app-shots: the labels of note parts and the rule for an empty prompt part.
 * <agent>
 * - `stack/history-types.tsv` decides which line types make a note. `stack/sql/mv/parts.sql` writes the kind in `tool_input`.
 * - A kind with no entry here still renders, with a label made from its name.
 * </agent>
 */

/** The `tool_input` of a note part: the Claude Code attachment type or system subtype, or the Codex line or event type. */
export const NoteKind = {
  /** A file that the user named with @. */
  File: 'file',
  /** The user or a linter changed a file that the agent had read. */
  EditedTextFile: 'edited_text_file',
  /** The user opened a file in the IDE. */
  OpenedFileInIde: 'opened_file_in_ide',
  /** A file that the agent read before a compaction. */
  CompactFileReference: 'compact_file_reference',
  /** A memory file of a folder that the agent opened. */
  NestedMemory: 'nested_memory',
  /** Plan mode started. */
  PlanMode: 'plan_mode',
  /** Plan mode ended. */
  PlanModeExit: 'plan_mode_exit',
  /** The plan file that the agent got. */
  PlanFileReference: 'plan_file_reference',
  /** IDE diagnostics after an edit. */
  Diagnostics: 'diagnostics',
  /** The status of a background task. */
  TaskStatus: 'task_status',
  /** The user named a skill. */
  SkillMention: 'skill_mention',
  /** Claude Code loaded a skill. */
  DynamicSkill: 'dynamic_skill',
  /** The status of a goal condition. */
  GoalStatus: 'goal_status',
  /** The user typed a slash command that does not exist. */
  UnknownCommandFallback: 'unknown_command_fallback',
  /** The user raised the reasoning effort. */
  UltraEffortEnter: 'ultra_effort_enter',
  /** The raised reasoning effort ended. */
  UltraEffortExit: 'ultra_effort_exit',
  /** The user asked for more thinking. */
  UltrathinkEffort: 'ultrathink_effort',
  /** Auto mode ended. */
  AutoModeExit: 'auto_mode_exit',
  /** The user ran a local slash command. */
  LocalCommand: 'local_command',
  /** The recap that Claude Code showed when the user came back. */
  AwaySummary: 'away_summary',
  /** A notice that Claude Code showed. */
  Informational: 'informational',
  /** The API failed and Claude Code retried. `is_error` is 1. */
  ApiError: 'api_error',
  /** The model refused and another model continued. */
  ModelRefusalFallback: 'model_refusal_fallback',
  /** The model refused and the turn stopped. `is_error` is 1. */
  ModelRefusalNoFallback: 'model_refusal_no_fallback',
  /** A scheduled task started the turn. */
  ScheduledTaskFire: 'scheduled_task_fire',
  /** The user stopped the background agents. */
  AgentsKilled: 'agents_killed',
  /** Codex compacted the context. The text is often empty. */
  Compacted: 'compacted',
  /** The user rolled the Codex thread back. The text is the event JSON. */
  ThreadRolledBack: 'thread_rolled_back',
  /** Codex showed an error. `is_error` is 1. */
  Error: 'error',
} as const
export type NoteKind = (typeof NoteKind)[keyof typeof NoteKind]

const NOTE_LABELS: Readonly<Record<NoteKind, string>> = {
  [NoteKind.File]: 'Attached file',
  [NoteKind.EditedTextFile]: 'Edited file',
  [NoteKind.OpenedFileInIde]: 'Opened in the IDE',
  [NoteKind.CompactFileReference]: 'File read before the summary',
  [NoteKind.NestedMemory]: 'Memory file',
  [NoteKind.PlanMode]: 'Plan mode',
  [NoteKind.PlanModeExit]: 'Plan mode ended',
  [NoteKind.PlanFileReference]: 'Plan file',
  [NoteKind.Diagnostics]: 'IDE diagnostics',
  [NoteKind.TaskStatus]: 'Background task',
  [NoteKind.SkillMention]: 'Skill named',
  [NoteKind.DynamicSkill]: 'Skill loaded',
  [NoteKind.GoalStatus]: 'Goal status',
  [NoteKind.UnknownCommandFallback]: 'Unknown command',
  [NoteKind.UltraEffortEnter]: 'Higher effort',
  [NoteKind.UltraEffortExit]: 'Higher effort ended',
  [NoteKind.UltrathinkEffort]: 'More thinking',
  [NoteKind.AutoModeExit]: 'Auto mode ended',
  [NoteKind.LocalCommand]: 'Local command',
  [NoteKind.AwaySummary]: 'Summary while you were away',
  [NoteKind.Informational]: 'Notice',
  [NoteKind.ApiError]: 'API error',
  [NoteKind.ModelRefusalFallback]: 'Model refused, another model continued',
  [NoteKind.ModelRefusalNoFallback]: 'Model refused',
  [NoteKind.ScheduledTaskFire]: 'Scheduled task',
  [NoteKind.AgentsKilled]: 'Background agents stopped',
  [NoteKind.Compacted]: 'Context compacted',
  [NoteKind.ThreadRolledBack]: 'Thread rolled back',
  [NoteKind.Error]: 'Error',
}

const isNoteKind = (kind: string): kind is NoteKind => Object.hasOwn(NOTE_LABELS, kind)

/** The label of a note kind. A kind that this file does not know gets its name with spaces: `new_kind` reads "New kind". */
export function noteLabelOf(kind: string): string {
  if (isNoteKind(kind)) return NOTE_LABELS[kind]
  const words = kind.trim().replace(/[_-]+/g, ' ')
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'History note'
}

/** The card look of a note kind: a compaction keeps the compaction tint, a local command the command tint, all else the system tint. */
export function noteLookOf(kind: string): EventLook {
  if (kind === NoteKind.Compacted) return EventLook.Compaction
  if (kind === NoteKind.LocalCommand) return EventLook.Command
  return EventLook.System
}

/** How the reader shows a user text part with no text ({@link emptyPromptView}). */
export const EmptyPromptView = {
  /** The part anchors the images of its message: the prompt card shows them, with no text. */
  Card: 'card',
  /** The images of its message show at another part: the reader skips the row, so no empty card stays. */
  Skip: 'skip',
} as const
export type EmptyPromptView = (typeof EmptyPromptView)[keyof typeof EmptyPromptView]

/**
 * The view of a user text part with no text, or null for any other part (it renders as before).
 * - A Claude Code message `[empty text, image]` makes an empty text part that anchors the image group (`groupMessageMedia`).
 * - A message with no image keeps its generic card, which says that the event has no visible text.
 */
export function emptyPromptView(
  row: Pick<TranscriptRow, 'n' | 'role' | 'part_type' | 'part_uid' | 'text' | 'text_chars'>,
  grouping: MediaGrouping,
): EmptyPromptView | null {
  if (row.role !== PartRole.User || row.part_type !== PartType.Text || row.text !== '' || row.text_chars !== 0)
    return null
  if (grouping.byAnchor.has(row.n)) return EmptyPromptView.Card
  if (grouping.byMessage.has(messageIdOf(row.part_uid))) return EmptyPromptView.Skip
  return null
}
