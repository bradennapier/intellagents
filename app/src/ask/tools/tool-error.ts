/** @packageDocumentation Read the error shapes that Ask can receive from a tool or saved history. */
export function toolErrorMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (!value || typeof value !== 'object') return undefined
  if ('error' in value) {
    const cause = value.error
    if (typeof cause === 'string' && cause.trim()) return cause
    if (
      cause &&
      typeof cause === 'object' &&
      'message' in cause &&
      typeof cause.message === 'string' &&
      cause.message.trim()
    )
      return cause.message
  }
  if ('errorText' in value && typeof value.errorText === 'string' && value.errorText.trim()) return value.errorText
  if ('message' in value && typeof value.message === 'string' && value.message.trim()) return value.message
  return undefined
}
