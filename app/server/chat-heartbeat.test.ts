/** The heartbeat of Ask reply streams. @packageDocumentation */
import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { AskHeartbeat } from '../shared/ask-stream'
import { sendStream, withHeartbeat } from './chat-streams'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const text = async (read: Promise<ReadableStreamReadResult<Uint8Array>>) => decoder.decode((await read).value)

describe('Ask stream heartbeat', () => {
  it('writes a comment line between whole events after a silence, and stops at the end', async () => {
    let finish!: () => void
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('id: 1\ndata: {}\n\n'))
        finish = () => controller.close()
      },
    })
    const reader = withHeartbeat(body, 20).getReader()
    expect(await text(reader.read())).toBe('id: 1\ndata: {}\n\n')
    expect(await text(reader.read())).toBe(': keep-alive\n\n')
    finish()
    await expect(reader.read()).resolves.toMatchObject({ done: true })
  })

  it('never writes a heartbeat inside an unfinished event', async () => {
    const reader = withHeartbeat(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('id: 1\ndata: {"part'))
        },
      }),
      10,
    ).getReader()
    await reader.read()
    const next = await Promise.race([
      reader.read(),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 80)),
    ])
    expect(next).toBe('pending')
    await reader.cancel()
  })

  it('passes a cancel to the inner body, so a viewer that leaves only detaches', async () => {
    const cancel = vi.fn()
    const reader = withHeartbeat(new ReadableStream<Uint8Array>({ cancel }), 10_000).getReader()
    await reader.cancel('left')
    expect(cancel).toHaveBeenCalledWith('left')
  })

  it('names the heartbeat interval in a response header', async () => {
    const server = createServer((_req, res) => {
      void sendStream(res, new Response('data: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }))
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected a local test port.')
      const response = await fetch(`http://127.0.0.1:${address.port}/`)
      expect(response.headers.get(AskHeartbeat.Header)).toBe(String(AskHeartbeat.IntervalMs))
      expect(await response.text()).toBe('data: {}\n\n')
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    }
  })
})
