import { StreamdownTextPrimitive, type StreamdownTextComponents } from '@assistant-ui/react-streamdown'
import { harden } from 'rehype-harden'
import { defaultRehypePlugins, defaultRemarkPlugins, Streamdown, type StreamdownProps } from 'streamdown'
import type { ComponentProps } from 'react'
import { Citation } from './Citation'
import { CITATION_MARKER, sourceUrl } from './citation-source'
import { useFollowLink } from '../../shell/dock/follow-link'
import { matchInternalLink } from '../../shell/dock/link-matcher'
import { appHref } from '../../shell/nav'
import { SANITIZE_PLUGIN, STREAMDOWN_CONTROLS, STREAMDOWN_PLUGINS } from '../../shell/markdown/streamdown-setup'
import { linkedSessionId } from '../../data/link-labels'
import { useSessionLink } from '../../data/session-links'
import { SessionPreview } from '../../shell/hovercard/SessionPreview'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { linearTicketId, linearTicketReferenceId, linearTicketReferences } from '../../data/linear'
import { LinearTicketLink, LinearTicketReference } from '../../shell/linear/LinearTicket'

/**
 * Streamdown's rehype pipeline with a stricter `harden` step.
 * - `raw` stays as Streamdown ships it. `sanitize` is the shared {@link SANITIZE_PLUGIN}: `href` keeps `http`, `https`, `mailto` and relative links only.
 * - Images may load only from this origin (`/`), because the CSP has `img-src 'self' data:`. A blocked image shows Streamdown's placeholder.
 * <agent>Passing `rehypePlugins` replaces Streamdown's whole default list (`raw`, `sanitize`, `harden` with allow-all). Keep `raw` and `sanitize` here.</agent>
 */
const REHYPE_PLUGINS: NonNullable<StreamdownProps['rehypePlugins']> = [
  ...[defaultRehypePlugins.raw].flatMap((plugin) => (plugin ? [plugin] : [])),
  SANITIZE_PLUGIN,
  [
    harden,
    {
      allowedImagePrefixes: ['/'],
      allowedLinkPrefixes: ['*'],
      allowedProtocols: ['https', 'http', 'mailto'],
      allowDataImages: false,
      defaultOrigin: globalThis.location?.origin,
    },
  ],
]

/**
 * Links in answers and notes. This replaces Streamdown's link-safety dialog.
 * - A link to this site opens inside the app and keeps the dock open ({@link useFollowLink}).
 * - `/classic/` and external links open in a new tab with no opener and no referrer. A fragment link stays on the page.
 * - The `target` and `rel` that Streamdown's harden step puts on every link are replaced by these rules.
 */
function Link({
  node: _node,
  href,
  onClick,
  target: _target,
  rel: _rel,
  children,
  ...props
}: ComponentProps<'a'> & { node?: unknown }) {
  const follow = useFollowLink()
  const id = linkedSessionId(href, window.location.href)
  const session = useSessionLink(id, typeof children === 'string' ? children : undefined)
  const internal =
    href !== undefined &&
    (matchInternalLink(href, window.location.href) !== undefined || (href.startsWith('#') && !href.startsWith('#/')))
  const destination = href?.startsWith('/saved?') ? appHref(href) : href
  const referenceId = linearTicketReferenceId(href)
  if (referenceId) return <LinearTicketReference identifier={referenceId}>{children}</LinearTicketReference>
  const ticket = linearTicketId(href)
  if (ticket)
    return (
      <LinearTicketLink
        {...props}
        identifier={ticket}
        href={href}
        onClick={onClick}
        target="_blank"
        rel="noreferrer noopener"
      >
        {children}
      </LinearTicketLink>
    )
  const anchor = (
    <a
      {...props}
      title={id ? undefined : props.title}
      href={destination}
      {...(internal ? {} : { target: '_blank', rel: 'noreferrer noopener' })}
      onClick={(event) => {
        onClick?.(event)
        if (destination) follow(event, destination)
      }}
      className="font-medium text-brand underline decoration-brand/60 underline-offset-3 hover:decoration-brand"
    >
      {id ? (
        <>
          <HarnessMark harness={session.harness} model={session.model} title /> {session.title}
        </>
      ) : (
        children
      )}
    </a>
  )
  return id ? (
    <SessionPreview title={session.title} facts={session.facts} pendingId={session.pendingId}>
      {anchor}
    </SessionPreview>
  ) : (
    anchor
  )
}

function ChatLink(props: ComponentProps<typeof Link>) {
  const url = props.title === CITATION_MARKER ? sourceUrl(props.href) : undefined
  if (!url || linearTicketId(url.href) || linkedSessionId(url.href, window.location.href)) return <Link {...props} />
  const label = typeof props.children === 'string' && props.children.trim() ? props.children.trim() : url.hostname
  return <Citation url={url} label={label} />
}

const COMPONENTS: StreamdownTextComponents = { a: Link }
const CHAT_COMPONENTS: StreamdownTextComponents = { a: ChatLink }

const markdownOptions = {
  plugins: STREAMDOWN_PLUGINS,
  remarkPlugins: [...Object.values(defaultRemarkPlugins), linearTicketReferences],
  components: COMPONENTS,
  shikiTheme: ['github-light', 'github-dark'],
  controls: STREAMDOWN_CONTROLS,
  lineNumbers: false,
} satisfies StreamdownProps

export function MarkdownText() {
  return (
    <StreamdownTextPrimitive {...markdownOptions} rehypePlugins={REHYPE_PLUGINS} containerClassName="ask-markdown" />
  )
}

export function ChatMarkdownText() {
  return (
    <StreamdownTextPrimitive
      {...markdownOptions}
      components={CHAT_COMPONENTS}
      rehypePlugins={REHYPE_PLUGINS}
      containerClassName="ask-markdown"
    />
  )
}

/** Remote text can contain Markdown. Ignore embedded HTML and use the same link policy as chat answers. */
export function ToolMarkdown({ children, lineNumbers = false }: { children: string; lineNumbers?: boolean }) {
  return (
    <Streamdown
      {...markdownOptions}
      lineNumbers={lineNumbers}
      mode="static"
      skipHtml
      rehypePlugins={REHYPE_PLUGINS.slice(1)}
      className="ask-markdown tool-markdown"
    >
      {children}
    </Streamdown>
  )
}
