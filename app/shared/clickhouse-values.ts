/** @packageDocumentation Read typed ClickHouse result values in the browser and on the server. */
const NULLABLE = /^(?:Nullable|LowCardinality)\((.*)\)$/

/** ClickHouse type without `Nullable(...)` and `LowCardinality(...)` wrappers. */
export function baseType(type: string): string {
  let current = type.trim()
  for (let match = NULLABLE.exec(current); match?.[1]; match = NULLABLE.exec(current)) current = match[1]
  return current
}

export const isNumericType = (type: string): boolean => /^(?:U?Int\d+|Float\d+|Decimal)/.test(baseType(type))

/**
 * A result value as a number, or `null`.
 * <agent>ClickHouse JSON quotes 64-bit integers ("1842"), so numeric strings count as numbers.</agent>
 */
export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  return null
}
