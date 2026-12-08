import { z } from 'zod'
import { resultColumnSchema, type ResultColumn } from '../shared/contract'
import {
  DatabaseFailure,
  codeOfText,
  failureMessage,
  failureOfCode,
  isTemporaryFailure,
} from '../shared/database-errors'
import { DatabaseUser, HttpMethod, HttpStatus, Limits, type AiTable, type ServerConfig } from './constants'

export type QueryRow = Record<string, unknown>
export interface QueryOptions {
  signal?: AbortSignal | undefined
  params?: Record<string, string>
  settings?: Record<string, string>
  /** The time limit of this request. The default is {@link Limits.TimeoutMs}. */
  timeoutMs?: number
}
export interface QueryResult {
  columns: ResultColumn[]
  rows: QueryRow[]
  rowCount: number
  elapsedMs: number
}
export interface ClickHouseClient {
  query(sql: string, options?: QueryOptions): Promise<QueryResult>
  command(sql: string, options?: QueryOptions): Promise<void>
  insert(table: AiTable, rows: QueryRow[]): Promise<void>
}
export interface ClickHouseClients {
  reader: ClickHouseClient
  agent: ClickHouseClient
}

const responseSchema = z.object({
  meta: z.array(resultColumnSchema),
  data: z.array(z.record(z.string(), z.unknown())),
  statistics: z.object({ elapsed: z.number().nonnegative() }).optional(),
})
const baseSettings = {
  default_format: 'JSON',
  date_time_output_format: 'iso',
  date_time_input_format: 'best_effort',
  output_format_json_quote_64bit_integers: '0',
  session_timezone: 'UTC',
  wait_end_of_query: '1',
} as const

const MiB = 1024 * 1024

/**
 * Settings for each kind of read. Pass one as `settings` of {@link ClickHouseClient.query}.
 * - Each limit fits the user profiles of `stack/clickhouse/users.d/idb.xml` (`reader`: `readonly=2`, `max_execution_time` at most 60 s).
 * <agent>Astra's preview database ran out of memory with `max_server_memory_usage` 1.2 GB (the user's `MEMORY_LIMIT_EXCEEDED`, 2026-11-19). Its resident memory came from system logs, not from these reads: every Ask state read stayed under 10 MiB there.</agent>
 */
export const QuerySettings = {
  /**
   * Ask state reads by key (threads, messages, the stream journal): small rows, so a low memory cap and 2 threads.
   * - A state read that hits the cap fails with a plain message ({@link DatabaseFailure.Memory}) instead of taking memory from analytic queries.
   */
  State: { max_memory_usage: String(256 * MiB), max_threads: '2', max_execution_time: '30' },
  /**
   * Analytic reads that Ask runs for the user (`run_query`, saved panels, hook run counts): 2 GiB, and large groups and sorts spill to disk at 1 GiB before the cap.
   */
  Analytics: {
    max_memory_usage: String(2048 * MiB),
    max_bytes_before_external_group_by: String(1024 * MiB),
    max_bytes_before_external_sort: String(1024 * MiB),
  },
} as const satisfies Record<string, Record<string, string>>

/**
 * A failed ClickHouse request.
 * - `message` is plain text for the reader and the model: a mapped failure ({@link DatabaseFailure}) has its plain message, a SQL error keeps the ClickHouse text.
 * - `detail` keeps the raw ClickHouse text for logs.
 */
export class ClickHouseError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly failure: DatabaseFailure = DatabaseFailure.Query,
    public readonly code?: number,
    public readonly detail?: string,
  ) {
    super(message)
  }

  /** True when the same request can work a few seconds later with no change ({@link isTemporaryFailure}). */
  get temporary(): boolean {
    return isTemporaryFailure(this.failure)
  }
}

/**
 * The HTTP status that the Ask API answers for a failure.
 * - 503 for memory and a busy server, so clients retry (TanStack AI reconnects on 503).
 * - 502 for no connection: the chat journal retries a write once on 502 (`chat-streams.ts` `retryWrite`).
 * - 504 for no answer in 130 seconds. 400 for the rest, as before.
 */
function statusOf(failure: DatabaseFailure): number {
  if (failure === DatabaseFailure.Memory || failure === DatabaseFailure.Busy) return HttpStatus.ServiceUnavailable
  if (failure === DatabaseFailure.Unreachable) return HttpStatus.BadGateway
  if (failure === DatabaseFailure.NoAnswer) return HttpStatus.GatewayTimeout
  return HttpStatus.BadRequest
}

