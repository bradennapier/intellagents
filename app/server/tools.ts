/** @packageDocumentation Ask, MCP, and Code Mode share the same read tools and SQL checks. */
import { randomUUID } from 'node:crypto'
import { describeDataInputSchema } from '../shared/code-mode-trace'
import { toolDefinition, type AnyServerTool } from '@tanstack/ai'
import { z } from 'zod'
import { executeSqlDefinition, queryInputSchema, saveNoteDefinition, tagItemsDefinition } from '../shared/ask-tools'
import { ApprovalMode, ToolAccess, type ChatSettings } from '../shared/chat-settings'
import {
  LinkView,
  linkOutputSchema,
  runQueryOutputSchema,
  SqlKind,
  tagCountSchema,
  ToolName,
  type RunQueryOutput,
} from '../shared/contract'
import { validateChartColumns } from './charts'
import { createAnalyticsCodeMode } from './code-mode'
import { MACHINE_ACTOR } from './dashboards'
import { createDashboardTools } from './dashboards-tools'
import { AiTable, Limits, TagSource } from './constants'
import { RequestError } from './errors'
import { linkInputSchema, resolvedLinkTo } from './links'
import { readQuery } from './read-query'
import { describeSchema } from './schema'
import { classify } from './sql-guard'
import { AiStore, nextTimestamp } from './store'
import { normalizeTag } from './tags'
import { createSchemaContext, queryRowsMiddleware } from './tool-context'

/**
 * Settings for every `execute_sql` statement. The SQL guard classifies the formatter's output, which drops INSERT data,
 * so VALUES must hold only literals: no expressions, subqueries or function calls reach the server through them.
 */
const agentWriteSettings = {
  input_format_values_interpret_expressions: '0',
  input_format_values_deduce_templates_of_expressions: '0',
} as const satisfies Record<string, string>

/**
 * Only these tools can run over MCP or inside a Code Mode program.
 * - `account` is the account of the chat. With none (MCP), `link_to` never shows the title of a private Ask thread.
 */
export function createReadTools(store: AiStore, account?: string) {
  const reader = store.telemetryReader
  return {
    [ToolName.DescribeData]: toolDefinition({
      name: ToolName.DescribeData,
      description: 'Inspect live column names, types, and comments. Specify a database and table to inspect one table.',
      inputSchema: describeDataInputSchema,
      outputSchema: z.object({ columns: z.array(z.record(z.string(), z.unknown())), notes: z.string() }),
    }).server(({ database, table }, ctx) => describeSchema(reader, database, table, ctx?.abortSignal)),
    [ToolName.RunQuery]: toolDefinition({
      name: ToolName.RunQuery,
      description:
        'Run read-only SQL. Return its table and an optional chart. Every chart field must be a result column.',
      inputSchema: queryInputSchema,
      outputSchema: runQueryOutputSchema,
    }).server(async ({ sql, title, chart }, ctx): Promise<RunQueryOutput> => {
      const result = await readQuery(store, sql, ctx?.abortSignal)
      const validated = chart === undefined ? undefined : validateChartColumns(chart, result.columns)
      return {
        title,
        sql,
        columns: result.columns,
        rows: result.rows.slice(0, Limits.UiRows),
        rowCount: Math.min(result.rowCount, Limits.QueryRows),
        elapsedMs: result.elapsedMs,
        ...(validated === undefined ? {} : { chart: validated }),
      }
    }),
    [ToolName.ListTags]: toolDefinition({
      name: ToolName.ListTags,
      description:
        'List saved tags and their session and part counts. Call this before tag_items to reuse a tag that fits.',
      inputSchema: z.object({}),
      outputSchema: z.array(tagCountSchema),
    }).server((_input, ctx) => store.listTags(ctx?.abortSignal)),
    [ToolName.LinkTo]: toolDefinition({
      name: ToolName.LinkTo,
      description:
        'Build an explorer link with its destination title. Session and Ask links read the stored title. Copy its markdown into the answer.',
      inputSchema: linkInputSchema,
      outputSchema: linkOutputSchema,
    }).server((input, ctx) =>
      resolvedLinkTo(input, input.view === LinkView.Ask ? store.clients.reader : reader, ctx?.abortSignal, account),
    ),
  }
}

/**
 * The tools of one Ask turn.
 * - `owner` and `ownerName`: the signed-in account. A machine request (the eval harness) has none: its dashboard changes record {@link MACHINE_ACTOR}.
 */
