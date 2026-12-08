export const AiTable = {
  Threads: 'ai.threads',
  StreamRuns: 'ai.stream_runs',
  StreamChunks: 'ai.stream_chunks',
  Messages: 'ai.messages',
  Notes: 'ai.notes',
  TagLinks: 'ai.tag_links',
  /** Name-based dashboard panels of the first dashboard design. Read only: `app/server/dashboards.ts` lists them as older panel groups and moves them into dashboards. */
  Panels: 'ai.panels',
  /** One row per saved dashboard version (`stack/sql/098-dashboards.sql`). */
  DashboardVersions: 'ai.dashboard_versions',
  /** The dashboards each account pins to the rail. */
  DashboardPins: 'ai.dashboard_pins',
  /** Each account's own variable values and open groups of a dashboard. */
  DashboardPrefs: 'ai.dashboard_prefs',
  /** Project settings and ticket defaults (`stack/sql/097-projects.sql`). */
  Projects: 'ai.projects',
  /** One model analysis per hook version (`stack/sql/098-hook-analyses.sql`, `app/server/hooks.ts`). */
  HookAnalyses: 'ai.hook_analyses',
  /** Install-wide hook analysis settings, such as `send_script_text`. */
  HookSettings: 'ai.hook_settings',
  /** One row for each "Write summary" call (`stack/sql/101-ai-jobs.sql`, `app/server/ai-jobs.ts`). */
  ProjectSummaries: 'ai.project_summaries',
  /**
   * One row for each AI call: facts only, no prompt and no reply text (`stack/sql/102-ai-calls.sql`, `app/server/ai-calls.ts`).
   * - Private like the Ask thread tables: SQL from Ask and from the SQL page cannot read it (`sql-guard.ts`, `explorer/lib/app.mjs`).
   */
  Calls: 'ai.calls',
} as const
export type AiTable = (typeof AiTable)[keyof typeof AiTable]

export const DatabaseUser = {
  Reader: 'reader',
  Agent: 'agent',
  /** The session delete only (`session-delete.ts`, `stack/clickhouse/users.d/curator.xml`). */
  Curator: 'curator',
} as const
export const MessageRole = { User: 'user', Assistant: 'assistant', System: 'system' } as const
export const HttpMethod = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE' } as const
export const HttpStatus = {
  Ok: 200,
  Created: 201,
  BadRequest: 400,
  Forbidden: 403,
  NotFound: 404,
  MethodNotAllowed: 405,
  Conflict: 409,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
} as const
export const ApiPath = {
  Chat: '/api/chat',
  Threads: '/api/ai/threads',
  Models: '/api/ai/models',
  Schema: '/api/ai/schema',
  Tags: '/api/ai/tags',
  Notes: '/api/ai/notes',
  Panels: '/api/ai/panels',
  Projects: '/api/ai/projects',
} as const
export const Limits = { QueryRows: 10_000, UiRows: 500, ModelRows: 50, Steps: 25, TimeoutMs: 130_000 } as const
export const ApprovalStatus = { Required: 'user-approval', Unnecessary: 'not-applicable' } as const
export const TagSource = { Agent: 'agent' } as const

export interface ServerConfig {
  /** Use the separate reader for analytics when Ask state uses a different database. */
  telemetry?: { url: string; password: string }
  clickhouseUrl: string
  readerPassword: string
  agentPassword: string
  /** `IDB_CURATOR_PASSWORD`. Empty or missing: the session delete answers 503. */
  curatorPassword?: string | undefined
  proxyBaseUrl: string
  proxyKeyFile: string
}
