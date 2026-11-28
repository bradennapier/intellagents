/** Reads citation text from tool results without opening the source URL. @packageDocumentation */
export const CITATION_MARKER = 'citation'

export function sourceUrl(href: unknown): URL | undefined {
  if (typeof href !== 'string') return
  try {
    const url = new URL(href)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    /* Relative links and other values remain ordinary Markdown links. */
  }
}

interface SourceCard {
  title?: string | undefined
  description?: string | undefined
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.trim().slice(0, limit) || undefined : undefined

/** Only sibling fields of the matching URL can supply preview text. MCP text blocks sometimes contain JSON. */
export function findCitationSource(results: readonly unknown[], href: string): SourceCard | undefined {
  const pending: unknown[] = [...results].reverse()
  for (let scanned = 0; pending.length && scanned < 1800; scanned++) {
    const next = pending.pop()
    if (Array.isArray(next)) {
      pending.push(...next.slice(0, 500).reverse())
      continue
    }
    if (!record(next)) continue
    const address = next.html_url ?? next.web_url ?? next.permalink ?? next.url ?? next.href ?? next.uri
    if (sourceUrl(address)?.href === href) {
      return {
        title: text(next.title, 250) ?? text(next.label, 250) ?? text(next.name, 250),
        description: text(next.description, 450) ?? text(next.snippet, 450) ?? text(next.excerpt, 450),
      }
    }
    if (
      next.type === 'text' &&
      typeof next.text === 'string' &&
      next.text.length < 80_000 &&
      /^[\s]*[\[{]/.test(next.text)
    ) {
      try {
        pending.push(JSON.parse(next.text))
      } catch {
        /* Plain text has no structured source fields. */
      }
    }
    for (const value of Object.values(next)) {
      if (Array.isArray(value) || record(value)) pending.push(value)
    }
  }
}
