import { z } from 'zod'

/** The prefix of a saved query's own params in the URL: `?p.program=git` (the old `p.<name>`, `explorer/public/pages.js:697`). */
export const QUERY_PARAM_PREFIX = 'p.'

export type QueryParamKey = `${typeof QUERY_PARAM_PREFIX}${string}`

const text = z.string().min(1).optional().catch(undefined)

const baseSchema = z.object({
  /** The chart metric that "Chart shows" picked (`chartCard` `onMetric`). */
  m: text,
  /** Identifier choices. Each one passes only when the query has it and the value is in its options (checked at run time). */
  group: text,
  split: text,
  sort: text,
  metric: text,
})

export type QuerySearch = z.infer<typeof baseSchema> & { [key: QueryParamKey]: string | undefined }

/**
 * Search params of `/query/$name`. U7b owns this file. Never add a global filter key here.
 * Keeps every `p.<param>` key as text, beside the fixed keys.
 */
export function validateQuerySearch(raw: Record<string, unknown>): QuerySearch {
  const params: Record<QueryParamKey, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith(QUERY_PARAM_PREFIX) && key.length > QUERY_PARAM_PREFIX.length && typeof value === 'string')
      params[key as QueryParamKey] = value
  }
  return { ...baseSchema.parse(raw), ...params }
}

/** Search params of `/query` (the list of saved queries): none of its own. */
export const queriesSearchSchema = z.object({})
