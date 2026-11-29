import { toolIdentity } from './event-text'

/**
 * T3 Code tool calls in a transcript: their group, their result, the threads they name, and the sender prefix of a received message.
 * <agent>
 * - The groups and their cards come from `docs/specs/t3-tools/SPEC.md` (Appendix A). `parts.tsx` `T3Card` renders one card per group.
 * - Codex names its T3 Code calls like Claude Code (`mcp__t3-code__<tool>`) since `stack/sql/mv/parts.sql` maps them. Stored Codex lines
 *   from before that change keep bare names and show the generic card until the owner runs `./intellagents rebuild`.
 * - Tool inputs and results are untrusted: the cards show them as text, never as HTML.
 * </agent>
 */

/** The MCP server of T3 Code in a tool name: `mcp__t3-code__<tool>`. */
export const T3_SERVER = 't3-code'

/** The group of a T3 Code tool. Each group has one card (`parts.tsx` `T3Card`). */
export const T3Group = {
  /** `delegate_task`, `t3_thread_launch`, `create_threads`: start an agent in a new thread. The agent card of its session. */
  ChildAgents: 'child_agents',
  /** `t3_thread_send`, `t3_thread_send_attachments`: a message to another thread. */
  ThreadMessages: 'thread_messages',
  /** Read, wait for, stop or change a thread or a task. */
  ThreadActions: 'thread_actions',
  /** `t3_thread_list`, `t3_thread_search`: find threads. */
  ThreadLists: 'thread_lists',
  /** Pull requests, their links to the thread, and CI. */
  PullRequests: 'pull_requests',
  /** Issues and their links to the thread. */
  Issues: 'issues',
  /** `send_to_user`: a message that T3 Code shows to the user. */
  MessageToUser: 'message_to_user',
  /** `html_preview`, `html_render`: an HTML page that T3 Code renders. The card never renders it. */
  RenderedPages: 'rendered_pages',
  /** The browser preview and device tools. */
  Preview: 'preview',
  /** `request_secret`. The card never shows a value, the input or the result. */
  Secrets: 'secrets',
  /** Scheduled tasks. */
  Schedules: 'schedules',
  /** Projects, environments, worktrees, themes, attachments and the other tools of T3 Code itself. Also every tool that this file does not know. */
  Setup: 'setup',
} as const
export type T3Group = (typeof T3Group)[keyof typeof T3Group]

const GROUP_OF: Readonly<Record<string, T3Group>> = {
  delegate_task: T3Group.ChildAgents,
  t3_thread_launch: T3Group.ChildAgents,
  create_threads: T3Group.ChildAgents,
  t3_thread_send: T3Group.ThreadMessages,
  t3_thread_send_attachments: T3Group.ThreadMessages,
  task_status: T3Group.ThreadActions,
  task_cancel: T3Group.ThreadActions,
  t3_thread_read: T3Group.ThreadActions,
  t3_thread_wait: T3Group.ThreadActions,
  t3_thread_interrupt: T3Group.ThreadActions,
  t3_pending_request: T3Group.ThreadActions,
  t3_workflow_stop: T3Group.ThreadActions,
  t3_background_wait: T3Group.ThreadActions,
  t3_thread_update: T3Group.ThreadActions,
  t3_thread_configure: T3Group.ThreadActions,
  t3_thread_organize: T3Group.ThreadActions,
  t3_thread_transfer: T3Group.ThreadActions,
  t3_worktree_handoff: T3Group.ThreadActions,
  t3_thread_list: T3Group.ThreadLists,
  t3_thread_search: T3Group.ThreadLists,
  link_pull_request: T3Group.PullRequests,
  link_pull_requests: T3Group.PullRequests,
  unlink_pull_request: T3Group.PullRequests,
  unlink_pull_requests: T3Group.PullRequests,
  watch_pull_request: T3Group.PullRequests,
  unwatch_pull_request: T3Group.PullRequests,
  list_thread_pull_requests: T3Group.PullRequests,
  read_pull_request_guide: T3Group.PullRequests,
  write_pull_request_guides: T3Group.PullRequests,
  ci_logs: T3Group.PullRequests,
  ci_rerun: T3Group.PullRequests,
  create_issue: T3Group.Issues,
  read_issue: T3Group.Issues,
  comment_on_issue: T3Group.Issues,
  set_issue_state: T3Group.Issues,
  list_issues: T3Group.Issues,
  link_issue: T3Group.Issues,
  unlink_issue: T3Group.Issues,
  list_thread_issues: T3Group.Issues,
  send_to_user: T3Group.MessageToUser,
  html_preview: T3Group.RenderedPages,
  html_render: T3Group.RenderedPages,
  t3_preview_close: T3Group.Preview,
  t3_preview_list: T3Group.Preview,
  request_secret: T3Group.Secrets,
  schedule_task: T3Group.Schedules,
  list_scheduled_tasks: T3Group.Schedules,
  run_scheduled_task_now: T3Group.Schedules,
  delete_scheduled_task: T3Group.Schedules,
}

