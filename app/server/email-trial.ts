/** @packageDocumentation Check the Chrome trial registration for each site that offers Gmail setup. */
import { z } from 'zod'

const tokenText = z
  .string()
  .min(1)
  .max(6144)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
const tokensByOrigin = z.record(
  z.string(),
  z.union([tokenText, z.strictObject({ token: tokenText, scriptOrigin: z.string() })]),
)
const trialPayload = z.object({
  feature: z.literal('EmailVerificationProtocol'),
  origin: z.url({ protocol: /^https$/ }),
  expiry: z.number().int(),
  isSubdomain: z.boolean().optional(),
  isThirdParty: z.boolean().optional(),
})

export interface EmailTrial {
  token: string
  expiresAt: number
}

function trialExpiry(token: string, site: URL) {
  // Chrome versions 2 and 3 use a 1-byte version, a 64-byte signature and a 4-byte payload length.
  // Chrome checks the signature. The server uses these fields only to decide when to show the form.
  const bytes = Buffer.from(token, 'base64')
  if (bytes.length <= 69 || (bytes[0] !== 2 && bytes[0] !== 3) || bytes.readUInt32BE(65) !== bytes.length - 69) return
  try {
    const data = trialPayload.parse(JSON.parse(bytes.toString('utf8', 69)))
    if (data.isThirdParty) return
    const registered = new URL(data.origin)
    const matches =
      site.protocol === registered.protocol &&
      site.port === registered.port &&
      (site.hostname === registered.hostname ||
        (data.isSubdomain === true && site.hostname.endsWith('.' + registered.hostname)))
    if (matches && data.expiry > Date.now() / 1000) return data.expiry * 1000
  } catch {
    return undefined
  }
}

export function emailTrialTokens(input: unknown, allowedOrigins: readonly string[]): Map<string, EmailTrial> {
  if (input === undefined) return new Map()
  const parsed = tokensByOrigin.safeParse(input)
  if (!parsed.success)
    throw new Error('Set emailVerificationOriginTrials to an object with one Chrome trial token per site.')
  const tokens = new Map<string, EmailTrial>()
  for (const [origin, entry] of Object.entries(parsed.data)) {
    const scriptOrigin = typeof entry === 'string' ? undefined : entry.scriptOrigin
    if (!allowedOrigins.includes(origin) || (scriptOrigin !== undefined && !allowedOrigins.includes(scriptOrigin))) {
      throw new Error('Each email verification trial site and script site must appear in EXPLORER_ORIGINS.')
    }
    // Earlier releases accepted third-party script tokens. Chrome checks those against the email domain.
    if (scriptOrigin !== undefined) continue
    const token = typeof entry === 'string' ? entry : entry.token
    const expiresAt = trialExpiry(token, new URL(origin))
    if (expiresAt) tokens.set(origin, { token, expiresAt })
  }
  return tokens
}

/** A running server can outlive a trial. Hide email setup as soon as its token expires. */
export function activeEmailTrialToken(tokens: ReadonlyMap<string, EmailTrial>, origin: string) {
  const trial = tokens.get(origin)
  return trial && trial.expiresAt > Date.now() ? trial : undefined
}
