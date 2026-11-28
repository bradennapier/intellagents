import '../../shell/table/table.css'
import { type ReactNode, useId } from 'react'
import { formatCompact, formatRate } from '../../data/format'
import { GROUP_LABELS } from '../../data/labels'
import { TOKEN_PARTS } from '../../data/token-parts'
import { TermName } from '../../shell/tip/Tip'
import { keyText, type Mover, type PartMover, signed } from './trends-model'

interface MoverTableProps<Row> {
  rows: readonly Row[]
  /** The movers dimension: names the first column. */
  dim: string
  /** Opens the "why" panel for the row's value. */
  onRow: (key: string) => void
}

/**
 * The frame of both mover tables: the shared result-table look, a named scroll region, and one button per row.
 * - The row button is the keyboard path. A click anywhere on the row does the same, as in the old page.
 * - Rows are keyed by value.
 */
function MoverFrame({ dim, head, children }: { dim: string; head: ReactNode; children: ReactNode }) {
  const captionId = useId()
  return (
    <div className="result-table mover-table">
      <div className="result-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table>
          <caption id={captionId} className="visually-hidden">
            Largest changes by {(GROUP_LABELS[dim] ?? dim).toLowerCase()}
          </caption>
          <thead>{head}</thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  )
}

function KeyCell({ value }: { value: string }) {
  return (
    <th scope="row">
      <button type="button" className="mover-key">
        {keyText(value)}
      </button>
    </th>
  )
}

const percentText = (share: number | null) => (share === null ? 'new' : signed(share, formatRate))

/** Movers of one metric: before, now, change and percent (the old `moverTable`). */
export function MoverTable({
  rows,
  dim,
  onRow,
  format,
}: MoverTableProps<Mover> & { format: (value: number) => string }) {
  return (
    <MoverFrame
      dim={dim}
      head={
        <tr>
          <th scope="col">{GROUP_LABELS[dim] ?? dim}</th>
          <th scope="col" className="num">
            Before
          </th>
          <th scope="col" className="num">
            Now
          </th>
          <th scope="col" className="num">
            Change
          </th>
          <th scope="col" className="num">
            Percent
          </th>
        </tr>
      }
    >
      {rows.map((row) => (
        <tr key={row.key} className="click" onClick={() => onRow(row.key)}>
          <KeyCell value={row.key} />
          <td className="num">{format(row.previous)}</td>
          <td className="num">{format(row.current)}</td>
          <td className="num mover-change">{signed(row.change, format)}</td>
          <td className="num">{percentText(row.changeShare)}</td>
        </tr>
      ))}
    </MoverFrame>
  )
}

/** Movers of the four token parts: one change column per part, each with the new amount and the percent (the old `partMoverTable`). */
export function PartMoverTable({ rows, dim, onRow }: MoverTableProps<PartMover>) {
  return (
    <MoverFrame
      dim={dim}
      head={
        <tr>
          <th scope="col">{GROUP_LABELS[dim] ?? dim}</th>
          {TOKEN_PARTS.map((part) => (
            <th key={part.key} scope="col" className="num">
              <TermName term={part.key}>{part.text} change</TermName>
            </th>
          ))}
        </tr>
      }
    >
      {rows.map((row) => (
        <tr key={row.key} className="click" onClick={() => onRow(row.key)}>
          <KeyCell value={row.key} />
          {TOKEN_PARTS.map((part) => {
            const change = row.change[part.key]
            const before = row.previous[part.key]
            const percent = before ? `, ${signed(change / before, formatRate)}` : change ? ', new' : ''
            return (
              <td key={part.key} className="num">
                <span className="mover-change">{signed(change, formatCompact)}</span>
                <span className="mover-sub">
                  now {formatCompact(row.current[part.key])}
                  {percent}
                </span>
              </td>
            )
          })}
        </tr>
      ))}
    </MoverFrame>
  )
}
