/** @packageDocumentation Supply the same provider names on the sign-in page and in Settings. */
export function signInMethodName(id: string) {
  switch (id) {
    case 'google-one-tap':
      return 'Google One Tap'
    case 'google':
      return 'Google'
    case 'tailscale':
      return 'Tailscale'
    case 'passkey':
      return 'Passkey'
    case 'password':
      return 'Password'
    default:
      return id
  }
}