const GROUP_PREFIXES: readonly (readonly [string, T3Group])[] = [
  ['pull_request_', T3Group.PullRequests],
  ['preview_', T3Group.Preview],
  ['device_', T3Group.Preview],
]

/** A T3 Code tool call: the tool name without the server, and its group. */
export interface T3Tool {
  tool: string
  group: T3Group
}

/** The T3 Code tool of a recorded tool name, or null for every other tool. */
export function t3Tool(recorded: string): T3Tool | null {
  const { name, source } = toolIdentity(recorded)
  if (source !== T3_SERVER) return null
  const group = GROUP_OF[name] ?? GROUP_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1] ?? T3Group.Setup
  return { tool: name, group }
}

/** The text that Codex writes before the output of a direct MCP call (`function_call_output`). */
const CODEX_WRAPPER = /^Wall time: [\d.]+ seconds\nOutput:\n/

/** The JSON object of a T3 Code result, without the Codex wrapper. Null for a cut text, an error text or any other value. */
export function t3Json(text: string): Record<string, unknown> | null {
  const body = text.replace(CODEX_WRAPPER, '').trim()
  if (!body.startsWith('{')) return null
  try {
    const value: unknown = JSON.parse(body)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): string => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '')

/** True for a T3 Code error result: a JSON object with `_tag`. A Codex direct call has no error flag, so this is its only error mark. */
export function t3Failed(json: Record<string, unknown> | null): boolean {
  return Boolean(json && str(json._tag))
}

/** The thread that a child agent call started: `childThreadId` of a task, `threadId` of a launch. Empty when the result does not name one. */
export function childThreadOf(json: Record<string, unknown> | null): string {
  return json ? str(json.childThreadId) || str(json.threadId) : ''
}

/** The thread that a call works on: the input's `threadId`, else the result's. */
export function targetThreadOf(input: Record<string, unknown> | null, json: Record<string, unknown> | null): string {
  return str(input?.threadId) || str(json?.threadId)
}

const LINK_TITLE = /^\[([^\]]+)\]\(t3-thread:/

/** The thread title in a T3 Code result `link` (`[title](t3-thread://…)`), else empty. */
export function linkTitle(json: Record<string, unknown> | null): string {
  return LINK_TITLE.exec(str(json?.link))?.[1] ?? ''
}

/** A prompt that another T3 Code thread sent: the sender's thread id and the text after the prefix. */
export interface SenderNote {
  thread: string
  body: string
}

/** T3 Code puts this line before a message from another thread (`t3_thread_send`, a launch), then a blank line. */
const SENDER = /^\[T3 Code: the agent in T3 thread "([^"\n]+)" sent this message, not the user\.\]\n*/

/** The sender of a received T3 Code message, or null for every other prompt. */
export function parseSender(text: string): SenderNote | null {
  const match = SENDER.exec(text)
  return match ? { thread: match[1] ?? '', body: text.slice(match[0].length) } : null
}

/** What a card head shows for a T3 Code call: the action and its main subject. */
export interface T3Summary {
  action: string
  subject: string
}

