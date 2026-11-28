import { chartSpecSchema, type ChartSpec, type ResultColumn } from '../shared/contract'
import { RequestError } from './errors'

export function validateChartColumns(chart: unknown, columns: readonly ResultColumn[]): ChartSpec {
  const parsed = chartSpecSchema.parse(chart)
  const names = new Set(columns.map((column) => column.name))
  for (const field of [parsed.x, parsed.y, parsed.series]) {
    if (field !== undefined && !names.has(field))
      throw new RequestError(`The chart field "${field}" is not a result column. Choose a result column.`)
  }
  return parsed
}
