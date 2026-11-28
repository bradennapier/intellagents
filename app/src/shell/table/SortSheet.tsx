import './table.css'
import { ArrowDownUpIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { Sheet, SheetSize } from '../sheet/Sheet'

/** One choice in a group of the sort sheet. */
export interface SortChoice<V> {
  value: V
  /** The visible text of the row. */
  label: string
}

export interface SortSheetProps<K, D> {
  /** The sheet title and its accessible name, for example "Sort sessions". */
  title: string
  /** The text of the button that opens the sheet: the sort key and the direction now, for example "Sort: Last activity, newest first". */
  summary: string
  /** The class of the button. The page places it and hides it where its column headers sort. */
  buttonClassName: string
  keys: readonly SortChoice<K>[]
  activeKey: K
  /** The two directions, with labels for the active key ("Newest first", "A to Z"). */
  directions: readonly SortChoice<D>[]
  activeDirection: D
  /** A new key. The page picks its first direction, as a header click does. */
  onKey: (key: K) => void
  onDirection: (direction: D) => void
}

/**
 * The one sort sheet of a table in the list form on a phone (review c1): a button that opens a {@link Sheet} with a "Sort by" group and an "Order" group.
 * - Each group is a `<fieldset>` of radio rows with a visible `<legend>`. A choice applies at once, and the sheet stays open (a search param change does not close a sheet).
 * - Users: the Sessions page and the Saved tags tab. A page with its own sort sheet uses this one.
 */
export function SortSheet<K, D>({
  title,
  summary,
  buttonClassName,
  keys,
  activeKey,
  directions,
  activeDirection,
  onKey,
  onDirection,
}: SortSheetProps<K, D>) {
  const [open, setOpen] = useState(false)
  const name = useId()
  return (
    <>
      <button
        type="button"
        className={`text-button sort-sheet-button ${buttonClassName}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ArrowDownUpIcon aria-hidden />
        <span>{summary}</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title} size={SheetSize.Content}>
        <div className="sheet-pad">
          <fieldset className="sort-choices">
            <legend>Sort by</legend>
            {keys.map((choice) => (
              <label key={String(choice.value)} className="sort-choice">
                <input
                  type="radio"
                  name={`${name}-key`}
                  checked={choice.value === activeKey}
                  onChange={() => onKey(choice.value)}
                />
                <span>{choice.label}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="sort-choices">
            <legend>Order</legend>
            {directions.map((choice) => (
              <label key={String(choice.value)} className="sort-choice">
                <input
                  type="radio"
                  name={`${name}-order`}
                  checked={choice.value === activeDirection}
                  onChange={() => onDirection(choice.value)}
                />
                <span>{choice.label}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </Sheet>
    </>
  )
}
