import { describe, expect, it } from 'vitest'
import { type Note, NoteKind } from '../../shared/contract'
import { newestSummary } from './notes'

const note = (noteId: string, kind: NoteKind, createdAt: string): Note => ({
  noteId,
  kind,
  sessionId: 's1',
  partUid: '',
  threadId: 't1',
  title: noteId,
  body: `- ${noteId}`,
  model: 'm',
  createdAt,
})

describe('newestSummary', () => {
  it('picks the newest summary, whatever the order', () => {
    const notes = [
      note('old', NoteKind.Summary, '2026-11-14 09:00:00'),
      note('title', NoteKind.Title, '2026-11-16 12:00:00'),
      note('new', NoteKind.Summary, '2026-11-15 08:30:00'),
    ]
    expect(newestSummary(notes)?.noteId).toBe('new')
  })

  it('ignores the other note kinds', () => {
    expect(
      newestSummary([
        note('a', NoteKind.Finding, '2026-11-16 12:00:00'),
        note('b', NoteKind.KeyPoints, '2026-11-16 12:00:00'),
      ]),
    ).toBeNull()
    expect(newestSummary([])).toBeNull()
  })
})
