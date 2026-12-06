import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { LinkIcon } from 'lucide-react'
import { linkOutputSchema } from '../../../shared/contract'
import { CardTone, toneOf, ToolCard } from './ToolCard'
import { linkedSessionId } from '../../data/link-labels'
import { useSessionLink } from '../../data/session-links'
import { SessionPreview } from '../../shell/hovercard/SessionPreview'
import { HarnessMark } from '../../shell/agents/AgentMarks'
import { useFollowLink } from '../../shell/dock/follow-link'
import { matchInternalLink } from '../../shell/dock/link-matcher'

/**
 * Show the current destination title. App links use the same navigation as links in the answer.
 */
export const LinkToCard: ToolCallMessagePartComponent<{ view?: string; label?: string }, unknown> = (part) => {
  const link = linkOutputSchema.safeParse(part.result)
  const id = linkedSessionId(link.data?.url, window.location.href)
  const session = useSessionLink(id, link.data?.label ?? part.args.label)
  const label = id ? session.title : (link.data?.label ?? part.args.label ?? 'Explorer link')
  const follow = useFollowLink()
  const internal = link.data && matchInternalLink(link.data.url, window.location.href)
  const tone = toneOf(part)
  const anchor = link.success ? (
    <a
      href={link.data.url}
      {...(internal ? {} : { target: '_blank', rel: 'noreferrer noopener' })}
      onClick={(event) => {
        follow(event, link.data.url)
      }}
      className="truncate font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-3 hover:decoration-foreground"
    >
      {id ? (
        <>
          <HarnessMark harness={session.harness} model={session.model} title />{' '}
        </>
      ) : null}
      {label}
    </a>
  ) : null
  return (
    <ToolCard
      icon={LinkIcon}
      kind="Link"
      title={
        <>
          {id ? (
            <>
              <HarnessMark harness={session.harness} model={session.model} title />{' '}
            </>
          ) : null}
          {label}
        </>
      }
      tone={tone}
    >
      {anchor ? (
        id ? (
          <SessionPreview title={label} facts={session.facts} pendingId={session.pendingId}>
            {anchor}
          </SessionPreview>
        ) : (
          anchor
        )
      ) : (
        <span>{tone === CardTone.Failed ? 'The link could not be built.' : 'Building a link…'}</span>
      )}
    </ToolCard>
  )
}
