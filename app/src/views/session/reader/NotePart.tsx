import { ChevronRightIcon } from 'lucide-react'
import { oneLine } from '../../../data/format'
import { PartTime, useReader } from './context'
import { noteLabelOf, noteLookOf } from './history-kinds'
import type { TranscriptRow } from './transcript-model'
import { FullTextButton, fullTextLoader, PartField, useFullText, useLoadForFind } from './widgets'
import './history.css'

/**
 * A history note (part type `note`, docs/specs/app-shots): a closed card with its label, its line type, a one-line preview and its text.
 * - A `<details>`, so browser find opens it. The kind is visible text, so a find match on it is on screen.
 * - The preview has the class `injected-preview`, which find skips (`find.ts`), so a match in the text counts once.
 * - An error note (`is_error`, for example an API error) gets the error tint (`history.css`).
 */
export function NotePart({ row }: { row: TranscriptRow }) {
  const { nodeId } = useReader()
  const [text, setFull] = useFullText(row.text)
  const source = {
    chars: row.text_chars,
    shown: text,
    nodeId,
    uid: row.part_uid,
    field: PartField.Text,
    onFull: setFull,
  }
  useLoadForFind(row.part_uid, fullTextLoader(source))
  const kind = row.tool_input
  const look = noteLookOf(kind)
  return (
    <div className="injected note-part" data-kind={look.kind} data-tone={row.is_error ? 'error' : undefined}>
      <details className="disclose injected-details">
        <summary className="injected-head">
          <ChevronRightIcon aria-hidden className="injected-chevron" />
          <look.icon aria-hidden className="row-icon" />
          <span className="injected-label">{noteLabelOf(kind)}</span>
          <span className="injected-detail mono">{kind}</span>
          {text ? <span className="injected-preview">{oneLine(text, 160)}</span> : null}
        </summary>
        <div className="injected-body">
          {text ? <p className="plain">{text}</p> : <p className="t-muted">This line has no text.</p>}
          <FullTextButton {...source} />
        </div>
      </details>
      <PartTime row={row} className="injected-time" />
    </div>
  )
}
