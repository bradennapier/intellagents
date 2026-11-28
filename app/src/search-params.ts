/**
 * Search-string codec for the router: plain `key=value` pairs, the same format that the old explorer and `link_to` write.
 *
 * <agent>
 * - TanStack Router's default codec JSON-parses each value, so `?pr=123` became the number 123 and a retained string "123" came back as `pr=%22123%22`. Plain strings keep every URL readable and equal to what `app/server/links.ts` builds.
 * - Every parsed value is a string. Search validators must accept strings: `demo=1` is `'1'`, a page number is `'2'`.
 * - `true` is written as `1`, so `{ demo: true }` keeps its old `?demo=1` form. `false`, `undefined`, `null` and `''` drop the key.
 * </agent>
 */
export function parseSearch(search: string): Record<string, string> {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const result: Record<string, string> = {}
  for (const [key, value] of params) result[key] = value
  return result
}

/** The inverse of {@link parseSearch}. Arrays and objects are written as JSON, which no route uses today. */
export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === false || value === '') continue
    if (value === true) params.set(key, '1')
    else if (typeof value === 'string') params.set(key, value)
    else if (typeof value === 'number' || typeof value === 'bigint') params.set(key, String(value))
    else params.set(key, JSON.stringify(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

/**
 * True for a flag param in any form this app has written: `?demo=1` (this codec), `?demo=true` (the router's default codec before U1, still in bookmarks) and a literal `true` from a `<Link search>`.
 */
export function isTrueParam(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}
