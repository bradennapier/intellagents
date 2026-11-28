/** @packageDocumentation Browser agent tools bound to the signed-in account. */
import { toolDefinition } from '@tanstack/ai/client'
import { registerWebMCPTools } from '@tanstack/ai-client'
import { listQueriesTool, runSavedQueryTool } from '../../shared/agent-queries'
import { accountHeaders } from './account'
import { catalogSchema, DataRoute, fetchJson, queryResultSchema } from './client'

/** Expire active and retained calls when the account changes, even if the browser kept a tool reference. */
export function registerBrowserQueries(accountId: string, lifetime: AbortSignal) {
  function requestOptions(callSignal?: AbortSignal) {
    const signal = callSignal ? AbortSignal.any([lifetime, callSignal]) : lifetime
    signal.throwIfAborted()
    return { headers: accountHeaders(accountId), signal, cache: 'no-store' } as const
  }

  const list = toolDefinition(listQueriesTool).client((_input, ctx) =>
    fetchJson(DataRoute.Queries, catalogSchema, requestOptions(ctx?.abortSignal)),
  )
  const run = toolDefinition(runSavedQueryTool).client((input, ctx) =>
    fetchJson(DataRoute.Query, queryResultSchema, {
      ...requestOptions(ctx?.abortSignal),
      method: 'POST',
      body: JSON.stringify(input),
    }),
  )

  const read = { readOnlyHint: true, untrustedContentHint: true }
  return registerWebMCPTools([list, run], {
    signal: lifetime,
    toolOptions: {
      list_queries: { title: 'List saved queries', annotations: read },
      run_saved_query: { title: 'Run a saved query', annotations: read },
    },
  })
}
