/**
 * Public connector IDs and sign-in status for Ask. Credentials stay on the server.
 * @packageDocumentation
 */
import { z } from 'zod'

export const ConnectorId = { Linear: 'linear', Slack: 'slack', GitHub: 'github', Cloudflare: 'cloudflare' } as const
export const connectorIdSchema = z.enum(ConnectorId)
export type ConnectorId = z.infer<typeof connectorIdSchema>

export const CONNECTOR_NAMES = {
  linear: 'Linear',
  slack: 'Slack',
  github: 'GitHub',
  cloudflare: 'Cloudflare Developer Tools',
} as const satisfies Record<ConnectorId, string>

/** Remote tool names start with the service ID so each call shows its destination. */
export function connectorForTool(name: string): ConnectorId | undefined {
  return Object.values(ConnectorId).find((id) => name.startsWith(`connector_${id}_`))
}

export const connectorStatusSchema = z.object({
  id: connectorIdSchema,
  status: z.enum(['connected', 'disconnected', 'setup-required']),
  detail: z.string().optional(),
  requestedScope: z.string(),
  canImport: z.boolean(),
  redirectUri: z.url(),
})
export type ConnectorStatus = z.infer<typeof connectorStatusSchema>
export const connectorListSchema = z.array(connectorStatusSchema)
export const connectResultSchema = z.object({ authorizationUrl: z.url({ protocol: /^https$/ }) })
