import {
  type ProjectHost,
  type ProjectItem,
  ProjectKey,
  type ProjectList,
  type ProjectSettingsInput,
  settingsInputSchemaFor,
  TICKET_ID_PLACEHOLDER,
  type TicketSettings,
} from '../../../shared/contract'
import { formatNumber, projectName } from '../../data/format'
import { ticketUrl } from '../../data/project-links'
import { ProjectSort } from './search'

/** The fields of the defaults card and the edit form, as the owner typed them. */
export interface SettingsDraft {
  /** The display name of the project. Always `''` in the defaults card: the server refuses an alias for `*`. */
  alias: string
  /** Always `''` in the defaults card: the server refuses a repository URL for `*`. */
  repo_url: string
  /** The committed chips, in upper case. */
  ticket_prefixes: readonly string[]
  /** The text in the chips field that is not a chip yet. Save treats it as more prefixes. */
  prefix_text: string
  ticket_url: string
}

/** The names of the form fields, for errors and focus. */
export const SettingsField = {
  Alias: 'alias',
  RepoUrl: 'repo_url',
  TicketPrefixes: 'ticket_prefixes',
  TicketUrl: 'ticket_url',
} as const
export type SettingsField = (typeof SettingsField)[keyof typeof SettingsField]

/** The fields in form order: the first one with an error gets the focus after a failed save. */
export const FIELD_ORDER: readonly SettingsField[] = [
  SettingsField.Alias,
  SettingsField.RepoUrl,
  SettingsField.TicketPrefixes,
  SettingsField.TicketUrl,
]

const isSettingsField = (value: unknown): value is SettingsField => FIELD_ORDER.some((name) => name === value)

/** The example number of the live ticket example ("SHOP-155 opens …"). */
const EXAMPLE_TICKET_NUMBER = '155'

/** A ticket ID at the end of a pasted link, with an optional Linear title slug after it: `…/issue/SHOP-155` or `…/issue/SHOP-155/fix-the-login`. */
const TRAILING_TICKET = /^(.*\/)([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})(?:\/[^/?#]*)?\/?$/

/**
 * The prefixes in a typed or pasted text: split on spaces and commas, changed to upper case, empty parts dropped.
 * - Duplicates stay here: {@link mergePrefixes} removes them.
 */
export function parsePrefixes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part !== '')
}

/** The chips plus the prefixes in `text`, in input order, with no duplicates. */
export function mergePrefixes(chips: readonly string[], text: string): string[] {
  return [...new Set([...chips.map((chip) => chip.toUpperCase()), ...parsePrefixes(text)])]
}

/**
 * The template of a pasted full ticket link: the ticket ID at its end replaced by `{id}`.
 * - `undefined` when the text already has `{id}`, or does not end with a ticket ID.
 * - A Linear title slug after the ID is dropped: Linear opens `…/issue/SHOP-155` without it.
 */
export function templateFromTicketLink(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.includes(TICKET_ID_PLACEHOLDER)) return undefined
  const match = TRAILING_TICKET.exec(trimmed)
  return match ? `${match[1]}${TICKET_ID_PLACEHOLDER}` : undefined
}

/** The live example under the ticket link field: an ID from the first prefix and its link, or `undefined` when either part is missing or not valid (the template needs `{id}` exactly one time). */
export function ticketExample(prefixes: readonly string[], template: string): { id: string; url: string } | undefined {
  const first = prefixes[0]
  if (!first) return undefined
  const trimmed = template.trim()
  if (trimmed.split(TICKET_ID_PLACEHOLDER).length !== 2) return undefined
  const id = `${first}-${EXAMPLE_TICKET_NUMBER}`
  const url = ticketUrl({ ticket_url: trimmed }, id)
  return url ? { id, url } : undefined
}

