/** @packageDocumentation Run one checked statement with the read-only telemetry client. */
import { SqlKind } from '../shared/contract'
import { QuerySettings } from './clickhouse'
import { Limits } from './constants'
import { RequestError } from './errors'
import { classify } from './sql-guard'
import type { AiStore } from './store'

/** At most {@link Limits.QueryRows} result rows (the rest are cut, not an error), with the memory limits of {@link QuerySettings.Analytics}. */
const querySettings = {
  ...QuerySettings.Analytics,
  max_result_rows: String(Limits.QueryRows),
  result_overflow_mode: 'break',
} as const

export async function readQuery(store: AiStore, sql: string, signal?: AbortSignal) {
  const reader = store.telemetryReader
  const { kind, reason } = await classify(sql, reader, signal)
  if (kind !== SqlKind.Read)
    throw new RequestError(`This tool accepts read queries only. ${reason} Use execute_sql for a change.`)
  return reader.query(sql, { settings: querySettings, signal })
}
