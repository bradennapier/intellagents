import { z } from 'zod'
import { TreeFamilies, TreeShow } from './tree-grid-model'

/** `view` values of the session page. */
export const SessionView = {
  /** Opens the anatomy panel: context per request, compactions, largest contributors. Outlier flags link here. */
  Anatomy: 'anatomy',
  Trace: 'trace',
  /** The hooks that ran in the session and its subagents, and the active hooks that apply to it, with their analysis (`hooks/SessionHooks.tsx`). */
  Hooks: 'hooks',
  /** Every image and file of the session and its subagents, with a viewer (`reader/media/SessionMedia.tsx`). */
  Media: 'media',
} as const
export type SessionView = (typeof SessionView)[keyof typeof SessionView]

/** `trace` values of the session page: what the run trace shows. */
export const SessionTrace = {
  /** Every recorded step (each reasoning step and tool call) on one time scale. Absent: the overview of runs and steering (`RunSections.tsx`). */
  Steps: 'steps',
} as const
export type SessionTrace = (typeof SessionTrace)[keyof typeof SessionTrace]

/** `only` values of the run trace's steps view (`RunTrace.tsx` `RunSteps`). */
export const StepFilter = {
  /** Only the failed tool calls: an error flag, a failed telemetry result or a non-zero exit code (`queries/session_run_trace.sql`). */
  Failed: 'failed',
} as const
export type StepFilter = (typeof StepFilter)[keyof typeof StepFilter]

/** `tree` values of the session page. */
export const TreePanel = {
  /** The session tree drawer is open (`SessionTree.tsx`). The `t…` params hold its state. */
  Open: 'open',
} as const
export type TreePanel = (typeof TreePanel)[keyof typeof TreePanel]

/** The params of the session tree drawer. The page removes them when the drawer closes. */
export const TREE_PARAMS = [
  'tree',
  'tsel',
  'tfrom',
  'tto',
  'tfam',
  'topen',
  'tfold',
  'tq',
  'ttype',
  'tshow',
] as const satisfies readonly (keyof SessionSearch)[]

/**
 * Search params of `/session/$id`: the old reader's deep links (`explorer/public/reader.js:82,205-210`). U2 owns this file. Never add a global filter key here.
 * The command palette writes `part` and `q` for a transcript match.
 */
export const sessionSearchSchema = z.object({
  /** `part_uid` to jump to and highlight (`queries/part_locate.sql`). */
  part: z.string().min(1).optional().catch(undefined),
  /** Find text inside the session (`queries/session_search.sql`). */
  q: z.string().min(1).optional().catch(undefined),
  /** `session_id` of the subagent node to read. Absent: the root session. */
  node: z.string().min(1).optional().catch(undefined),
  view: z
    .enum(Object.values(SessionView) as [SessionView, ...SessionView[]])
    .optional()
    .catch(undefined),
  /** With `view=trace`: `steps` shows every recorded step. Absent: the sections. */
  trace: z
    .enum(Object.values(SessionTrace) as [SessionTrace, ...SessionTrace[]])
    .optional()
    .catch(undefined),
  /**
   * The part number to jump to (`session_transcript.n`, from 1), when no `part` sets the target. The run trace writes it for a section.
   * - The reader removes it from the URL after the jump, so a reload stays where the user scrolled.
   */
  n: z.coerce.number().int().min(1).optional().catch(undefined),
  /**
   * Zero-based page in the current view: a transcript page of 200 parts, or a page of run trace sections (`RunTrace.tsx`).
   * - A transcript `part` link takes precedence over the page.
   */
  page: z.coerce.number().int().min(0).optional().catch(undefined),
  /**
   * With `view=trace`: a section of the run trace, as the turn where it starts (`session_turns.turn`, from 1). `run-sections-model.ts` `phaseAtTurn`.
   * - The overview opens that section's card and scrolls to it. With `trace=steps`, the steps view shows only that section's part range.
   * - A turn inside a section also finds it, so a link survives a change of the grouping.
   */
  section: z.coerce.number().int().min(1).optional().catch(undefined),
  /** With `trace=steps`: the `part_uid` of the step that the inspector shows. Absent: the first step of the page. */
  step: z.string().min(1).optional().catch(undefined),
  /** With `trace=steps`: `failed` shows only the failed tool calls. */
  only: z
    .enum(Object.values(StepFilter) as [StepFilter, ...StepFilter[]])
    .optional()
    .catch(undefined),
  /** `open`: the session tree drawer is open. A Back press closes it. */
  tree: z
    .enum(Object.values(TreePanel) as [TreePanel, ...TreePanel[]])
    .optional()
    .catch(undefined),
  /** The selected row of the tree drawer: a `session_id`. Absent: the open node. Selecting a row does not open its transcript. */
  tsel: z.string().min(1).optional().catch(undefined),
  /** The start of the visible time range of the tree: milliseconds after the tree's first event. Used only with `tto`. Absent: the whole tree. */
  tfrom: z.coerce.number().int().min(0).optional().catch(undefined),
  /** The end of the visible time range of the tree: milliseconds after the tree's first event. */
  tto: z.coerce.number().int().min(0).optional().catch(undefined),
  /** How the tree's families start: every family open or closed. Absent: a family of 3 or more descendants starts closed (`tree-grid-model.ts`). */
  tfam: z
    .enum(Object.values(TreeFamilies) as [TreeFamilies, ...TreeFamilies[]])
    .optional()
    .catch(undefined),
  /** Families the reader opened: short session IDs, comma-separated (`tree-grid-model.ts` `shortNodeId`). */
  topen: z.string().min(1).optional().catch(undefined),
  /** Families the reader closed: short session IDs, comma-separated. */
  tfold: z.string().min(1).optional().catch(undefined),
  /** The tree's text filter: every word must appear in the row's name, title, type, model or ID. */
  tq: z.string().min(1).optional().catch(undefined),
  /** The tree's type filter: a key of `typeFilterKey` (`main`, `workflow`, `linked`, or `type:<agent type>`). */
  ttype: z.string().min(1).optional().catch(undefined),
  /** The tree's "Show" filter: rows with errors, rows without errors, or rows in the visible time range. */
  tshow: z
    .enum(Object.values(TreeShow) as [TreeShow, ...TreeShow[]])
    .optional()
    .catch(undefined),
})
export type SessionSearch = z.infer<typeof sessionSearchSchema>