/** The draft of a stored value set. */
export function draftFrom(
  settings: Pick<ProjectItem, 'repo_url' | 'ticket_prefixes' | 'ticket_url' | 'alias'> | TicketSettings,
): SettingsDraft {
  return {
    alias: 'alias' in settings ? (settings.alias ?? '') : '',
    repo_url: 'repo_url' in settings ? settings.repo_url : '',
    ticket_prefixes: settings.ticket_prefixes,
    prefix_text: '',
    ticket_url: settings.ticket_url,
  }
}

/** The PUT body of the form: every field of {@link ProjectSettingsInput} except the hidden state and the ingest choice, which Settings changes. */
export type DraftInput = {
  [Key in Exclude<keyof ProjectSettingsInput, 'hidden' | 'ingest'>]-?: NonNullable<ProjectSettingsInput[Key]>
}

/** The PUT body of a draft before validation: the pending chip text joins the prefixes. */
export function draftInput(draft: SettingsDraft): DraftInput {
  return {
    alias: draft.alias.trim(),
    repo_url: draft.repo_url.trim(),
    ticket_prefixes: mergePrefixes(draft.ticket_prefixes, draft.prefix_text),
    ticket_url: draft.ticket_url.trim(),
  }
}

/** True when the draft would store something other than `saved`. Case of the prefixes and outer spaces do not count. */
export function isChanged(draft: SettingsDraft, saved: SettingsDraft): boolean {
  const next = draftInput(draft)
  const before = draftInput(saved)
  return (
    next.alias !== before.alias ||
    next.repo_url !== before.repo_url ||
    next.ticket_url !== before.ticket_url ||
    next.ticket_prefixes.join(' ') !== before.ticket_prefixes.join(' ')
  )
}

/** The result of {@link validateDraft}. */
export interface DraftCheck {
  /** The parsed PUT body, or `undefined` when a field is not valid. */
  input: ProjectSettingsInput | undefined
  /** The first error text of each field. */
  errors: Partial<Record<SettingsField, string>>
  /** Indexes into {@link draftInput}`.ticket_prefixes` of the prefixes that are not valid, so their chips show the error state. */
  badPrefixes: ReadonlySet<number>
}

/**
 * Checks a draft with the schema that the server applies to the PUT body of `project` ({@link settingsInputSchemaFor}).
 * - The defaults (`*`) need 1 or more prefixes. A project's own settings may have 0.
 * <agent>Do not add rules here that the schema in `app/shared/contract.ts` does not have: the browser and the server must agree.</agent>
 */
export function validateDraft(draft: SettingsDraft, project: string = ''): DraftCheck {
  const result = settingsInputSchemaFor(project).safeParse(draftInput(draft))
  if (result.success) return { input: result.data, errors: {}, badPrefixes: new Set() }
  const errors: Partial<Record<SettingsField, string>> = {}
  const badPrefixes = new Set<number>()
  for (const issue of result.error.issues) {
    const [field, index] = issue.path
    if (!isSettingsField(field)) continue
    errors[field] ??= issue.message
    if (field === SettingsField.TicketPrefixes && typeof index === 'number') badPrefixes.add(index)
  }
  return { input: undefined, errors, badPrefixes }
}

/** Where the effective repository of a project comes from. */
export const RepoSource = {
  /** The owner stored a URL. */
  Set: 'set',
  /** The URL comes from the git remote of the session folders. */
  Detected: 'detected',
  /** No stored URL and no detected repository. */
  None: 'none',
} as const
export type RepoSource = (typeof RepoSource)[keyof typeof RepoSource]

export function repoSource(item: Pick<ProjectItem, 'repo_url' | 'detected_repo_url'>): RepoSource {
  if (item.repo_url !== '') return RepoSource.Set
  return item.detected_repo_url !== '' ? RepoSource.Detected : RepoSource.None
}

/** The short text of a repository link: `owner/name` for a GitHub URL, else the host and the path. */
export function repoLabel(url: string): string {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\.git$/, '').replace(/^\/+|\/+$/g, '')
    if (parsed.hostname === 'github.com' && path !== '') return path
    return path === '' ? parsed.hostname : `${parsed.hostname}/${path}`
  } catch {
    return url
  }
}

