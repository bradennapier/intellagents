/**
 * @packageDocumentation
 * Plain messages for ClickHouse failures. The Ask server (`server/clickhouse.ts`) and the browser (`src/ask/errors.ts`) share them, so a raw `Code: 241. DB::Exception: …` text never reaches the reader.
 * <agent>
 * - Add a code to {@link FAILURE_BY_CODE} only with a message in {@link failureMessage} that names a next step.
 * - The raw ClickHouse text stays in server logs and in `ClickHouseError.detail`. A SQL error (any unmapped code) keeps its ClickHouse text, because the model and the reader need it to fix the SQL.
 * </agent>
 */

/** The kinds of database failure that Ask explains in plain words. */
export const DatabaseFailure = {
  /** Code 241 `MEMORY_LIMIT_EXCEEDED`: the query, the user or the whole server reached its memory limit. */
  Memory: 'memory',
  /** Code 159 `TIMEOUT_EXCEEDED`: the query ran longer than its `max_execution_time`. */
  Timeout: 'timeout',
  /** Code 160 `TOO_SLOW`: ClickHouse estimated that the query would pass its time limit and stopped it early. */
  TooSlow: 'too-slow',
  /** Code 202 `TOO_MANY_SIMULTANEOUS_QUERIES`: the server already runs its maximum number of queries. */
  Busy: 'busy',
  /** No answer from ClickHouse: a network fault, a stopped or restarting server (codes 209 and 210 included). */
  Unreachable: 'unreachable',
  /** ClickHouse gave no answer within the client limit of 130 seconds. */
  NoAnswer: 'no-answer',
  /** Any other ClickHouse error, for example a SQL error. Its message keeps the ClickHouse text. */
  Query: 'query',
} as const
export type DatabaseFailure = (typeof DatabaseFailure)[keyof typeof DatabaseFailure]

/** ClickHouse error codes with a plain message. */
const FAILURE_BY_CODE: Readonly<Record<number, DatabaseFailure>> = {
  241: DatabaseFailure.Memory,
  159: DatabaseFailure.Timeout,
  160: DatabaseFailure.TooSlow,
  202: DatabaseFailure.Busy,
  209: DatabaseFailure.Unreachable,
  210: DatabaseFailure.Unreachable,
}

/** The kind of failure for a ClickHouse error code. An unknown or missing code is {@link DatabaseFailure.Query}. */
export function failureOfCode(code: number | undefined): DatabaseFailure {
  return (code !== undefined && FAILURE_BY_CODE[code]) || DatabaseFailure.Query
}

/**
 * True when the same request can work a few seconds later with no change: memory pressure, a busy server, no connection.
 * - A timeout is not temporary: the same query hits the same limit again.
 */
export function isTemporaryFailure(failure: DatabaseFailure): boolean {
  return (
    failure === DatabaseFailure.Memory ||
    failure === DatabaseFailure.Busy ||
    failure === DatabaseFailure.Unreachable ||
    failure === DatabaseFailure.NoAnswer
  )
}

/** The plain message of a failure, with the next step. `code` is the ClickHouse code, when there is one. */
export function failureMessage(failure: DatabaseFailure, code?: number): string {
  const tag = code === undefined ? '' : ` (ClickHouse code ${code})`
  switch (failure) {
    case DatabaseFailure.Memory:
      return `The database does not have enough memory for this request now${tag}. Try again in a moment. For a data question, use a shorter time range, fewer groups or a LIMIT.`
    case DatabaseFailure.Timeout:
      return `The database stopped the query at its time limit${tag}. Use a shorter time range or fewer columns, then try again.`
    case DatabaseFailure.TooSlow:
      return `The database estimated that the query is too slow for its time limit and stopped it${tag}. Use a shorter time range or a more selective filter, then try again.`
    case DatabaseFailure.Busy:
      return `The database runs too many queries now${tag}. Try again in a few seconds.`
    case DatabaseFailure.Unreachable:
      return `Ask cannot reach the database${tag}. The database can be restarting, or the network can be down. Try again in a moment.`
    case DatabaseFailure.NoAnswer:
      return 'The database did not answer within 130 seconds. Try again, or ask a smaller question.'
    case DatabaseFailure.Query:
      return `The database refused the query${tag}.`
  }
}

/** The ClickHouse code at the start of an error text (`Code: 241. DB::Exception: …`), or `undefined`. */
export function codeOfText(text: string): number | undefined {
  const match = /(?:^|["\s])Code:\s*(\d{1,4})\.\s*DB::Exception/.exec(text)
  return match ? Number(match[1]) : undefined
}

/**
 * A plain message for an error text that holds a mapped ClickHouse failure, else `undefined`.
 * - For text that an older server or a tool result passes on unchanged.
 */
export function plainDatabaseText(text: string): { failure: DatabaseFailure; message: string } | undefined {
  const code = codeOfText(text)
  const failure = failureOfCode(code)
  return failure === DatabaseFailure.Query ? undefined : { failure, message: failureMessage(failure, code) }
}
