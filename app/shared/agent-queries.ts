/** @packageDocumentation Saved queries available to agents in a browser or through MCP. */
import { z } from 'zod'

export const listQueriesTool = {
  name: 'list_queries',
  description: 'List saved telemetry queries and the parameters each query accepts.',
  inputSchema: z.strictObject({}),
}

export const runSavedQueryTool = {
  name: 'run_saved_query',
  description: 'Run a saved telemetry query by name. Use list_queries to find its parameters.',
  inputSchema: z.strictObject({
    name: z.string().min(1),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    page: z.number().int().nonnegative().optional(),
  }),
}
