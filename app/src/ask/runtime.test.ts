import { INTERRUPT_BINDING_VERSION, withInterruptBinding } from '@tanstack/ai/client'
import { ChatClient, clientTools, fetchServerSentEvents } from '@tanstack/ai-react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CHAT_SETTINGS } from '../../shared/chat-settings'
import { createAskConnection, respondToAskApproval, toDisplayMessage } from './runtime'

describe('Ask connection', () => {
  it('captures the page and preferences before thread creation', async () => {
    let sessionId = 'A'
    let chosenModel = 'first'
    let sent: unknown
    let create!: (thread: { remoteId: string }) => void
    let started!: () => void
    const creating = new Promise<void>((resolve) => {
      started = resolve
    })
    const transport = fetchServerSentEvents('/api/chat', {
      fetchClient: async (_url, init) => {
        sent = JSON.parse(String(init?.body))
        return new Response('data: {"type":"RUN_FINISHED","threadId":"stored","runId":"run"}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      },
    })
    const connection = createAskConnection(
      transport,
      () => {
        started()
        return new Promise((resolve) => {
          create = resolve
        })
      },
      () => ({ model: chosenModel, context: { sessionId }, settings: DEFAULT_CHAT_SETTINGS }),
    )
    const client = new ChatClient({ threadId: 'draft', connection })
    try {
      const send = client.sendMessage('Save a summary to this session.')
      await creating
      sessionId = 'B'
      chosenModel = 'second'
      create({ remoteId: 'stored' })
      await send
      expect(sent).toMatchObject({
        threadId: 'stored',
        tools: [],
        forwardedProps: { model: 'first', settings: DEFAULT_CHAT_SETTINGS, context: { sessionId: 'A' } },
      })
    } finally {
      client.dispose()
    }
  })

  it('combines the call and its recorded output into one chart card', () => {
    const output = { rows: [{ count: 7 }] }
    const display = toDisplayMessage({
      id: 'reply',
      role: 'assistant',
      parts: [
        { type: 'text', content: 'Count by day' },
        { type: 'tool-call', id: 'call', name: 'run_query', state: 'complete', arguments: '{}' },
        { type: 'tool-result', toolCallId: 'call', state: 'complete', content: JSON.stringify(output) },
      ],
    })
    expect(display.content).toEqual([
      { type: 'text', text: 'Count by day' },
      expect.objectContaining({ type: 'tool-call', toolName: 'run_query', result: output }),
    ])
  })
})

describe('Remote tool decisions', () => {
  it.each([true, false])('sends the decision %s from a restored connector approval', async (approved) => {
    const id = 'approval_call'
    const toolName = 'connector_linear_create_issue'
    const runId = 'run-before-reload'
    const pending = withInterruptBinding(
      { id, reason: 'tool_call', toolCallId: 'call' },
      {
        v: INTERRUPT_BINDING_VERSION,
        kind: 'tool-approval',
        interruptId: id,
        interruptedRunId: runId,
        generation: 0,
        toolName,
        toolCallId: 'call',
        originalArgs: { title: 'Example issue' },
        inputSchemaHash: 'input',
        approvalSchemaHash: 'approval',
        responseSchemaHash: 'response',
      },
    )
    let request: unknown
    const transport = fetchServerSentEvents('/api/chat', {
      fetchClient: async (_url, init) => {
        request = JSON.parse(String(init?.body))
        return new Response('data: {"type":"RUN_FINISHED","threadId":"stored","runId":"next"}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      },
    })
    const client = new ChatClient({
      threadId: 'stored',
      connection: transport,
      tools: clientTools(),
      initialResumeSnapshot: { resumeState: { threadId: 'stored', runId }, pendingInterrupts: [pending] },
    })
    try {
      const interrupts = client.getInterrupts()
      expect(interrupts[0]?.kind).toBe('generic')
      respondToAskApproval(interrupts, id, approved)
      await vi.waitFor(() =>
        expect(request).toMatchObject({
          threadId: 'stored',
          parentRunId: runId,
          resume: [{ interruptId: id, status: 'resolved', payload: { approved } }],
        }),
      )
    } finally {
      client.dispose()
    }
  })
})
