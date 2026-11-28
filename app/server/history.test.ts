/** Checks the model input and approval controls of threads saved before the runtime change. @packageDocumentation */
import { convertMessagesToModelMessages } from '@tanstack/ai'
import { ChatClient, clientTools } from '@tanstack/ai-client'
import { describe, expect, it } from 'vitest'
import { executeSqlDefinition } from '../shared/ask-tools'
import { pendingThreadInterrupts, readStoredMessage, storedMessageSchema } from '../shared/history'

describe('historical Ask messages', () => {
  it('keeps tool calls in the same model step, including signed thinking, query output, and tool errors', () => {
    const output = { rows: [{ value: 42 }], columns: [{ name: 'value', type: 'UInt64' }] }
    const message = readStoredMessage({
      id: 'answer',
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        {
          type: 'custom',
          kind: 'anthropic.message_start',
          providerMetadata: { anthropic: { usage: { inputTokens: 12 } } },
        },
        {
          type: 'reasoning',
          text: 'Check the count.',
          providerMetadata: { anthropic: { signature: 'original-signature' } },
        },
        { type: 'tool-run_query', toolCallId: 'q', state: 'output-available', input: { sql: 'SELECT 42' }, output },
        {
          type: 'dynamic-tool',
          toolName: 'describe_data',
          toolCallId: 'd',
          state: 'output-error',
          input: {},
          errorText: 'Read timed out.',
        },
        { type: 'step-start' },
        { type: 'text', text: 'The query returned 42.' },
      ],
    })
    expect(message.parts.map((part) => part.type)).toEqual([
      'activity',
      'thinking',
      'tool-call',
      'tool-call',
      'tool-result',
      'tool-result',
      'text',
    ])
    expect(message.parts[0]).toMatchObject({
      type: 'activity',
      activityType: 'anthropic.message_start',
      content: { providerMetadata: { anthropic: { usage: { inputTokens: 12 } } } },
    })
    const model = convertMessagesToModelMessages([message])
    expect(model.map((part) => part.role)).toEqual(['assistant', 'tool', 'tool', 'assistant'])
    expect(model[0]?.toolCalls?.map((call) => call.id)).toEqual(['q', 'd'])
    expect(model[0]?.thinking).toEqual([{ content: 'Check the count.', signature: 'original-signature' }])
    expect(model[1]).toMatchObject({ content: JSON.stringify(output), toolCallId: 'q' })
    expect(model[2]).toMatchObject({ content: 'Read timed out.', error: 'Read timed out.', toolCallId: 'd' })
    expect(model[3]?.content).toBe('The query returned 42.')
    expect(readStoredMessage(JSON.parse(JSON.stringify(message)))).toEqual(message)
  })

  it('restores a pending SQL approval in the TanStack chat client', async () => {
    const input = { sql: 'DROP TABLE scratch.old', purpose: 'Remove the scratch table.' }
    const message = readStoredMessage({
      id: 'a',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_sql',
          toolCallId: 'drop',
          state: 'approval-requested',
          input,
          approval: { id: 'old-approval' },
        },
      ],
    })
    const saved = storedMessageSchema.parse(JSON.parse(JSON.stringify({ messageId: 'a', seq: 1, message })))
    const messages = [saved.message]
    const pending = pendingThreadInterrupts(messages)
    expect(pending?.pending).toHaveLength(1)
    const client = new ChatClient({
      threadId: 'thread-1',
      persistence: true,
      tools: clientTools(executeSqlDefinition.client()),
      connection: {
        async *connect() {
          throw new Error('Reading history must not start a chat run.')
        },
        async hydrate() {
          return { messages, interrupts: pending ?? null, activeRun: null }
        },
      },
    })
    try {
      client.attach()
      await expect.poll(() => client.getInterrupts().length).toBe(1)
      expect(client.getInterrupts()[0]).toMatchObject({
        kind: 'tool-approval',
        toolCallId: 'drop',
        id: 'approval_drop',
        canResolve: true,
      })
      expect(message.parts[0]).toMatchObject({
        type: 'tool-call',
        id: 'drop',
        input,
        arguments: JSON.stringify(input),
        approval: { id: 'approval_drop' },
      })
      expect(pendingThreadInterrupts([...messages, { id: 'u', role: 'user', parts: [] }])).toBeUndefined()
    } finally {
      client.dispose()
    }
  })

  it('preserves an approved call with a missing result without requesting execution again', () => {
    const message = readStoredMessage({
      id: 'a',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_sql',
          toolCallId: 'drop',
          state: 'approval-responded',
          input: { sql: 'DROP TABLE scratch.old' },
          approval: { id: 'old-approval', approved: true },
        },
      ],
    })
    expect(pendingThreadInterrupts([message])).toBeUndefined()
    expect(message.parts[0]).toMatchObject({ state: 'error', approval: { approved: true } })
    expect(convertMessagesToModelMessages([message])[1]).toMatchObject({
      role: 'tool',
      toolCallId: 'drop',
      error: expect.stringContaining('did not save a result'),
    })
  })

  it('keeps a previous denial terminal and retains the reason', () => {
    const message = readStoredMessage({
      id: 'a',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_sql',
          toolCallId: 'drop',
          state: 'output-denied',
          input: { sql: 'DROP TABLE scratch.old' },
          approval: { id: 'old-approval', approved: false, reason: 'Keep this table.' },
        },
      ],
    })
    expect(pendingThreadInterrupts([message])).toBeUndefined()
    expect(message.parts[1]).toMatchObject({
      type: 'tool-result',
      state: 'error',
      outcome: 'denied',
      error: 'Keep this table.',
    })
    expect(convertMessagesToModelMessages([message])[1]?.metadata).toMatchObject({
      tanstack: { toolResultOutcome: 'denied' },
    })
  })
})
