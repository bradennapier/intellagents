/** @packageDocumentation Names and session targets for links in answers, notes, and tables. */
import { InternalLinkKind, matchInternalLink, SITE_ORIGIN } from '../shell/dock/link-matcher'
export { meaningfulSessionTitle, sessionLinkTitle } from '../../shared/session-link-title'

/** A node link keeps its original URL, but uses the selected node's name. */
export function linkedSessionId(href: string | undefined, pageUrl = SITE_ORIGIN): string | undefined {
  if (!href) return undefined
  const link = matchInternalLink(href, pageUrl)
  if (link?.kind !== InternalLinkKind.Route) return undefined
  const match = /^\/session\/([^/]+)\/?$/.exec(link.pathname)
  if (!match?.[1]) return undefined
  try {
    return link.search.node || decodeURIComponent(match[1])
  } catch {
    return undefined
  }
}
