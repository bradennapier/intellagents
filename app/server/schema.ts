/** Read table and column definitions visible to the Explorer reader. @packageDocumentation */
import type { ClickHouseClient } from './clickhouse'
import { coreDataNotes } from './prompt'

export async function describeSchema(
  reader: ClickHouseClient,
  database?: string,
  table?: string,
  signal?: AbortSignal,
) {
  const params: Record<string, string> = {}
  const filters = ["database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')"]
  if (database !== undefined) {
    filters.push('database = {database:String}')
    params.database = database
  }
  if (table !== undefined) {
    filters.push('table = {table:String}')
    params.table = table
  }
  const result = await reader.query(
    `SELECT database, table, name, type, comment FROM system.columns WHERE ${filters.join(' AND ')} ORDER BY database, table, position`,
    { signal, params },
  )
  return { columns: result.rows, notes: coreDataNotes }
}
