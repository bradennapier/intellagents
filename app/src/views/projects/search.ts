import { z } from 'zod'

/** The sort keys of the Projects list (`?sort=`). Absent: last activity. */
export const ProjectSort = {
  /** Newest activity first. The default. */
  LastActivity: 'last',
  /** Most top-level sessions first. */
  Sessions: 'sessions',
  /** Most worktree names first. */
  Worktrees: 'worktrees',
  /** Most branch names first. */
  Branches: 'branches',
  /** A to Z. */
  Name: 'name',
} as const
export type ProjectSort = (typeof ProjectSort)[keyof typeof ProjectSort]

/** Search params of `/project`: the project name, and `(none)` for the sessions with no project. The page reads no global filter. */
export const projectSearchSchema = z.object({ name: z.string().optional().catch(undefined) })

/** Search params of `/projects`. Never add a global filter key here (`src/shell/filters.ts` `FILTER_KEYS`). */
export const projectsSearchSchema = z.object({
  sort: z
    .enum(Object.values(ProjectSort) as [ProjectSort, ...ProjectSort[]])
    .optional()
    .catch(undefined),
})
