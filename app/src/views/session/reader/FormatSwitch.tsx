/**
 * @packageDocumentation
 * The Formatted and Raw switch of a transcript card, and the reader-wide default view.
 * - Formatted: Markdown through Streamdown, code with Shiki colors, JSON indented.
 * - Raw: the text as recorded, in a code well with a copy action.
 * <agent>Each card keeps its own choice (`useTextView`). The reader bar button changes the default of every card that has no choice of its own. The default is a per-viewer convenience in `localStorage`, so it is never needed for correct rendering.</agent>
 */
import { FileCodeIcon } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import './format-switch.css'

/** How a card shows a text that has a formatted form. */
export const TextView = {
  /** Markdown through Streamdown, code with Shiki colors, JSON indented. The default. */
  Formatted: 'formatted',
  /** The text as recorded, with no formatting. */
  Raw: 'raw',
} as const
export type TextView = (typeof TextView)[keyof typeof TextView]

/** The button labels, in order. */
const VIEWS: readonly (readonly [TextView, string])[] = [
  [TextView.Formatted, 'Formatted'],
  [TextView.Raw, 'Raw'],
]

/** The `localStorage` key of the reader-wide default. */
const STORAGE_KEY = 'idb.reader.text-view'

function readStored(): TextView {
  try {
    return localStorage.getItem(STORAGE_KEY) === TextView.Raw ? TextView.Raw : TextView.Formatted
  } catch {
    return TextView.Formatted
  }
}

let readerView: TextView = typeof window === 'undefined' ? TextView.Formatted : readStored()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Sets the default view of every card that has no choice of its own. */
export function setReaderTextView(view: TextView): void {
  readerView = view
  try {
    localStorage.setItem(STORAGE_KEY, view)
  } catch {
    /** A blocked storage keeps the choice for this page only. */
  }
  for (const listener of listeners) listener()
}

/** The reader-wide default view. */
export function useReaderTextView(): TextView {
  return useSyncExternalStore(
    subscribe,
    () => readerView,
    () => TextView.Formatted,
  )
}

/** The view of one card: the reader default until the user picks a view on this card. */
export function useTextView(): [TextView, (view: TextView) => void] {
  const fallback = useReaderTextView()
  const [own, setOwn] = useState<TextView | null>(null)
  return [own ?? fallback, setOwn]
}

/**
 * A small segmented switch: "Formatted" and "Raw" (modern-web-guidance `toolbar`).
 * - Two `aria-pressed` buttons. Exactly one is pressed. The labels never change.
 * - `focusgroup` gives the pair one tab stop, and the arrow keys move between the two buttons.
 * - `subject` ends the accessible name of the group: "Show the output as".
 */
export function FormatSwitch({
  view,
  onChange,
  subject = 'the text',
}: {
  view: TextView
  onChange: (view: TextView) => void
  subject?: string
}) {
  return (
    <div
      role="toolbar"
      className="format-switch"
      aria-label={`Show ${subject} as`}
      {...({ focusgroup: 'toolbar wrap' } as object)}
    >
      {VIEWS.map(([value, label]) => (
        <button key={value} type="button" aria-pressed={view === value} onClick={() => onChange(value)}>
          {label}
        </button>
      ))}
    </div>
  )
}

/** The reader bar button that switches the default of every card between Formatted and Raw. */
export function ReaderTextViewToggle() {
  const view = useReaderTextView()
  const raw = view === TextView.Raw
  return (
    <button
      type="button"
      className="icon-button text-view-toggle"
      aria-pressed={raw}
      aria-label="Show the recorded text in every card"
      title="Show the recorded text in every card"
      onClick={() => setReaderTextView(raw ? TextView.Formatted : TextView.Raw)}
    >
      <FileCodeIcon aria-hidden />
    </button>
  )
}
