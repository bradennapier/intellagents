/** @packageDocumentation The icon and the color of each transcript event type. The reader's cards and the Search page's matches share them. */
import {
  ArchiveIcon,
  BookOpenIcon,
  BookOpenTextIcon,
  BotIcon,
  BracesIcon,
  BrainIcon,
  CodeXmlIcon,
  CornerUpLeftIcon,
  FilePenLineIcon,
  FileSearchIcon,
  FileTextIcon,
  FolderSearchIcon,
  GlobeIcon,
  ImageIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageSquareReplyIcon,
  MessageSquareTextIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  PlugIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  SquareSlashIcon,
  TerminalIcon,
  WebhookIcon,
  WrenchIcon,
  ZapIcon,
} from 'lucide-react'
import { isQuestionTool } from './event-text'

/** Tool names with their own card. */
export const ToolName = {
  Bash: 'Bash',
  Monitor: 'Monitor',
  ExecCommand: 'exec_command',
  Shell: 'shell',
  LocalShell: 'local_shell',
  ShellCommand: 'shell_command',
  /** Codex `exec`: the input is the script itself, not JSON. */
  Exec: 'exec',
  Edit: 'Edit',
  MultiEdit: 'MultiEdit',
  /** Codex `apply_patch`: the input is a patch in the Codex format or a unified diff (`codex-patch.ts`, `unified-diff.ts`). */
  ApplyPatch: 'apply_patch',
  Write: 'Write',
  Read: 'Read',
  /** Codex `read_file`. */
  ReadFile: 'read_file',
  /** Codex `write_stdin`: input to a running command. Its result is terminal output (`tool-content.ts`). */
  WriteStdin: 'write_stdin',
  Grep: 'Grep',
  Glob: 'Glob',
  Agent: 'Agent',
  Task: 'Task',
  TodoWrite: 'TodoWrite',
  WebFetch: 'WebFetch',
  WebSearch: 'WebSearch',
} as const

/** The tools that run a shell command: they share the shell card and the shell color. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set([
  ToolName.Bash,
  ToolName.Monitor,
  ToolName.ExecCommand,
  ToolName.Shell,
  ToolName.LocalShell,
  ToolName.ShellCommand,
  ToolName.Exec,
])
/** The prefix of the name of every Model Context Protocol tool. */
export const MCP_PREFIX = 'mcp__'

/**
 * The look of each event type that is not a tool call: the `data-kind` that `session.css` reads ("Event surfaces") and the icon of its chip.
 * - Every event of a transcript has one entry here or one in {@link ToolLook}, so no event shows as bare text.
 * - The Search page uses the same entries for its matches, so a match looks like the event that it opens.
 * <agent>A new event type needs an entry here and a `[data-kind]` tint rule in `session.css`. The rail and the anatomy chart have their own mark colors (`timeline-model.ts`).</agent>
 */
export const EventLook = {
  /** What the user typed: the interaction blue. */
  Prompt: { kind: 'prompt', icon: MessageSquareTextIcon },
  /** What the agent tells the user: the bright card, the most prominent of a turn. */
  Reply: { kind: 'reply', icon: MessageSquareReplyIcon },
  /** The model's reasoning: violet. */
  Thinking: { kind: 'thinking', icon: BrainIcon },
  /** A Poll call of Code Mode: neutral. */
  Poll: { kind: 'poll', icon: RefreshCwIcon },
  /** The body of a skill that the harness loaded: the system slate. */
  Skill: { kind: 'skill', icon: BookOpenTextIcon },
  /** The context of a slash command: the system slate. */
  Command: { kind: 'command', icon: SquareSlashIcon },
  /** A system message, also text that a harness wrapped in markup: the system slate. */
  System: { kind: 'system', icon: SettingsIcon },
  /** A developer message: the system slate. */
  Developer: { kind: 'developer', icon: WrenchIcon },
  /** A developer message of T3 Code (`<t3_code_orchestration_01>` and the other `t3_code_*` tags): the T3 violet. The card shows the T3 mark in place of the icon. */
  T3: { kind: 't3', icon: SparklesIcon },
  /** Text with the tool role: the system slate. */
  Tool: { kind: 'tool', icon: PlugIcon },
  /** A message from another agent: the subagent pink. */
  Agent: { kind: 'agent', icon: BotIcon },
  /** A hook result that the harness recorded (`part_type = 'hook'`, `hook-event.ts`): neutral. */
  Hook: { kind: 'hook', icon: WebhookIcon },
  /** An image part. The database stores no image: neutral. */
  Image: { kind: 'image', icon: ImageIcon },
  /** The context was compacted: the purple of the compaction mark on the rail. */
  Compaction: { kind: 'compaction', icon: ArchiveIcon },
  /** A result whose call is on an earlier page: neutral. */
  Stub: { kind: 'stub', icon: CornerUpLeftIcon },
  /** A part with a recorded type that the reader has no renderer for, for example a system call. Its label is the type: the system slate. */
  Recorded: { kind: 'recorded', icon: BracesIcon },
  /** Text of a role that this list does not know: neutral. */
  Other: { kind: 'other', icon: FileTextIcon },
} as const satisfies Record<string, { kind: string; icon: LucideIcon }>
export type EventLook = (typeof EventLook)[keyof typeof EventLook]

