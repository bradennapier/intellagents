/** @packageDocumentation The chat server and approval cards share these tool definitions. */
import { toolDefinition } from '@tanstack/ai/client'
import { z } from 'zod'
import { chartSpecSchema, executeSqlOutputSchema, NoteKind, ToolName } from './contract'

const sqlInputSchema = z.object({ sql: z.string().min(1), purpose: z.string().min(1) })
export const queryInputSchema = z.object({
  sql: z.string().min(1),
  title: z.string().min(1).max(200),
  chart: chartSpecSchema.optional(),
})
/** Title notes change the session title, so they need a session and a matching body. */
const saveNoteInputSchema = z
  .object({
    kind: z.enum([
      NoteKind.Summary,
      NoteKind.Answer,
      NoteKind.Finding,
      NoteKind.Headline,
      NoteKind.KeyPoints,
      NoteKind.Title,
    ]),
    title: z.string().min(1).max(200),
    body: z.string().min(1),
    session_id: z.string().optional(),
    part_uid: z.string().optional(),
  })
  .superRefine((note, ctx) => {
    if (note.kind !== NoteKind.Title) return
    if (note.title.trim().length === 0 || note.title.length > 80)
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: 'A session title must contain 1–80 characters that are not all spaces.',
      })
    if (!note.session_id?.trim())
      ctx.addIssue({ code: 'custom', path: ['session_id'], message: 'A session title needs a session_id.' })
    if (note.body !== note.title)
      ctx.addIssue({ code: 'custom', path: ['body'], message: 'For a session title, body must repeat title.' })
  })

export const executeSqlDefinition = toolDefinition({
  name: ToolName.ExecuteSql,
  description: 'Ask the user to approve a database change. Keep the original SQL text.',
  inputSchema: sqlInputSchema,
  outputSchema: executeSqlOutputSchema,
  needsApproval: true,
})
export const tagItemsDefinition = toolDefinition({
  name: ToolName.TagItems,
  description:
    'Tag sessions or content parts. Omit part_uids for whole sessions. For parts, use one session ID or one ID per part.',
  inputSchema: z.object({
    tags: z.array(z.string()).min(1),
    session_ids: z.array(z.string().min(1)).min(1),
    part_uids: z.array(z.string().min(1)).min(1).optional(),
  }),
  needsApproval: true,
})
export const saveNoteDefinition = toolDefinition({
  name: ToolName.SaveNote,
  description:
    'Save a new note. For a summary, use 3 to 8 bullets with one or two sentences each and no heading. For a session title, use 1–80 plain text characters, repeat title in body, and provide session_id. Use Markdown for other note bodies.',
  inputSchema: saveNoteInputSchema,
  needsApproval: true,
})
/**
 * Adds a panel to a dashboard, or with `panel_id` replaces that panel in place.
 * - A dashboard has no row of its own: it is the `dashboard` name on its panels. A new name makes a new dashboard.
 * - A replace keeps the id, the creation time and the thread of the panel. The table keeps only the newest row, so the server returns the old values in `previous`.
 */
export const savePanelDefinition = toolDefinition({
  name: ToolName.SavePanel,
  description:
    'Save a dashboard panel. With panel_id, replace that panel: its old query and chart are lost. Check the read query and the chart fields before you save.',
  inputSchema: queryInputSchema.extend({
    dashboard: z.string().min(1).max(200),
    chart: chartSpecSchema,
    panel_id: z.string().min(1).optional(),
  }),
  needsApproval: true,
})
/**
 * Removes one panel. `title` must be the exact title of that panel.
 * - The title is a guard against a wrong id, and it gives the approval card a name to show.
 */
export const removePanelDefinition = toolDefinition({
  name: ToolName.RemovePanel,
  description: 'Remove one dashboard panel. Give its panel_id and its exact title.',
  inputSchema: z.object({ panel_id: z.string().min(1), title: z.string().min(1) }),
  needsApproval: true,
})