export function createTools(
  store: AiStore,
  context: {
    threadId: string
    model: string
    settings?: ChatSettings | undefined
    owner?: string | undefined
    ownerName?: string | undefined
  },
) {
  const { settings } = context
  const middleware = [queryRowsMiddleware]
  const tools: AnyServerTool[] = []
  const systemPrompts: string[] = []
  if (settings?.toolAccess === ToolAccess.None) return { tools, middleware, systemPrompts }
  const readTools = Object.values(createReadTools(store, context.owner))
  const schema = createSchemaContext(store.telemetryReader)
  middleware.push(schema.middleware)
  if (settings?.codeMode) {
    const mode = createAnalyticsCodeMode(readTools)
    tools.push(...mode.tools)
    systemPrompts.push(mode.systemPrompt)
  } else {
    tools.push(...readTools)
    systemPrompts.push(
      'Use describe_data for exact column types. Use run_query to read data and show tables or charts.',
    )
  }
  const approveAllWrites = settings?.approvalMode === ApprovalMode.AllWrites
  const dashboards = createDashboardTools(store, {
    owner: context.owner ?? MACHINE_ACTOR.id,
    ownerName: context.owner ? (context.ownerName ?? '') : MACHINE_ACTOR.name,
    threadId: context.threadId,
    approveAllWrites,
  })
  tools.push(...dashboards.reads)
  if (settings?.toolAccess === ToolAccess.ReadOnly) return { tools, middleware, systemPrompts }
  const { agent, reader } = store.clients
  const queryAndStateShareDatabase = reader === store.telemetryReader
  async function runWrite(sql: string, allowDestructive: boolean, signal?: AbortSignal) {
    const { kind, reason } = await classify(sql, reader, signal)
    if (kind === SqlKind.Refused) return { sql, kind, ok: false, message: reason }
    if (kind === SqlKind.Read) return { sql, kind, ok: false, message: `${reason} Use run_query for a read query.` }
    if (kind === SqlKind.Destructive && !allowDestructive) {
      return { sql, kind, ok: false, message: 'This change needs approval. Ask the user with execute_sql.' }
    }
    await agent.command(sql, { settings: agentWriteSettings, signal })
    schema.refresh()
    return { sql, kind, ok: true, message: `The SQL statement completed. ${reason}` }
  }
  const executeSql = executeSqlDefinition.server(({ sql }, ctx) => runWrite(sql, true, ctx?.abortSignal))
  if (queryAndStateShareDatabase && !approveAllWrites) {
    tools.push(
      toolDefinition({
        name: ToolName.ExecuteAdditiveSql,
        description:
          'Create a database, create a named table or view, insert rows, or add or comment columns. Changes to ai tables need execute_sql.',
        inputSchema: executeSqlDefinition.inputSchema,
        outputSchema: executeSqlDefinition.outputSchema,
      }).server(({ sql }, ctx) => runWrite(sql, false, ctx?.abortSignal)),
    )
    systemPrompts.push(
      'Use execute_additive_sql for permitted additions. Use execute_sql to request approval for every other database change.',
    )
  }
  const saveNote = saveNoteDefinition.server(async (input) => {
    const { kind, title, body, session_id, part_uid } = saveNoteDefinition.inputSchema.parse(input)
    const noteId = randomUUID()
    const now = nextTimestamp()
    await agent.insert(AiTable.Notes, [
      {
        note_id: noteId,
        kind,
        title,
        body,
        session_id: session_id ?? '',
        part_uid: part_uid ?? '',
        thread_id: context.threadId,
        model: context.model,
        deleted: 0,
        created_at: now,
        updated_at: now,
      },
    ])
    return { noteId, title, message: 'The note was saved.' }
  })
  const tagItems = tagItemsDefinition.server(async ({ tags, session_ids, part_uids }) => {
    if (part_uids && session_ids.length !== 1 && session_ids.length !== part_uids.length)
      throw new RequestError('Provide one session id for all parts, or one session id per part.')
    const normalized = [...new Set(tags.map(normalizeTag))]
    const targets = part_uids
      ? part_uids.map((partUid, index) => ({
          sessionId: session_ids.length === 1 ? session_ids[0] : session_ids[index],
          partUid,
        }))
      : session_ids.map((sessionId) => ({ sessionId, partUid: '' }))
    const now = nextTimestamp()
    const links = new Map<
      string,
      {
        tag: string
        session_id: string
        part_uid: string
        source: string
        thread_id: string
        deleted: number
        created_at: string
        updated_at: string
      }
    >()
    for (const tag of normalized)
      for (const target of targets) {
        if (!target.sessionId) throw new RequestError('Each tagged part needs a session id.')
        const row = {
          tag,
          session_id: target.sessionId,
          part_uid: target.partUid,
          source: TagSource.Agent,
          thread_id: context.threadId,
          deleted: 0,
          created_at: now,
          updated_at: now,
        }
        links.set(JSON.stringify([row.session_id, row.part_uid, tag]), row)
      }
    await agent.insert(AiTable.TagLinks, [...links.values()])
    return { tags: normalized, linkCount: links.size, message: 'The tags were saved.' }
  })
  /** The agent's own records (tags and notes) need approval only in the all-writes mode, by design. A change of another account's shared dashboard always asks (`dashboards-tools.ts`). */
  if (queryAndStateShareDatabase) tools.push(executeSql)
  tools.push({ ...tagItems, needsApproval: approveAllWrites }, { ...saveNote, needsApproval: approveAllWrites })
  tools.push(...dashboards.writes)
  return { tools, middleware, systemPrompts }
}
