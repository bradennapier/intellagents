/** @packageDocumentation Ask routes run inside the explorer after its authentication and request checks. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { readChatStream, stopChatRun } from './chat-streams'
import { handleChat } from './chat'
import { ClickHouseError, createClickHouseClient, createClients } from './clickhouse'
import { ApiPath, DatabaseUser, HttpMethod, HttpStatus, type ServerConfig } from './constants'
import { jsonResponse, RequestError } from './errors'
import { SETTINGS_PATH, savedSettingsSchema } from '../shared/chat-settings'
import { DiscoveryPath } from '../shared/discovery'
import { AiFeature } from '../shared/providers'
import { accountId, isInstallOwner, viewerAccount } from './account'
import { handleProjectJobs, handleSessionSummaries } from './ai-jobs'
import { connectorOwner, connectorStore, handleConnectors } from './connectors'
import { handleSetup, listDiscovery } from './discovery'
import { handleFeatureTest } from './feature-test'
import { handleHooks } from './hooks'
import { handleLinearIssue } from './linear'
import { handleMcp } from './mcp'
import { listModels, resolveModel } from './models'
import { featureModel, featureModels, handleProviders, providerConnections } from './providers'
import { handleRest } from './rest'
import { curatorClient, handleSessionDelete } from './session-delete'
import { AiStore } from './store'

export { handleAgentMcp } from './mcp'
export { runDueDeletes } from './session-delete'
export { runAiJobs } from './ai-jobs'

/** The `Retry-After` of a temporary database failure, in seconds. TanStack AI waits for it before it reconnects a reply. */
const RETRY_AFTER_SECONDS = 5
/** The 409 message of a hook analysis request when the AI feature "Hook analysis" has no model. The Hooks tab shows it. */
export const HOOK_MODEL_NOT_SET = 'Hook analysis has no model. An owner can choose one in Settings, AI features.'

export async function handleAi(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { pathname: string; method: string; body: unknown; config: ServerConfig; log: Console },
): Promise<void> {
  const telemetryReader =
    ctx.config.telemetry && createClickHouseClient({ ...ctx.config.telemetry, user: DatabaseUser.Reader })
  const store = new AiStore(createClients(ctx.config), telemetryReader)
  const connections = () => providerConnections(ctx.config, undefined, ctx.log)
  try {
    if (ctx.pathname === SETTINGS_PATH) {
      const owner = connectorOwner(req)
      const db = connectorStore()
      if (ctx.method === HttpMethod.Get) return jsonResponse(res, db.settings(owner))
      if (ctx.method !== HttpMethod.Put) throw new RequestError('Use GET or PUT for Ask settings.', 405)
      const { preferences, revision } = savedSettingsSchema.parse(ctx.body)
      return jsonResponse(res, db.saveSettings(owner, revision, preferences))
    }
    if (req.headers['x-expected-account'] !== undefined) accountId(req)
    if (ctx.pathname === DiscoveryPath.Setup)
      return await handleSetup(req, res, ctx.method, ctx.body, {
        telemetry: store.telemetryReader,
        settings: store.clients.reader,
      })
    if (ctx.pathname === DiscoveryPath.List) {
      accountId(req)
      if (ctx.method !== HttpMethod.Get)
        throw new RequestError('Use GET for the discovery list.', HttpStatus.MethodNotAllowed)
      return jsonResponse(res, await listDiscovery(store.clients.reader, store.telemetryReader, isInstallOwner(req)))
    }
    if (ctx.pathname === ApiPath.Chat) {
      if (req.headers['last-event-id'] || (ctx.method === HttpMethod.Get && req.url?.includes('?')))
        return await readChatStream(req, res, store)
      if (ctx.method !== HttpMethod.Post)
        throw new RequestError('Use POST to send chat messages.', HttpStatus.MethodNotAllowed)
      await handleChat(
        req,
        res,
        ctx.body,
        store,
        async (model, provider) => resolveModel({ model, provider }, await connections()),
        ctx.log,
      )
    } else if (ctx.pathname === '/api/ai/chat/cancel') {
      if (ctx.method !== HttpMethod.Post)
        throw new RequestError('Use POST to stop a reply.', HttpStatus.MethodNotAllowed)
      await stopChatRun(ctx.body, res, store, viewerAccount(req))
    } else if (ctx.pathname === '/api/ai/connectors' || ctx.pathname.startsWith('/api/ai/connectors/')) {
      await handleConnectors(req, res, ctx.pathname, ctx.body)
    } else if (ctx.pathname.startsWith('/api/ai/linear/issues/')) {
      await handleLinearIssue(req, res, ctx.pathname)
    } else if (ctx.pathname === '/api/ai/mcp') {
      await handleMcp(req, res, ctx.body, store)
    } else if (ctx.pathname.startsWith('/api/ai/hooks/')) {
      const handled = await handleHooks(req, res, ctx, {
        reader: store.clients.reader,
        telemetry: store.telemetryReader,
        agent: store.clients.agent,
        model: async () => {
          const choice = await featureModel(ctx.config, AiFeature.HookAnalysis)
          if (!choice) throw new RequestError(HOOK_MODEL_NOT_SET, HttpStatus.Conflict)
          const { info, adapter } = await resolveModel(choice, await connections())
          return { id: info.id, adapter, provider: info.providerId }
        },
      })
      if (!handled) throw new RequestError('This Ask API route does not exist.', HttpStatus.NotFound)
    } else if (await handleSessionDelete(req, res, ctx, () => curatorClient(ctx.config))) {
      return
    } else if (
      await handleSessionSummaries(req, res, ctx, store, {
        features: () => featureModels(ctx.config),
        model: async (choice) => {
          const { info, adapter } = await resolveModel(choice, await connections())
          return { id: info.id, adapter, provider: info.providerId }
        },
        log: ctx.log,
      })
    ) {
      return
    } else if (
      await handleProjectJobs(req, res, ctx, store, async () => {
        const choice = await featureModel(ctx.config, AiFeature.ProjectSummaries)
        if (!choice) return null
        const { info, adapter } = await resolveModel(choice, await connections())
        return { id: info.id, adapter, provider: info.providerId }
      })
    ) {
      return
    } else if (await handleFeatureTest(req, res, ctx, { connections, agent: store.clients.agent, log: ctx.log })) {
      return
    } else if (!(await handleProviders(req, res, ctx))) {
      await handleRest(req, res, ctx, store, async () =>
        listModels(await connections(), await featureModel(ctx.config, AiFeature.Ask), ctx.log),
      )
    }
  } catch (error) {
    if (res.headersSent) throw error
    if (error instanceof z.ZodError)
      return jsonResponse(
        res,
        {
          error: 'The request fields are not valid.',
          details: error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
        },
        HttpStatus.BadRequest,
      )
    if (error instanceof ClickHouseError) {
      if (error.detail && error.detail !== error.message)
        ctx.log.error('Ask database request failed.', error.code ?? error.failure, error.detail.slice(0, 500))
      if (error.temporary) res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS))
      return jsonResponse(
        res,
        { error: error.message, failure: error.failure, temporary: error.temporary },
        error.status,
      )
    }
    if (error instanceof RequestError) return jsonResponse(res, { error: error.message }, error.status)
    throw error
  }
}
