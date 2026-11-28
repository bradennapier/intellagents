import { DurableStreamIncompleteError, StreamReconnectLimitError } from '@tanstack/ai-react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHttpError, isRetryable, withReadRetry } from './api'
import { AskAction, AskFailure, createErrorKeeper, describeAskError, readServerError } from './errors'
import { recoveryOf } from './runtime'
import { GENERAL_STARTERS, startersFor } from './starters'

const MEMORY_TEXT =
  'Code: 241. DB::Exception: (total) memory limit exceeded: would use 342.52 MiB (attempt to allocate chunk of 0.00 B), current RSS: 1.18 GiB, maximum: 1.12 GiB. (MEMORY_LIMIT_EXCEEDED)'

/** The shape of TanStack AI's `StreamHttpError`, which the package does not export. */
function streamHttpError(status: number) {
  return Object.assign(new Error(`HTTP error! status: ${status}`), { name: 'StreamHttpError', status })
}

afterEach(() => vi.unstubAllGlobals())

describe('Ask failures', () => {
  it('rejoins a reply after a lost connection and never sends the question again', () => {
    for (const error of [
      new StreamReconnectLimitError(5),
      new DurableStreamIncompleteError(),
      new TypeError('Failed to fetch'),
    ]) {
      expect(describeAskError(error)).toMatchObject({ failure: AskFailure.Connection, action: AskAction.Reconnect })
    }
  })

  it('says that the browser is offline while it has no network', () => {
    vi.stubGlobal('navigator', { onLine: false })
    expect(describeAskError(new TypeError('Failed to fetch'))).toMatchObject({
      failure: AskFailure.Offline,
      action: AskAction.Reconnect,
    })
  })

  it('shows the server message of an error answer, which TanStack AI drops', async () => {
    const keeper = createErrorKeeper(async () => new Response(JSON.stringify({ error: MEMORY_TEXT }), { status: 503 }))
    await keeper.fetchClient('/api/chat', { method: 'POST' })
    const problem = describeAskError(streamHttpError(503), keeper.last())
    expect(problem).toMatchObject({ failure: AskFailure.Temporary, action: AskAction.Retry })
    expect(problem.message).toContain('does not have enough memory')
    expect(problem.message).not.toContain('DB::Exception')
    keeper.clear()
    expect(keeper.last()).toBeUndefined()
  })

  it('loads the thread again after a conflict, and keeps the server text', () => {
    const body = readServerError(
      409,
      JSON.stringify({ error: 'A reply is already in progress. Try again when it finishes.' }),
    )
    expect(describeAskError(streamHttpError(409), body)).toEqual({
      failure: AskFailure.Conflict,
      message: 'A reply is already in progress. Try again when it finishes.',
      action: AskAction.Reconnect,
    })
  })

  it('explains a proxy answer with no readable body, and raw database text from any source', () => {
    expect(readServerError(502, '<html>Bad gateway</html>')).toBeUndefined()
    expect(describeAskError(streamHttpError(502)).message).toContain('did not answer (HTTP 502)')
    expect(describeAskError(new Error(MEMORY_TEXT))).toMatchObject({
      failure: AskFailure.Temporary,
      action: AskAction.Retry,
    })
    expect(describeAskError(new Error('The answer could not finish. Try again.'))).toEqual({
      failure: AskFailure.Other,
      message: 'The answer could not finish. Try again.',
      action: AskAction.Retry,
    })
  })

  it('picks the recovery: approvals first, then reconnect for a thread with no messages', () => {
    const lost = describeAskError(new StreamReconnectLimitError(5))
    const failed = describeAskError(new Error('The answer could not finish. Try again.'))
    expect(recoveryOf(undefined, { hasInterrupts: false, hasMessages: true })).toBeUndefined()
    expect(recoveryOf(failed, { hasInterrupts: true, hasMessages: true })).toBe('interrupts')
    expect(recoveryOf(lost, { hasInterrupts: false, hasMessages: true })).toBe(AskAction.Reconnect)
    expect(recoveryOf(failed, { hasInterrupts: false, hasMessages: false })).toBe(AskAction.Reconnect)
    expect(recoveryOf(failed, { hasInterrupts: false, hasMessages: true })).toBe(AskAction.Retry)
  })
})

describe('Ask reads', () => {
  it('runs a read again after a temporary failure or a network fault, and not after a refused request', async () => {
    const wait = vi.fn(async () => {})
    const attempt = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new AskHttpError(503, 'Busy'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce('threads')
    await expect(withReadRetry(attempt, [1, 2, 4], wait)).resolves.toBe('threads')
    expect(wait.mock.calls).toEqual([[1], [2]])

    const refused = vi.fn(async () => {
      throw new AskHttpError(404, 'This thread does not exist.')
    })
    await expect(withReadRetry(refused, [1, 2], wait)).rejects.toThrow('This thread does not exist.')
    expect(refused).toHaveBeenCalledTimes(1)
    expect(isRetryable(new AskHttpError(400, 'Bad'))).toBe(false)
    expect(isRetryable(new AskHttpError(400, 'Memory', true))).toBe(true)
  })

  it('stops after the last delay', async () => {
    const always = vi.fn(async () => {
      throw new AskHttpError(504, 'No answer')
    })
    await expect(withReadRetry(always, [1, 1], async () => {})).rejects.toThrow('No answer')
    expect(always).toHaveBeenCalledTimes(3)
  })
})

describe('Starter questions', () => {
  it('offers session starters on a session page, then general ones, four at most', () => {
    const starters = startersFor({ route: '/session/3b64d766?view=reader', sessionId: '3b64d766' })
    expect(starters).toHaveLength(4)
    expect(starters[0]?.title).toBe('Summarize this session')
    expect(startersFor({ route: '/trends' })).toEqual(GENERAL_STARTERS.slice(0, 4))
  })

  it('names the focused item from "Ask about this"', () => {
    const starters = startersFor({ route: '/charts', focus: { kind: 'chart', title: 'Daily cost' } })
    expect(starters[0]?.prompt).toContain('"Daily cost"')
    expect(new Set(starters.map((starter) => starter.title)).size).toBe(starters.length)
  })
})