/** The error for a ClickHouse answer that is not 2xx. The code comes from the `X-ClickHouse-Exception-Code` header, else from the text. */
export function errorFromResponse(status: number, text: string, codeHeader: string | null): ClickHouseError {
  const detail = text
    .replace(/\s*\(version [^)]*\)\)?\s*$/s, '')
    .trim()
    .slice(0, 4000)
  if (status === 401 || status === 403)
    return new ClickHouseError(
      detail || 'ClickHouse refused the sign-in.',
      HttpStatus.BadGateway,
      DatabaseFailure.Query,
      undefined,
      detail,
    )
  const header = codeHeader === null ? Number.NaN : Number(codeHeader)
  const code = Number.isInteger(header) && header > 0 ? header : codeOfText(detail)
  const failure = failureOfCode(code)
  if (failure === DatabaseFailure.Query)
    return new ClickHouseError(
      detail || 'ClickHouse returned an error with no text.',
      HttpStatus.BadRequest,
      failure,
      code,
      detail,
    )
  return new ClickHouseError(failureMessage(failure, code), statusOf(failure), failure, code, detail)
}

export function createClickHouseClient(
  config: { url: string; user: string; password: string },
  fetcher: typeof fetch = fetch,
): ClickHouseClient {
  async function send(body: string, options: QueryOptions = {}): Promise<string> {
    const url = new URL(config.url)
    for (const [name, value] of Object.entries({ ...baseSettings, ...options.settings }))
      url.searchParams.set(name, value)
    if (config.user === DatabaseUser.Reader && options.signal)
      url.searchParams.set('cancel_http_readonly_queries_on_client_close', '1')
    /** ClickHouse decodes HTTP parameters as escaped text before it substitutes typed String values. */
    for (const [name, value] of Object.entries(options.params ?? {})) {
      url.searchParams.set(
        `param_${name}`,
        value
          .replace(/\\/g, '\\\\')
          .replace(/\n/g, '\\n')
          .replace(/\r/g, '\\r')
          .replace(/\t/g, '\\t')
          .replace(/\0/g, '\\0'),
      )
    }
    const timeout = AbortSignal.timeout(options.timeoutMs ?? Limits.TimeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    let response: Response
    let text: string
    try {
      response = await fetcher(url, {
        method: HttpMethod.Post,
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        body,
        signal,
      })
      text = await response.text()
    } catch (error) {
      options.signal?.throwIfAborted()
      const failure = timeout.aborted ? DatabaseFailure.NoAnswer : DatabaseFailure.Unreachable
      throw new ClickHouseError(
        failureMessage(failure),
        statusOf(failure),
        failure,
        undefined,
        error instanceof Error ? error.message : undefined,
      )
    }
    if (!response.ok)
      throw errorFromResponse(response.status, text, response.headers.get('X-ClickHouse-Exception-Code'))
    return text
  }
  return {
    async query(sql, options) {
      const start = performance.now()
      const text = await send(sql, options)
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        throw new ClickHouseError(
          'ClickHouse did not return JSON. Remove the FORMAT clause and try again.',
          HttpStatus.BadRequest,
        )
      }
      const result = responseSchema.safeParse(json)
      if (!result.success)
        throw new ClickHouseError(
          'ClickHouse did not return a result table. Remove the FORMAT clause and try again.',
          HttpStatus.BadRequest,
        )
      return {
        columns: result.data.meta,
        rows: result.data.data,
        rowCount: result.data.data.length,
        elapsedMs: result.data.statistics ? result.data.statistics.elapsed * 1000 : performance.now() - start,
      }
    },
    async command(sql, options) {
      await send(sql, options)
    },
    async insert(table, rows) {
      if (rows.length === 0) return
      await send(`INSERT INTO ${table} FORMAT JSONEachRow\n${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
    },
  }
}

export function createClients(config: ServerConfig): ClickHouseClients {
  return {
    reader: createClickHouseClient({
      url: config.clickhouseUrl,
      user: DatabaseUser.Reader,
      password: config.readerPassword,
    }),
    agent: createClickHouseClient({
      url: config.clickhouseUrl,
      user: DatabaseUser.Agent,
      password: config.agentPassword,
    }),
  }
}
