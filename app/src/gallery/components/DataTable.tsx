import { type ReactNode, useId } from 'react'

/** Cell alignment. Numbers align right with tabular figures. */
export const Align = {
  text: 'text',
  num: 'num',
} as const
export type Align = (typeof Align)[keyof typeof Align]

export interface Column<Row> {
  header: string
  align?: Align
  value: (row: Row) => ReactNode
}

interface DataTableProps<Row> {
  caption: string
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string
}

/** Accessible table twin of a chart. The first column is the row header. */
export function DataTable<Row>({ caption, columns, rows, rowKey }: DataTableProps<Row>) {
  const captionId = useId()
  return (
    <div className="table-wrapper" role="region" aria-labelledby={captionId} tabIndex={0}>
      <table>
        <caption id={captionId}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.header} scope="col" className={column.align === Align.num ? 'num' : undefined}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((column, columnIndex) => {
                const className = column.align === Align.num ? 'num' : undefined
                return columnIndex === 0 ? (
                  <th key={column.header} scope="row" className={className}>
                    {column.value(row)}
                  </th>
                ) : (
                  <td key={column.header} className={className}>
                    {column.value(row)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
