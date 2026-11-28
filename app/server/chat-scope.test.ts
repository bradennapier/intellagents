/** Private and shared Ask threads for two accounts (review finding ask-4). @packageDocumentation */
import { randomUUID } from 'node:crypto'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { uiMessagesToWire } from '@tanstack/ai'
import { describe, expect, it } from 'vitest'
import { ThreadOwnership, ThreadScope } from '../shared/threads'
import { readChatStream, stopChatRun } from './chat-streams'
import { handleChat } from './chat'
import { AiTable, ApiPath, HttpMethod, HttpStatus } from './constants'
import { requireChatModel } from './models'
import { handleRest } from './rest'
import { FakeDatabase, invokeHandler, Models, TestId, threadRow, userMessage } from './test-support'

const Account = { A: 'account-a', B: 'account-b' } as const

/** One REST call as `account`. With no account, the call is a machine request (Basic auth). */
async function call(
  db: FakeDatabase,
  account: string | undefined,
  pathname: string,
  method: string = HttpMethod.Get,
  body: unknown = {},
) {
  const response = await invokeHandler((req, res) => {
    if (account) Object.assign(req, { explorerAccountId: account })
    return handleRest(req, res, { pathname, method, body }, db.store, async () => [...Models])
  }, pathname)
  return JSON.parse(response.text) as unknown
}

const ids = (list: unknown) => (list as { threadId: string }[]).map((thread) => thread.threadId)
const threadPath = (id: string) => `${ApiPath.Threads}/${id}`

