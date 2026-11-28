import './result.css'
import { Fragment } from 'react'
import { type SnippetPiece, snippetPieces } from './search-model'
import { LinearTicketReference } from '../../shell/linear/LinearTicket'

/**
 * Text with every match of `needle` in a `<mark>`. React escapes each piece, so transcript text never parses as HTML (Trusted Types safe).
 * - `split` picks the matches: every occurrence by default (the Search page), word starts only in the palette (`wordStartPieces`).
 * <agent>Shared by the Search page and the ⌘K palette (`shell/command/CommandPalette.tsx`). The look lives in `./result.css`.</agent>
 */
export function MarkedText({
  value,
  needle,
  split = snippetPieces,
}: {
  value: string
  needle: string
  split?: (text: string, needle: string) => SnippetPiece[]
}) {
  return (
    <>
      {split(value, needle).map((piece, index) =>
        piece.match ? <mark key={index}>{piece.text}</mark> : <Fragment key={index}>{piece.text}</Fragment>,
      )}
    </>
  )
}

interface ResultFactsProps {
  facts: readonly string[]
  /** Marks matches in the facts too (the palette's session results match on branch and ticket). */
  needle?: string
  /** The last fact, as a `<time>`: `value` is the database time, `text` its display form. */
  time?: { value: string; text: string }
  /** A palette keeps the input focused. Its ticket links close the palette and stay outside the Tab order. */
  onTicketPick?: () => void
}

/** The facts line under a result title: plain values, separated by a dot that screen readers skip. Empty values drop out. */
export function ResultFacts({ facts, needle = '', time, onTicketPick }: ResultFactsProps) {
  return (
    <ul className="result-facts">
      {facts.filter(Boolean).map((fact, index) => {
        const ticket = /^([A-Z]{2,10}-[1-9]\d{0,9})(\s+\+\d+)?$/i.exec(fact)
        const identifier = ticket?.[1]
        return (
          <li key={index}>
            {identifier ? (
              <>
                <LinearTicketReference
                  identifier={identifier.toUpperCase()}
                  {...(onTicketPick
                    ? {
                        tabIndex: -1,
                        onClick: (event) => {
                          event.stopPropagation()
                          onTicketPick()
                        },
                      }
                    : {})}
                >
                  <MarkedText value={identifier} needle={needle} />
                </LinearTicketReference>
                {ticket?.[2]}
              </>
            ) : (
              <MarkedText value={fact} needle={needle} />
            )}
          </li>
        )
      })}
      {time?.text ? (
        <li>
          <time dateTime={time.value}>{time.text}</time>
        </li>
      ) : null}
    </ul>
  )
}
