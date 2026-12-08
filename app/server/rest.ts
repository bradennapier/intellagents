import type { IncomingMessage, ServerResponse } from 'node:http'
import { createThreadSchema, settingsInputSchemaFor } from '../shared/contract'
import { updateScopedThreadSchema } from '../shared/threads'
import { accountId, isInstallOwner, viewerAccount } from './account'
import { handleAiCalls } from './ai-calls'
import { recoverSavedThread } from './chat-streams'
import { ApiPath, HttpMethod, HttpStatus } from './constants'
import { handleDashboards } from './dashboards-rest'
import { jsonResponse, RequestError } from './errors'
import type { ModelInfo } from '../shared/contract'
import { describeSchema } from './schema'
import { projectFromPath, ProjectStore } from './projects'
import type { AiStore } from './store'

export async function handleRest(
  req: IncomingMessage,
  res: ServerResponse,
  context: { pathname: string; method: string; body: unknown },
  store: AiStore,
  listModels: () => Promise<ModelInfo[]>,
): Promise<void> {
  const { pathname, method, body } = context
  if (await handleDashboards(req, res, context, store)) return
  if (await handleAiCalls(req, res, context, store)) return
  if (pathname === ApiPath.Schema && method === HttpMethod.Get)
    return jsonResponse(res, await describeSchema(store.telemetryReader))
  if (pathname === ApiPath.Models && method === HttpMethod.Get) return jsonResponse(res, await listModels())
  if (pathname === ApiPath.Threads) {
    if (method === HttpMethod.Get) return jsonResponse(res, await store.listThreads(viewerAccount(req)))
    if (method === HttpMethod.Post)
      return jsonResponse(
        res,
        await store.createThread(createThreadSchema.parse(body), viewerAccount(req), listModels),
        HttpStatus.Created,
      )
    throw new RequestError('Use GET or POST for the thread list.', HttpStatus.MethodNotAllowed)
  }
  const match = /^\/api\/ai\/threads\/([^/]+)(\/messages)?$/.exec(pathname)
  if (match?.[1]) {
    let threadId: string
    try {
      threadId = decodeURIComponent(match[1])
    } catch {
      throw new RequestError('The thread id is not a valid URL value.')
    }
    const account = viewerAccount(req)
    if (match[2]) {
      if (method === HttpMethod.Get) {
        await store.visibleThread(threadId, account)
        await recoverSavedThread(store, threadId)
        return jsonResponse(res, await store.listMessages(threadId))
      }
    } else {
      if (method === HttpMethod.Patch)
        return jsonResponse(res, await store.updateThread(threadId, updateScopedThreadSchema.parse(body), account))
      if (method === HttpMethod.Delete) {
        await store.deleteThread(threadId, account)
        return jsonResponse(res, { ok: true })
      }
    }
    throw new RequestError('This method is not available for this thread route.', HttpStatus.MethodNotAllowed)
  }
  if (pathname === ApiPath.Projects) {
    if (method === HttpMethod.Get)
      return jsonResponse(res, {
        ...(await new ProjectStore(store.clients, store.telemetryReader).list()),
        canChange: isInstallOwner(req),
      })
    throw new RequestError('Use GET for the project list.', HttpStatus.MethodNotAllowed)
  }
  const project = /^\/api\/ai\/projects\/([^/]+)$/.exec(pathname)
  if (project?.[1]) {
    const name = projectFromPath(project[1])
    const projects = new ProjectStore(store.clients, store.telemetryReader)
    if (method === HttpMethod.Put || method === HttpMethod.Delete) {
      accountId(req)
      if (!isInstallOwner(req))
        throw new RequestError('Only an owner account can change project settings.', HttpStatus.Forbidden)
    }
    if (method === HttpMethod.Put)
      return jsonResponse(res, await projects.put(name, settingsInputSchemaFor(name).parse(body)))
    if (method === HttpMethod.Delete) {
      await projects.remove(name)
      return jsonResponse(res, { ok: true })
    }
    throw new RequestError('Use PUT or DELETE for one project.', HttpStatus.MethodNotAllowed)
  }
  if (method === HttpMethod.Get) {
    if (pathname === ApiPath.Tags) return jsonResponse(res, await store.listTags())
    if (pathname === ApiPath.Notes) {
      const sessionId = new URL(req.url ?? pathname, 'http://localhost').searchParams.get('session_id') ?? undefined
      return jsonResponse(res, await store.listNotes(sessionId))
    }
    if (pathname === ApiPath.Panels) return jsonResponse(res, await store.listPanels())
  }
  throw new RequestError('This Ask API route does not exist.', HttpStatus.NotFound)
}
