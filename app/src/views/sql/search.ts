import { z } from 'zod'

/**
 * Search params of `/sql`: none. The old page keeps the SQL text in `localStorage`, not in the URL (`explorer/public/pages.js:741-744`). U7b owns this file.
 * The global filters do not apply here: the shell hides the filter bar on this route.
 */
export const sqlSearchSchema = z.object({})