/**
 * The cached list with the answer of a PUT in place, so the row shows the new values before the refetch.
 * - A PUT of `*` answers the defaults: they replace `defaults`. The effective values of the other rows wait for the refetch.
 */
export function withSavedItem(list: ProjectList, item: ProjectItem): ProjectList {
  if (item.project === ProjectKey.Defaults)
    return { ...list, defaults: { ticket_prefixes: item.ticket_prefixes, ticket_url: item.ticket_url } }
  return {
    ...list,
    projects: list.projects.map((entry) =>
      entry.project === item.project ? { ...item, sessions: entry.sessions, last_ts: entry.last_ts } : entry,
    ),
  }
}

/** The cached list after a DELETE: the row has no own settings, so the defaults and the detected repository apply. */
export function withoutOwnSettings(list: ProjectList, project: string): ProjectList {
  return {
    ...list,
    projects: list.projects.map((entry) =>
      entry.project === project
        ? {
            ...entry,
            repo_url: '',
            ticket_prefixes: [],
            ticket_url: '',
            configured: false,
            effective: { repo_url: entry.detected_repo_url, ...list.defaults },
          }
        : entry,
    ),
  }
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The value of an item that a sort key compares. A missing count reads 0. */
function sortValue(item: ProjectItem, sort: ProjectSort): number {
  if (sort === ProjectSort.Sessions) return item.sessions
  if (sort === ProjectSort.Worktrees) return item.worktrees ?? 0
  if (sort === ProjectSort.Branches) return item.branches ?? 0
  const ms = Date.parse(item.last_ts)
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms
}

/**
 * The items in the order of a sort key (modern-web-guidance "sortable-table": numbers as numbers, text with `Intl.Collator`).
 * - Numbers and times: largest first. A project with no sessions (`last_ts` `''`) comes last. Name: A to Z by the alias, else the name. "No project" sorts by its display name.
 * - The sort is stable, so equal items keep the server order (newest activity first).
 */
export function sortProjects(items: readonly ProjectItem[], sort: ProjectSort): ProjectItem[] {
  if (sort === ProjectSort.Name)
    return [...items].sort((a, b) =>
      nameCollator.compare(a.alias || projectName(a.project), b.alias || projectName(b.project)),
    )
  return [...items].sort((a, b) => sortValue(b, sort) - sortValue(a, sort))
}

/**
 * A folder path in two parts for the middle cut (modern-web-guidance "single-line-overflow", "Keeping the end visible"): `head` may cut with an ellipsis, `tail` (the last path part with its separator) stays whole.
 * - `/home/me/projects/app` → `{ head: '/home/me/projects', tail: '/app' }`. A trailing separator is dropped. A path with no separator is all tail.
 */
export function splitFolder(path: string): { head: string; tail: string } {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut <= 0) return { head: '', tail: trimmed }
  return { head: trimmed.slice(0, cut), tail: trimmed.slice(cut) }
}

/**
 * The text in place of the folder of a machine with no main checkout folder, or `undefined` when `folder` is set.
 * - "No folder stored" when the machine also has no worktree session: its sessions have no row in `idb.agents` yet (seen on a new session).
 */
export function noFolderText(
  host: Pick<ProjectHost, 'folder' | 'folders' | 'worktree_sessions'>,
  project: string,
): string | undefined {
  if (host.folder !== '') return undefined
  if (project === ProjectKey.None) return `${formatNumber(host.folders)} ${host.folders === 1 ? 'folder' : 'folders'}`
  if (host.worktree_sessions === 0) return 'No folder stored'
  return `Only in worktrees: ${formatNumber(host.worktree_sessions)} ${host.worktree_sessions === 1 ? 'session' : 'sessions'}`
}

/**
 * The summary as one plain line for a Projects list row: no `<details>` block, and no link, list, code or emphasis marks.
 */
export function summaryLine(text: string): string {
  return text
    .replace(/<details[\s\S]*?(?:<\/details>|$)/gi, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[`*]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
