import { describe, expect, it } from 'vitest'
import {
  childThreadOf,
  linkTitle,
  parseSender,
  T3Group,
  t3Failed,
  t3Json,
  t3Status,
  t3Summary,
  t3Tool,
  targetThreadOf,
} from './t3-tools'

describe('T3 Code tools', () => {
  it('finds the group of a T3 Code tool and ignores every other tool', () => {
    expect(t3Tool('mcp__t3-code__delegate_task')).toEqual({ tool: 'delegate_task', group: T3Group.ChildAgents })
    expect(t3Tool('mcp__t3-code__pull_request_merge')).toEqual({
      tool: 'pull_request_merge',
      group: T3Group.PullRequests,
    })
    expect(t3Tool('mcp__t3-code__device_screenshot')?.group).toBe(T3Group.Preview)
    expect(t3Tool('mcp__t3-code__request_secret')?.group).toBe(T3Group.Secrets)
    expect(t3Tool('mcp__t3-code__t3_future_tool')?.group).toBe(T3Group.Setup)
    expect(t3Tool('mcp__chrome-devtools__new_page')).toBeNull()
    expect(t3Tool('delegate_task')).toBeNull()
  })

  it('reads the JSON of a result, also behind the wrapper of a Codex direct call', () => {
    expect(t3Json('{"taskId":"task-1"}')).toEqual({ taskId: 'task-1' })
    expect(t3Json('Wall time: 0.4120 seconds\nOutput:\n{"taskId":"task-1"}')).toEqual({ taskId: 'task-1' })
    expect(t3Json('{"taskId":"task-')).toBeNull()
    expect(t3Json('Thread not found.')).toBeNull()
    expect(t3Json('[1, 2]')).toBeNull()
  })

  it('marks an error result by its _tag', () => {
    expect(t3Failed({ _tag: 'OrchestratorMcpFailure', code: 'not_found' })).toBe(true)
    expect(t3Failed({ status: 'running' })).toBe(false)
    expect(t3Failed(null)).toBe(false)
  })

  it('finds the threads that a call names', () => {
    expect(childThreadOf({ childThreadId: 'thread:delegated-task:copy-review', threadId: 'other' })).toBe(
      'thread:delegated-task:copy-review',
    )
    expect(childThreadOf({ threadId: 'mcp:launch:k' })).toBe('mcp:launch:k')
    expect(targetThreadOf({ threadId: 'mcp:launch:k' }, { threadId: 'other' })).toBe('mcp:launch:k')
    expect(targetThreadOf(null, { threadId: 'mcp:launch:k' })).toBe('mcp:launch:k')
    expect(linkTitle({ link: '[SHOP-214: API tests](t3-thread://v2/env-local/mcp:launch:k)' })).toBe(
      'SHOP-214: API tests',
    )
    expect(linkTitle({ link: '[Docs](https://example.com)' })).toBe('')
  })

  it('splits a received message into its sender and its text', () => {
    expect(
      parseSender('[T3 Code: the agent in T3 thread "thread-7" sent this message, not the user.]\n\nWrite the tests.'),
    ).toEqual({
      thread: 'thread-7',
      body: 'Write the tests.',
    })
    expect(
      parseSender('Write the tests. [T3 Code: the agent in T3 thread "thread-7" sent this message, not the user.]'),
    ).toBeNull()
  })

  it('summarizes a call with its action and subject, and a secret with its label only', () => {
    const pr = t3Tool('mcp__t3-code__pull_request_read')!
    expect(t3Summary(pr, { repository: 'acme-labs/storefront', number: 141 }, { title: 'Save carts' })).toEqual({
      action: 'Read pull request',
      subject: 'acme-labs/storefront#141 Save carts',
    })
    const secret = t3Tool('mcp__t3-code__request_secret')!
    expect(t3Summary(secret, { label: 'Staging API key', value: 'invented-secret' }, null)).toEqual({
      action: 'Asked for a secret',
      subject: 'Staging API key',
    })
    const page = t3Tool('mcp__t3-code__preview_open')!
    expect(t3Summary(page, { url: 'http://localhost:5173/account' }, null).subject).toBe(
      'http://localhost:5173/account',
    )
    expect(t3Summary(t3Tool('mcp__t3-code__t3_theme_set')!, {}, null).action).toBe('Theme set')
  })

  it('reads the status of a result', () => {
    expect(t3Status({ status: 'running' })).toBe('running')
    expect(t3Status({ latestTerminalStatus: 'completed' })).toBe('completed')
    expect(t3Status({ state: 'open' })).toBe('open')
    expect(t3Status({ status: 'completed', timedOut: true })).toBe('timed out')
    expect(t3Status(null)).toBe('')
  })
})
