/** A ClickHouse failure, with text that the API can show to the user. */
export class ClickHouseError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

/**
 * The caller's `signal` stopped the query: the browser closed its request before the answer.
 * - The explorer sends no answer and logs no error for it (`explorer/lib/app.mjs`).
 */
export class QueryCancelledError extends Error {
  constructor() {
    super('The client closed the request, so the query stopped.')
    this.name = 'QueryCancelledError'
  }
}

/**
 * Settings sent with every query.
 * - `date_time_output_format=iso` writes each time as UTC with `Z`, so the browser converts it to local time.
 * - `session_timezone=UTC` makes ad-hoc SQL read time literals as UTC. Saved queries do not depend on it,
 *   because `bin/idb doctor` runs them without it.
 * - `wait_end_of_query=1` makes a late error return a non-200 status instead of a cut JSON body.
 * - `cancel_http_readonly_queries_on_client_close=1` makes ClickHouse stop the query (code 394, QUERY_WAS_CANCELLED) when the
 *   connection closes. It works only for a `readonly` user: `reader` has `readonly=2`. Without it, a query ran to its end after
 *   the browser left the page (follow-up 18: Home queries of 8-12 s slowed the Sessions list from 2 s to 10 s).
 */
const BASE_SETTINGS = {
  default_format: 'JSON',
  date_time_output_format: 'iso',
  output_format_json_quote_64bit_integers: '0',
  session_timezone: 'UTC',
  wait_end_of_query: '1',
  cancel_http_readonly_queries_on_client_close: '1',
}

/** Removes the version suffix and trailing space from a ClickHouse error text. */
export function cleanError(text) {
  return (
    String(text)
      .replace(/\s*\(version [^)]*\)\)?\s*$/s, '')
      .trim()
      .slice(0, 4000) || 'ClickHouse returned an error with no text.'
  )
}

/**
 * The signal of one ClickHouse request: the caller's `signal` (the browser request closed) or the timeout, whichever comes first.
 * - Aborting the fetch closes the connection, so ClickHouse stops the query (`cancel_http_readonly_queries_on_client_close`).
 */
export const requestSignal = (signal, timeoutMs) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)

/**
 * Runs one query as the reader user and returns the parsed `JSON` output (`meta`, `data`, `statistics`).
 * - Values go only into `param_<name>` URL fields; the SQL text is sent unchanged as the body.
 * - `signal` aborts when the browser request closes: the query stops, and the call throws {@link QueryCancelledError}.
 */
export async function queryClickHouse({
  url,
  user,
  password,
  sql,
  params = {},
  settings = {},
  timeoutMs = 65000,
  signal,
}) {
  const search = new URLSearchParams({ ...BASE_SETTINGS, ...settings })
  for (const [name, value] of Object.entries(params)) search.set(`param_${name}`, value)
  let response
  let text
  try {
    response = await fetch(`${url.replace(/\/+$/, '')}/?${search}`, {
      method: 'POST',
      body: sql,
      headers: {
        Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        'Content-Type': 'text/plain; charset=utf-8',
      },
      signal: requestSignal(signal, timeoutMs),
    })
    text = await response.text()
  } catch (error) {
    if (signal?.aborted) throw new QueryCancelledError()
    const why =
      error.name === 'TimeoutError'
        ? `no answer in ${Math.round(timeoutMs / 1000)} s`
        : (error.cause?.code ?? error.message)
    throw new ClickHouseError(`Cannot reach ClickHouse (${why}).`, 502)
  }
  if (!response.ok)
    throw new ClickHouseError(cleanError(text), response.status === 401 || response.status === 403 ? 502 : 400)
  try {
    const json = JSON.parse(text)
    if (!Array.isArray(json.meta) || !Array.isArray(json.data)) throw new Error('no meta or data')
    return json
  } catch {
    throw new ClickHouseError('ClickHouse did not return JSON. Remove any FORMAT clause from the query.', 400)
  }
}
