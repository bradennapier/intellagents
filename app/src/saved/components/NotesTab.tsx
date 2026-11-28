import { TextMessagePartProvider } from '@assistant-ui/react'
import { Link } from '@tanstack/react-router'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Note, NoteKind } from '../../../shared/contract'
import { MarkdownText } from '../../ask/components/MarkdownText'
import { SessionLink } from '../../data/session-links'
import { parseTemporal } from '../../ask/tools/values'
import { modelLabel } from '../../gallery/format'
import { withAsk } from '../../shell/root-search'
import { type Loaded, LoadStatus } from '../useLoad'
import { EmptyState, FailedState, LoadingRows, SavedTime } from './States'

const KIND_LABEL: Record<NoteKind, string> = {
  [NoteKind.Summary]: 'Summary',
  [NoteKind.Answer]: 'Answer',
  [NoteKind.Finding]: 'Finding',
  [NoteKind.Headline]: 'Headline',
  [NoteKind.KeyPoints]: 'Key points',
  [NoteKind.Title]: 'Title',
}

const linkClass =
  'text-foreground underline decoration-muted-foreground/50 underline-offset-3 hover:decoration-foreground'

/**
 * One saved note: a meta row, then the body cut to 3 lines (`.saved-note-body` in `saved.css`) with "Show more" when it is longer.
 * <agent>{@link MarkdownText} reads its text from an assistant-ui part, so {@link TextMessagePartProvider} gives it the note body outside a chat.</agent>
 */
function NoteRow({ note }: { note: Note }) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || open) return
    const measure = () => setOverflows(body.scrollHeight > body.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [open])

  return (
    <article className="flex flex-col gap-1 border-b py-3 last:border-b-0">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h3 className="min-w-0 text-lg font-semibold text-pretty">{note.title}</h3>
        <span className="saved-note-meta flex flex-1 flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground">
          <span>{KIND_LABEL[note.kind]}</span>
          {note.sessionId ? (
            <SessionLink
              sessionId={note.sessionId}
              search={note.partUid ? { part: note.partUid } : undefined}
              className={linkClass}
            />
          ) : null}
          <span title={note.model}>{modelLabel(note.model)}</span>
          {note.threadId ? (
            <Link
              to="."
              search={(previous) => withAsk(previous, note.threadId ?? '') as never}
              resetScroll={false}
              className={linkClass}
            >
              Open the thread
            </Link>
          ) : null}
        </span>
        <SavedTime value={note.createdAt} className="ms-auto text-sm text-muted-foreground tabular-nums" />
      </header>
      <div
        id={`note-${note.noteId}`}
        ref={bodyRef}
        className="saved-note-body leading-prose text-md wrap-break-word text-foreground"
        data-open={open ? '' : undefined}
      >
        <TextMessagePartProvider text={note.body}>
          <MarkdownText />
        </TextMessagePartProvider>
      </div>
      {overflows || open ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`note-${note.noteId}`}
          onClick={() => setOpen((value) => !value)}
          className={`saved-note-more self-start text-sm ${linkClass}`}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </article>
  )
}

const timeOf = (note: Note) => parseTemporal(note.createdAt)?.getTime() ?? 0

/** The Notes tab: every note from `save_note`, newest first, at the full content width. */
export function NotesTab({ notes, demo, onRetry }: { notes: Loaded<Note[]>; demo: boolean; onRetry: () => void }) {
  const sorted = useMemo(
    () => (notes.status === LoadStatus.Ready ? [...notes.data].sort((a, b) => timeOf(b) - timeOf(a)) : []),
    [notes],
  )
  if (notes.status === LoadStatus.Loading) return <LoadingRows label="Loading the notes." className="h-16" />
  if (notes.status === LoadStatus.Failed) return <FailedState what="notes" message={notes.error} onRetry={onRetry} />
  if (sorted.length === 0) {
    return (
      <EmptyState showDemoLink={!demo}>
        No notes. Ask saves summaries, answers and findings with the <code>save_note</code> tool.
      </EmptyState>
    )
  }
  return (
    <div className="flex flex-col">
      {sorted.map((note) => (
        <NoteRow key={note.noteId} note={note} />
      ))}
    </div>
  )
}
