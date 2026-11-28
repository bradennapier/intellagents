/** One CSV field. Arrays join with spaces, as in the old explorer. A field with a quote, a comma or a line break is quoted. */
export function csvField(value: unknown): string {
  const text = Array.isArray(value)
    ? value.map(String).join(' ')
    : value === null || value === undefined
      ? ''
      : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** A result as CSV text: a header row of column names, then one row per result row, joined with `\n` (the old `csvButton`). */
export function toCsv(
  columns: readonly { name: string }[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  const header = columns.map((column) => csvField(column.name)).join(',')
  return [header, ...rows.map((row) => columns.map((column) => csvField(row[column.name])).join(','))].join('\n')
}

/** A safe file name stem: letters, digits, `-` and `_` only. */
export const csvFileName = (stem: string): string =>
  `${stem.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'result'}.csv`

/**
 * Saves a result as a CSV file through a temporary object URL.
 * - Works under the app CSP: a `blob:` download is not a script or a fetch, and `a.href` is not a Trusted Types sink.
 */
export function downloadCsv(
  columns: readonly { name: string }[],
  rows: readonly Readonly<Record<string, unknown>>[],
  stem: string,
): void {
  const url = URL.createObjectURL(new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = csvFileName(stem)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
