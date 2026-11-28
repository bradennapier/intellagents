import { ColumnKind, isNumericKind, parseTime, toNumber } from '../../data/format'

/** The direction of a sort, as the `aria-sort` value of the sorted header. */
export const SortDirection = {
  Ascending: 'ascending',
  Descending: 'descending',
} as const
export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection]

/**
 * The `aria-sort` value of a sortable header.
 * <agent>
 * - Every sortable header carries `aria-sort`, `none` when it is not the sort column. This is the lead's decision; the modern-web-guidance "sortable-table" guide says to omit `none`.
 * - A header without a sort button has no `aria-sort`.
 * </agent>
 */
export const AriaSort = {
  ...SortDirection,
  /** A sortable column that is not the sort column now. */
  None: 'none',
} as const
export type AriaSort = (typeof AriaSort)[keyof typeof AriaSort]

/** First activation sorts ascending; each repeat on the same column toggles (modern-web-guidance "sortable-table"). */
export const nextDirection = (current: SortDirection | null): SortDirection =>
  current === SortDirection.Ascending ? SortDirection.Descending : SortDirection.Ascending

const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' })

type Row = Readonly<Record<string, unknown>>

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)

function sortValue(value: unknown, kind: ColumnKind): number | string {
  if (Array.isArray(value)) return value.map(String).join(' ')
  if (kind === ColumnKind.Time) return parseTime(String(value))
  if (isNumericKind(kind)) return toNumber(value) ?? Number.NaN
  return String(value)
}

/**
 * The rows sorted by one column (the old `sortBy`, `explorer/public/table.js`).
 * - Numbers and times compare as numbers, text with `Intl.Collator` (numeric, base sensitivity).
 * - Empty values go last in both directions.
 * - Stable: equal rows keep their order. Returns a new array.
 */
export function sortRows<T extends Row>(
  rows: readonly T[],
  column: string,
  kind: ColumnKind,
  direction: SortDirection,
): T[] {
  const factor = direction === SortDirection.Ascending ? 1 : -1
  return rows.slice().sort((a, b) => {
    const x = a[column]
    const y = b[column]
    if (isEmpty(x) || isEmpty(y)) return Number(isEmpty(x)) - Number(isEmpty(y))
    const left = sortValue(x, kind)
    const right = sortValue(y, kind)
    if (typeof left === 'number' && typeof right === 'number') return factor * (left - right)
    return factor * collator.compare(String(left), String(right))
  })
}
