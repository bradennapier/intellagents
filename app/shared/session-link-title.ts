/** @packageDocumentation The server and app use the same readable fallback for session links. */

/** IDs and old default labels do not describe a destination. */
export function meaningfulSessionTitle(value: string | undefined, sessionId: string): string | undefined {
  const title = value?.replace(/\s+/g, ' ').trim()
  if (
    !title ||
    [sessionId, sessionId.slice(0, 8), `Session ${sessionId}`, `Session ${sessionId.slice(0, 8)}`].includes(title)
  )
    return undefined
  if (/^(?:session\s+)?[\da-f]{8,}(?:-[\da-f-]+)?$/i.test(title)) return undefined
  if (/^(?:session|open (?:the )?session|untitled(?: session)?|\(no prompt\))$/i.test(title)) return undefined
  return title
}

export function sessionLinkTitle(sessionId: string, resolved?: string, fallback?: string): string {
  return (
    meaningfulSessionTitle(resolved, sessionId) ??
    meaningfulSessionTitle(fallback, sessionId) ??
    (sessionId.startsWith('wf_') ? 'Workflow run' : 'Untitled session')
  )
}
