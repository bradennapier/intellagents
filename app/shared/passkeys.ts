/** @packageDocumentation Define the browser routes and cookies used for passkey requests. */
export const passkeyRoot = '/auth/passkey/'
export const passkeyRoutes = {
  login: passkeyRoot + 'login',
  script: passkeyRoot + 'login.js',
  register: passkeyRoot + 'generate-register-options',
  save: passkeyRoot + 'verify-registration',
  authenticate: passkeyRoot + 'generate-authenticate-options',
  verify: passkeyRoot + 'verify-authentication',
  list: passkeyRoot + 'list-user-passkeys',
  rename: passkeyRoot + 'update-passkey',
  remove: passkeyRoot + 'delete-passkey',
} as const

export const passkeyChallengeCookie = 'passkey_challenge'
export const passkeyFreshSeconds = 5 * 60
export const passkeyPreferenceKey = 'intelligents.prefersPasskey'
export const keepLastPasskey =
  'Keep one passkey so you can sign in on this site. Add a second passkey before removing this one.'

export function samePasskeyOrigin(expected: string, origin: string | undefined, site: string | undefined) {
  return origin === expected && (site === undefined || site === 'same-origin')
}
