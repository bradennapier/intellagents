/**
 * The value of an empty property cell (spec v05 section 3): an em dash in `--fg-subtle` (`.results-empty`, results.css), with the accessible name "None".
 * - Not the word "None": a row with five of them is noise.
 */
export function EmptyValue() {
  return (
    <span className="results-empty">
      <span aria-hidden="true">—</span>
      <span className="visually-hidden">None</span>
    </span>
  )
}
