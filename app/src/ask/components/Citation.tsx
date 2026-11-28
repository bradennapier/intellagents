/** Inline source preview. The card fetches no content from the cited site. @packageDocumentation */
import { useAuiState } from '@assistant-ui/react'
import { ExternalLinkIcon, Globe2Icon } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useFollowLink } from '../../shell/dock/follow-link'
import { matchInternalLink } from '../../shell/dock/link-matcher'
import { findCitationSource } from './citation-source'
import neonMark from './neon-mark.svg'
import './citation.css'

function SiteIcon({ host }: { host: string }) {
  if (['neon.tech', 'neon.com'].some((domain) => host === domain || host.endsWith(`.${domain}`)))
    return <img src={neonMark} alt="" />
  return <Globe2Icon aria-hidden />
}

export function Citation({ url, label }: { url: URL; label: string }) {
  const content = useAuiState((state) => state.message.content)
  const source = useMemo(
    () =>
      findCitationSource(
        content.flatMap((part) => (part.type === 'tool-call' && !part.isError ? [part.result] : [])),
        url.href,
      ),
    [content, url.href],
  )
  const title = source?.title ?? label
  const host = url.hostname.replace(/^www\./, '')
  const internal = !!matchInternalLink(url.href, window.location.href)
  const follow = useFollowLink()
  const titleId = useId()
  const [open, setOpen] = useState(false)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const pinned = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const card = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const cancelHide = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  const leave = () => {
    cancelHide()
    timer.current = setTimeout(() => {
      if (!pinned.current && !card.current?.contains(document.activeElement)) setOpen(false)
    }, 200)
  }
  const dismiss = () => {
    pinned.current = false
    cancelHide()
    setOpen(false)
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss()
        else {
          pinned.current = true
          setOpen(true)
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="ask-citation"
          aria-label={`Preview source: ${title} (${host})`}
          ref={(node) => {
            trigger.current = node
            if (node) setContainer(node.closest('dialog'))
          }}
          onClick={(event) => {
            if (open && !pinned.current) {
              event.preventDefault()
              pinned.current = true
              card.current?.querySelector('a')?.focus()
            }
          }}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') {
              cancelHide()
              setOpen(true)
            }
          }}
          onPointerLeave={leave}
        >
          <SiteIcon host={host} />
          {host}
        </button>
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Content
          ref={card}
          className="ask-citation-card"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-labelledby={titleId}
          onPointerEnter={cancelHide}
          onPointerLeave={leave}
          onInteractOutside={dismiss}
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (card.current?.contains(document.activeElement)) trigger.current?.focus()
            dismiss()
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            if (!pinned.current) event.preventDefault()
          }}
        >
          <span className="ask-citation-site">
            <SiteIcon host={host} />
            {host}
          </span>
          <a
            id={titleId}
            href={url.href}
            target={internal ? undefined : '_blank'}
            rel={internal ? undefined : 'noopener noreferrer'}
            onClick={(event) => {
              follow(event, url.href)
              dismiss()
            }}
          >
            {title}
            <ExternalLinkIcon aria-hidden />
          </a>
          <span className="ask-citation-url">{url.href}</span>
          {source?.description && <p>{source.description}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