/** The card look of a tool family: icon and color (agent-inspector `tool-use-renderer`). `--tool-*` colors live in `shell/events/events.css`. */
export const ToolLook = {
  Shell: { icon: TerminalIcon, color: '--tool-shell' },
  Read: { icon: BookOpenIcon, color: '--tool-read' },
  Write: { icon: FilePenLineIcon, color: '--tool-write' },
  Edit: { icon: PencilIcon, color: '--tool-edit' },
  Glob: { icon: FolderSearchIcon, color: '--tool-glob' },
  Grep: { icon: FileSearchIcon, color: '--tool-grep' },
  Agent: { icon: BotIcon, color: '--tool-agent' },
  Todo: { icon: ListTodoIcon, color: '--tool-todo' },
  Web: { icon: GlobeIcon, color: '--tool-web' },
  Search: { icon: SearchIcon, color: '--tool-web' },
  Mcp: { icon: PlugIcon, color: '--tool-mcp' },
  /** Code Mode: code that the model wrote and Claude Code ran (U18). */
  Code: { icon: CodeXmlIcon, color: '--tool-code' },
  /** A question to the user with options (`request_user_input_async`, `AskUserQuestion`: `event-text.ts` `QuestionTool`). */
  Question: { icon: MessageCircleQuestionIcon, color: '--tool-question' },
  /** An image that the agent made (Antigravity `generate_image`): the write color, because it creates a file. */
  Image: { icon: ImageIcon, color: '--tool-write' },
  Other: { icon: ZapIcon, color: '--tool-other' },
} as const satisfies Record<string, { icon: LucideIcon; color: `--${string}` }>
export type ToolLook = (typeof ToolLook)[keyof typeof ToolLook]

/**
 * The look of a tool from its name alone: the tool family's icon and color.
 * - For a place that has no tool input (a Search match). The reader picks its cards in `parts.tsx` `ToolCard`, which also reads the input and the session tree.
 */
export function toolLookOf(name: string): ToolLook {
  if (SHELL_TOOLS.has(name)) return ToolLook.Shell
  if (name === ToolName.Edit || name === ToolName.MultiEdit || name === ToolName.ApplyPatch) return ToolLook.Edit
  if (name === ToolName.Write) return ToolLook.Write
  if (name === ToolName.Read || name === ToolName.ReadFile) return ToolLook.Read
  if (name === ToolName.Grep) return ToolLook.Grep
  if (name === ToolName.Glob) return ToolLook.Glob
  if (name === ToolName.Agent || name === ToolName.Task) return ToolLook.Agent
  if (name === ToolName.TodoWrite) return ToolLook.Todo
  if (isQuestionTool(name)) return ToolLook.Question
  if (name === ToolName.WebFetch) return ToolLook.Web
  if (name === ToolName.WebSearch) return ToolLook.Search
  if (name.startsWith(MCP_PREFIX)) return ToolLook.Mcp
  return ToolLook.Other
}
