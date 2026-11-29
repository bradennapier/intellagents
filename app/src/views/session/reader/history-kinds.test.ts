import { describe, expect, it } from 'vitest'
import { EventLook } from './event-look'
import { EmptyPromptView, emptyPromptView, NoteKind, noteLabelOf, noteLookOf } from './history-kinds'
import { groupMessageMedia } from './media/media-model'
import {
  PartRole,
  PartType,
  QueuedOrigin,
  queuedOriginOf,
  type TranscriptRow,
  transcriptRowSchema,
} from './transcript-model'

const row = (n: number, patch: Partial<Record<keyof TranscriptRow, unknown>> = {}): TranscriptRow =>
  transcriptRowSchema.parse({
    n,
    role: PartRole.User,
    part_type: PartType.Text,
    part_uid: `m1:${n}`,
    ts: '2026-11-20T10:00:00.000Z',
    ...patch,
  })

describe('note kinds', () => {
  it('gives each kind a label, and a readable label to a kind that it does not know', () => {
    for (const kind of Object.values(NoteKind)) expect(noteLabelOf(kind)).not.toMatch(/_/)
    expect(noteLabelOf(NoteKind.EditedTextFile)).toBe('Edited file')
    expect(noteLabelOf('a_later_kind')).toBe('A later kind')
    expect(noteLabelOf('')).toBe('History note')
  })

  it('keeps the compaction and command tints', () => {
    expect(noteLookOf(NoteKind.Compacted)).toBe(EventLook.Compaction)
    expect(noteLookOf(NoteKind.LocalCommand)).toBe(EventLook.Command)
    expect(noteLookOf(NoteKind.ApiError)).toBe(EventLook.System)
  })
})

describe('queued origins', () => {
  it('reads the origin of a mid-turn message part', () => {
    expect(queuedOriginOf(row(1, { tool_input: 'queued:human' }))).toBe(QueuedOrigin.Human)
    expect(queuedOriginOf(row(1, { tool_input: 'queued:task-notification' }))).toBe(QueuedOrigin.TaskNotification)
    expect(queuedOriginOf(row(1, { tool_input: 'queued:coordinator', role: PartRole.Agent }))).toBe(
      QueuedOrigin.Coordinator,
    )
    expect(queuedOriginOf(row(1, { tool_input: 'queued:peer', role: PartRole.Agent }))).toBe(QueuedOrigin.Peer)
    expect(queuedOriginOf(row(1, { tool_input: 'queued:a-later-kind' }))).toBe('a-later-kind')
    expect(queuedOriginOf(row(1))).toBeNull()
    expect(queuedOriginOf(row(1, { part_type: PartType.ToolCall, tool_input: 'queued:human' }))).toBeNull()
  })
})

describe('emptyPromptView', () => {
  it('shows the images of [empty text, image] in the prompt card', () => {
    const rows = [row(1), row(2, { part_type: PartType.Image, part_uid: 'm1:2' })]
    expect(emptyPromptView(rows[0]!, groupMessageMedia(rows))).toBe(EmptyPromptView.Card)
  })

  it('skips the empty part of [image, empty text], whose image shows at the image part', () => {
    const rows = [row(1, { part_type: PartType.Image }), row(2)]
    expect(emptyPromptView(rows[1]!, groupMessageMedia(rows))).toBe(EmptyPromptView.Skip)
  })

  it('leaves an empty part with no image and every part with text as they are', () => {
    const lone = [row(1)]
    expect(emptyPromptView(lone[0]!, groupMessageMedia(lone))).toBeNull()
    const texted = [row(1, { text: 'Look.', text_chars: 5 }), row(2, { part_type: PartType.Image })]
    expect(emptyPromptView(texted[0]!, groupMessageMedia(texted))).toBeNull()
    const reply = [row(1, { role: PartRole.Assistant }), row(2, { part_type: PartType.Image })]
    expect(emptyPromptView(reply[0]!, groupMessageMedia(reply))).toBeNull()
  })
})