const ACTION: Readonly<Record<string, string>> = {
  delegate_task: 'Delegated task',
  t3_thread_launch: 'Launched thread',
  create_threads: 'New threads',
  t3_thread_send: 'Message to thread',
  t3_thread_send_attachments: 'Files to thread',
  task_status: 'Check task',
  task_cancel: 'Cancel task',
  t3_thread_read: 'Read thread',
  t3_thread_wait: 'Wait for thread',
  t3_thread_interrupt: 'Stop thread',
  t3_pending_request: 'Answer request',
  t3_workflow_stop: 'Stop workflow',
  t3_background_wait: 'Wait for background work',
  t3_thread_list: 'List threads',
  t3_thread_search: 'Search threads',
  pull_request_create: 'Open pull request',
  pull_request_read: 'Read pull request',
  pull_request_update: 'Update pull request',
  pull_request_merge: 'Merge pull request',
  pull_request_respond: 'Reply on pull request',
  pull_request_review: 'Review pull request',
  pull_request_list: 'List pull requests',
  link_pull_request: 'Link pull request',
  link_pull_requests: 'Link pull requests',
  watch_pull_request: 'Watch pull request',
  unwatch_pull_request: 'Stop watching pull request',
  ci_logs: 'Read CI logs',
  ci_rerun: 'Run CI again',
  read_issue: 'Read issue',
  link_issue: 'Link issue',
  create_issue: 'Open issue',
  comment_on_issue: 'Comment on issue',
  send_to_user: 'Message to the user',
  html_preview: 'Page preview',
  html_render: 'Rendered page',
  preview_open: 'Open page',
  preview_navigate: 'Go to page',
  preview_act: 'Use page',
  preview_snapshot: 'Read page',
  preview_evaluate: 'Run script on page',
  preview_wait_for: 'Wait for page',
  preview_status: 'Page status',
  preview_resize: 'Resize page',
  t3_preview_close: 'Close page',
  t3_preview_list: 'List pages',
  device_list: 'List devices',
  request_secret: 'Asked for a secret',
  schedule_task: 'Schedule task',
  list_scheduled_tasks: 'List scheduled tasks',
  run_scheduled_task_now: 'Run scheduled task',
  orchestrator_capabilities: 'Read capabilities',
  t3_environment_links: 'List linked machines',
  t3_environment_read: 'Read machine',
  t3_project_list: 'List projects',
  t3_project_create: 'Create project',
  t3_project_update: 'Update project',
  t3_worktree_status: 'Read worktree',
}

/** "Thread list", "Pull request read": a tool with no entry in the action table gets its name in words. */
const words = (tool: string): string => {
  const text = tool.replace(/^t3_/, '').replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The first non-empty text among these keys of the input, then of the result. */
function firstText(keys: readonly string[], ...sources: (Record<string, unknown> | null)[]): string {
  for (const source of sources) {
    for (const key of keys) {
      const value = str(source?.[key]) || num(source?.[key])
      if (value) return value
    }
  }
  return ''
}

/** `owner/repo#123` and the title of a pull request or an issue, from the input or the result. */
function referenceOf(input: Record<string, unknown> | null, json: Record<string, unknown> | null): string {
  const repository = firstText(['repository'], input, json)
  const number = firstText(['number'], input, json)
  const reference = repository && number ? `${repository}#${number}` : firstText(['url'], input, json)
  const title = str(json?.title)
  return [reference, title].filter(Boolean).join(' ')
}

const SUBJECT_KEYS: Readonly<Record<T3Group, readonly string[]>> = {
  [T3Group.ChildAgents]: ['title', 'task', 'message'],
  [T3Group.ThreadMessages]: ['message'],
  [T3Group.ThreadActions]: ['threadId', 'taskId', 'requestId', 'reason'],
  [T3Group.ThreadLists]: ['query', 'titleContains'],
  [T3Group.PullRequests]: [],
  [T3Group.Issues]: [],
  [T3Group.MessageToUser]: ['message'],
  [T3Group.RenderedPages]: ['title', 'path'],
  [T3Group.Preview]: ['url', 'expression', 'selector', 'text', 'action', 'title'],
  [T3Group.Secrets]: ['label'],
  [T3Group.Schedules]: ['title', 'scheduledTaskId', 'projectId'],
  [T3Group.Setup]: ['title', 'workspaceRoot', 'environmentId', 'projectId', 'label', 'branch', 'search'],
}

/** The head of a T3 Code card: its action and one subject line from the input or the result. A secret's subject is its label only. */
export function t3Summary(
  call: T3Tool,
  input: Record<string, unknown> | null,
  json: Record<string, unknown> | null,
): T3Summary {
  const action = ACTION[call.tool] ?? words(call.tool)
  if (call.group === T3Group.Secrets) return { action, subject: str(input?.label) }
  if (call.group === T3Group.PullRequests || call.group === T3Group.Issues)
    return { action, subject: referenceOf(input, json) }
  /** A preview call that names only its tab (a snapshot, a close) shows the page of the result first, then the tab. */
  return { action, subject: firstText(SUBJECT_KEYS[call.group], input, json) || str(input?.tabId) }
}

/** The status of a T3 Code result: `status`, the last run's status, a pull request `state`, or "timed out". Empty when the result names none. */
export function t3Status(json: Record<string, unknown> | null): string {
  if (!json) return ''
  if (json.timedOut === true) return 'timed out'
  return str(json.status) || str(json.latestTerminalStatus) || str(json.state)
}