describe('Ask thread scope', () => {
  it('keeps a new thread private to the account that started it', async () => {
    const db = new FakeDatabase()
    const created = await call(db, Account.A, ApiPath.Threads, HttpMethod.Post, { threadId: 'a-thread' })
    expect(created).toMatchObject({ scope: ThreadScope.Private, ownership: ThreadOwnership.Mine })
    expect(db.tables.get(AiTable.Threads)?.find((row) => row.thread_id === 'a-thread')).toMatchObject({
      owner: Account.A,
      scope: ThreadScope.Private,
    })
    expect(ids(await call(db, Account.A, ApiPath.Threads))).toContain('a-thread')
    expect(ids(await call(db, Account.B, ApiPath.Threads))).not.toContain('a-thread')
    expect(ids(await call(db, undefined, ApiPath.Threads))).not.toContain('a-thread')
    for (const [path, method, body] of [
      [`${threadPath('a-thread')}/messages`, HttpMethod.Get, {}],
      [threadPath('a-thread'), HttpMethod.Patch, { title: 'Taken' }],
      [threadPath('a-thread'), HttpMethod.Delete, {}],
      [ApiPath.Threads, HttpMethod.Post, { threadId: 'a-thread' }],
    ] as const) {
      await expect(call(db, Account.B, path, method, body)).rejects.toMatchObject({ status: HttpStatus.NotFound })
    }
  })

  it('lets the owner share a thread; other accounts then read and rename it, and cannot delete it or make it private', async () => {
    const db = new FakeDatabase()
    await call(db, Account.A, ApiPath.Threads, HttpMethod.Post, { threadId: 'a-thread' })
    expect(await call(db, Account.A, threadPath('a-thread'), HttpMethod.Patch, { title: 'Renamed' })).toMatchObject({
      title: 'Renamed',
      scope: ThreadScope.Private,
    })
    expect(
      await call(db, Account.A, threadPath('a-thread'), HttpMethod.Patch, { scope: ThreadScope.Shared }),
    ).toMatchObject({ scope: ThreadScope.Shared, ownership: ThreadOwnership.Mine })
    expect(await call(db, Account.B, ApiPath.Threads)).toEqual(
      expect.arrayContaining([expect.objectContaining({ threadId: 'a-thread', ownership: ThreadOwnership.Other })]),
    )
    expect(
      await call(db, Account.B, threadPath('a-thread'), HttpMethod.Patch, { title: 'Renamed by B' }),
    ).toMatchObject({ title: 'Renamed by B', scope: ThreadScope.Shared })
    expect(db.tables.get(AiTable.Threads)?.find((row) => row.thread_id === 'a-thread')).toMatchObject({
      owner: Account.A,
      scope: ThreadScope.Shared,
    })
    await expect(
      call(db, Account.B, threadPath('a-thread'), HttpMethod.Patch, { scope: ThreadScope.Private }),
    ).rejects.toMatchObject({ status: HttpStatus.Forbidden })
    await expect(call(db, Account.B, threadPath('a-thread'), HttpMethod.Delete)).rejects.toMatchObject({
      status: HttpStatus.Forbidden,
    })
    await call(db, Account.A, threadPath('a-thread'), HttpMethod.Delete)
    expect(ids(await call(db, Account.A, ApiPath.Threads))).not.toContain('a-thread')
  })

  it('keeps an older thread with no owner shared: any account deletes it, no account makes it private', async () => {
    const db = new FakeDatabase()
    expect(await call(db, Account.B, ApiPath.Threads)).toEqual([
      expect.objectContaining({ threadId: TestId.Thread, scope: ThreadScope.Shared, ownership: ThreadOwnership.None }),
    ])
    await expect(
      call(db, Account.B, threadPath(TestId.Thread), HttpMethod.Patch, { scope: ThreadScope.Private }),
    ).rejects.toMatchObject({ status: HttpStatus.Forbidden })
    await call(db, Account.B, threadPath(TestId.Thread), HttpMethod.Delete)
    expect(await call(db, Account.A, ApiPath.Threads)).toEqual([])
  })

  it('refuses a reply, a stream join and Stop on a private thread of another account, and tells the model the scope', async () => {
    const db = new FakeDatabase()
    db.tables.set(AiTable.Threads, [{ ...threadRow(), owner: Account.A, scope: ThreadScope.Private }])
    const requests: string[] = []
    const adapter = createOpenaiChatCompletions(Models[1].id, 'test-key', {
      baseURL: 'http://proxy.invalid/v1',
      fetch: async (_url, options) => {
        requests.push(String(options?.body))
        const event = {
          id: randomUUID(),
          model: Models[1].id,
          choices: [{ index: 0, delta: { content: 'Hello.' }, finish_reason: 'stop' }],
        }
        return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      },
    })
    const ask = (account: string) =>
      invokeHandler((req, res) => {
        Object.assign(req, { explorerAccountId: account })
        return handleChat(
          req,
          res,
          {
            threadId: TestId.Thread,
            runId: randomUUID(),
            messages: uiMessagesToWire([userMessage]),
            tools: [],
            context: [],
            state: {},
            forwardedProps: { model: Models[1].id },
          },
          db.store,
          async (id) => ({ info: requireChatModel(Models, id), adapter }),
          console,
        )
      })
    await expect(ask(Account.B)).rejects.toMatchObject({ status: HttpStatus.NotFound })
    expect(requests).toHaveLength(0)
    expect((await ask(Account.A)).text).toContain('Hello.')
    expect(requests[0]).toContain('This thread is private')
    const asB = (handler: Parameters<typeof invokeHandler>[0]) =>
      invokeHandler((req, res) => {
        Object.assign(req, { explorerAccountId: Account.B })
        return handler(req, res)
      }, `/api/chat?threadId=${TestId.Thread}`)
    await expect(
      asB(async (req, res) => {
        req.method = 'GET'
        await readChatStream(req, res, db.store)
      }),
    ).rejects.toMatchObject({ status: HttpStatus.NotFound })
    await expect(
      asB((_req, res) => stopChatRun({ threadId: TestId.Thread, runId: 'run-1' }, res, db.store, Account.B)),
    ).rejects.toMatchObject({ status: HttpStatus.NotFound })
  })
})
