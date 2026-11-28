/**
 * Read Ask transcripts saved by either chat runtime. ClickHouse keeps the original rows until the next reply.
 * @packageDocumentation
 */
import {
  hashSchemaInput,
  INTERRUPT_BINDING_VERSION,
  normalizeApprovalSchema,
  withInterruptBinding,
  type Interrupt,
  type ToolCallPart,
  type UIMessage,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { executeSqlDefinition } from './ask-tools'

type MessagePart = UIMessage['parts'][number]
type ToolResult = Extract<MessagePart, { type: 'tool-result' }>
const partSchema = z.looseObject({ type: z.string() })
type RawPart = z.infer<typeof partSchema>
const idSchema = z.string().min(1)
const metadataSchema = z.record(z.string(), z.unknown())
const messageSchema = z.object({
  id: idSchema,
  role: z.enum(['user', 'assistant', 'system', 'activity']),
  parts: z.array(partSchema),
  name: z.string().optional(),
  metadata: metadataSchema.optional(),
  createdAt: z.coerce.date().optional(),
})
const legacyToolSchema = z.object({
  type: z.string(),
  toolName: z.string().optional(),
  toolCallId: idSchema,
  state: z.enum([
    'input-streaming',
    'input-available',
    'approval-requested',
    'approval-responded',
    'output-available',
    'output-error',
    'output-denied',
  ]),
  input: z.unknown().optional(),
  rawInput: z.unknown().optional(),
  output: z.unknown().optional(),
  errorText: z.string().optional(),
  callProviderMetadata: metadataSchema.optional(),
  resultProviderMetadata: metadataSchema.optional(),
  approval: z.object({ id: idSchema, approved: z.boolean().optional(), reason: z.string().optional() }).optional(),
})
const resumeSchema = z.object({
  runId: idSchema,
  pending: z
    .array(z.custom<Interrupt>((value) => z.object({ id: idSchema, reason: z.string() }).safeParse(value).success))
    .nonempty(),
})

/** Only the last saved message can own the thread's current approval. */
export function pendingThreadInterrupts(messages: readonly UIMessage[]) {
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return undefined
  const resume = resumeSchema.safeParse(last.metadata?.askResume)
  return resume.success ? resume.data : undefined
}

/** The old server paused only execute_sql. TanStack uses the tool call ID to resume that exact call. */
function legacySqlInterrupt(runId: string, call: ToolCallPart): Interrupt {
  const id = `approval_${call.id}`
  const definition = executeSqlDefinition
  const schema = normalizeApprovalSchema(definition.approvalSchema, definition.inputSchema)
  return withInterruptBinding(
    {
      id,
      reason: 'tool_call',
      message: 'Review the SQL statement before it runs.',
      toolCallId: call.id,
      metadata: { kind: 'approval', toolName: call.name, input: call.input },
      responseSchema: schema.responseSchema,
    },
    {
      v: INTERRUPT_BINDING_VERSION,
      kind: 'tool-approval',
      interruptId: id,
      interruptedRunId: runId,
      generation: 0,
      toolName: call.name,
      toolCallId: call.id,
      originalArgs: call.input,
      inputSchemaHash: hashSchemaInput(definition.inputSchema),
      approvalSchemaHash: schema.approvalSchemaHash,
      responseSchemaHash: schema.responseSchemaHash,
    },
  )
}

function legacyTool(raw: RawPart): { call: ToolCallPart; result?: ToolResult } {
  const part = legacyToolSchema.parse(raw)
  const id = part.toolCallId
  const input = part.input ?? part.rawInput
  const approval = part.approval
  // An interrupted stream can end mid-JSON. Send the parsed fields and keep the unfinished text with the call.
  const argumentsText = JSON.stringify(part.state === 'input-streaming' ? (part.input ?? {}) : input) ?? '{}'
  const metadata =
    part.state === 'input-streaming' && typeof part.rawInput === 'string'
      ? { ...part.callProviderMetadata, partialArguments: part.rawInput }
      : part.callProviderMetadata
  const call: ToolCallPart = {
    type: 'tool-call',
    id,
    name: part.type === 'dynamic-tool' ? idSchema.parse(part.toolName) : part.type.slice(5),
    arguments: argumentsText,
    ...(input !== undefined && { input }),
    state: 'error',
    ...(metadata && { metadata }),
    ...(approval && {
      approval: {
        id: part.state === 'approval-requested' ? `approval_${id}` : approval.id,
        needsApproval: true,
        ...(approval.approved !== undefined && { approved: approval.approved }),
      },
    }),
  }
  const resultFields = {
    type: 'tool-result',
    toolCallId: id,
    ...(part.resultProviderMetadata && { metadata: part.resultProviderMetadata }),
  } as const
  if (part.state === 'approval-requested') return { call: { ...call, state: 'approval-requested' } }
  if (part.state === 'output-available') {
    call.state = 'complete'
    call.output = part.output
    const content = typeof part.output === 'string' ? part.output : (JSON.stringify(part.output) ?? '')
    return { call, result: { ...resultFields, state: 'complete', content } }
  }
  // A saved decision has no execution receipt. Replaying it could repeat a write.
  const denied = part.state === 'output-denied' || approval?.approved === false
  const error = denied
    ? approval?.reason || 'The user declined this action.'
    : part.errorText || 'The tool did not save a result. Check its status before you try again.'
  call.output = { error }
  return {
    call,
    result: { ...resultFields, content: error, error, state: 'error', ...(denied && { outcome: 'denied' }) },
  }
}

// These are server-authored messages. Validate the fields Ask uses and keep the SDK's optional fields intact.
const nativeTypes = z.enum([
  'text',
  'thinking',
  'tool-call',
  'tool-result',
  'activity',
  'structured-output',
  'subagent',
  'ui-resource',
  'image',
  'video',
  'audio',
  'document',
])
const nativePartSchema = z.custom<MessagePart>((value) => {
  const part = partSchema.safeParse(value).data
  if (!part || !nativeTypes.safeParse(part.type).success) return false
  if (part.type === 'text' || part.type === 'thinking') return typeof part.content === 'string'
  if (part.type === 'tool-call')
    return (
      typeof part.id === 'string' &&
      typeof part.name === 'string' &&
      typeof part.arguments === 'string' &&
      typeof part.state === 'string'
    )
  if (part.type === 'tool-result')
    return typeof part.toolCallId === 'string' && (typeof part.content === 'string' || Array.isArray(part.content))
  return true
}, 'This part of the saved message has an unknown format.')

function nativePart(raw: RawPart): MessagePart {
  const part = nativePartSchema.parse(raw)
  if (part.type === 'tool-result' && part.createdAt !== undefined)
    return { ...part, createdAt: z.coerce.date().parse(part.createdAt) }
  return part
}

const reasoningMetadata = z.object({
  anthropic: z.object({ signature: z.string().optional(), redactedData: z.string().optional() }).optional(),
})
function legacyThinking(raw: RawPart): MessagePart {
  const anthropic = reasoningMetadata.safeParse(raw.providerMetadata).data?.anthropic
  return {
    type: 'thinking',
    content: z.string().parse(raw.text),
    ...(typeof raw.id === 'string' && { stepId: raw.id }),
    ...(anthropic?.signature && { signature: anthropic.signature }),
    ...(anthropic?.redactedData && { signature: anthropic.redactedData, redacted: true }),
  }
}

export function readStoredMessage(value: unknown): UIMessage {
  const message = messageSchema.parse(value)
  const parts: MessagePart[] = []
  const results: ToolResult[] = []
  const pending: Interrupt[] = []
  const runId = `legacy-${message.id}`
  for (const part of message.parts) {
    if (part.type === 'step-start') {
      // One model step may make several parallel calls. Its results must follow all the calls.
      parts.push(...results.splice(0))
    } else if (part.type === 'text' && typeof part.text === 'string' && part.content === undefined) {
      parts.push({ type: 'text', content: part.text })
    } else if (part.type === 'custom' || part.type.startsWith('source-') || part.type.startsWith('data-')) {
      // Provider events such as anthropic.message_start contain usage and model metadata. Keep them outside model input.
      parts.push({
        type: 'activity',
        activityType: typeof part.kind === 'string' ? part.kind : part.type,
        content: part,
      })
    } else if (part.type === 'reasoning') {
      parts.push(legacyThinking(part))
    } else if (
      part.type === 'dynamic-tool' ||
      (part.type.startsWith('tool-') && part.type !== 'tool-call' && part.type !== 'tool-result')
    ) {
      const { call, result } = legacyTool(part)
      parts.push(call)
      if (result) results.push(result)
      if (call.state === 'approval-requested' && call.name === executeSqlDefinition.name)
        pending.push(legacySqlInterrupt(runId, call))
    } else {
      parts.push(nativePart(part))
    }
  }
  parts.push(...results)
  const metadata = pending.length ? { ...message.metadata, askResume: { runId, pending } } : message.metadata
  return {
    id: message.id,
    role: message.role,
    parts,
    ...(metadata && { metadata }),
    ...(message.createdAt && { createdAt: message.createdAt }),
    ...(message.name !== undefined && { name: message.name }),
  }
}

/** Each row holds one display message. Its sequence number identifies its order in the active branch. */
export const storedMessageSchema = z.object({
  messageId: idSchema,
  seq: z.number().int().nonnegative(),
  message: z.unknown().transform(readStoredMessage),
})
export type StoredMessage = z.infer<typeof storedMessageSchema>
