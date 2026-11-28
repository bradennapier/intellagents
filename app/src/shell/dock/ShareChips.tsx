import { CheckIcon, FilterIcon, type LucideIcon, MapPinIcon, TargetIcon, XIcon } from 'lucide-react'
import { useGlobalFilters } from '../../data/client'
import { clearAgentFocus, usePageContext } from '../agent-context'
import { describeFilters } from '../filters'
import { usePageName } from '../focus'
import { ShareKey, toggleShare, useShare } from './dock-store'

const SHARED_TITLE = 'Ask receives this'
const HIDDEN_TITLE = 'Hidden from Ask'

interface ShareToggleProps {
  on: boolean
  onToggle: () => void
  icon: LucideIcon
  /** Read before the label by a screen reader, for example "Filters". */
  name: string
  label: string
}

/**
 * One share toggle (modern-web-guidance "toolbar": `aria-pressed`, the label never changes).
 * - Both looks come from `[aria-pressed]` in `dock.css`: pressed shows an accent check mark and normal text, not pressed shows muted text and no check mark.
 */
function ShareToggle({ on, onToggle, icon: Icon, name, label }: ShareToggleProps) {
  return (
    <button
      type="button"
      className="context-chip share-toggle"
      aria-pressed={on}
      title={on ? SHARED_TITLE : HIDDEN_TITLE}
      onClick={onToggle}
    >
      <CheckIcon aria-hidden className="share-check" />
      <Icon aria-hidden />
      <span>
        <span className="visually-hidden">{name}: </span>
        {label}
      </span>
    </button>
  )
}

/**
 * The context chips above the composer: the filters and the page are share toggles; the "Ask about this" focus is removable.
 * The focus belongs to the page, so with the page chip off it shows as hidden too.
 * @see {@link buildChatContext} in `request-context.ts` for what each chip adds to the request.
 */
export function ShareChips() {
  const filters = useGlobalFilters()
  const context = usePageContext()
  const share = useShare()
  const page = usePageName()
  const pageOn = share[ShareKey.Page]
  return (
    <div role="group" aria-label="Context that Ask receives" className="dock-chips share-chips">
      <ShareToggle
        on={share[ShareKey.Filters]}
        onToggle={() => toggleShare(ShareKey.Filters)}
        icon={FilterIcon}
        name="Filters"
        label={describeFilters(filters)}
      />
      <ShareToggle on={pageOn} onToggle={() => toggleShare(ShareKey.Page)} icon={MapPinIcon} name="Page" label={page} />
      {context.focus ? (
        <span
          className="context-chip focus-chip"
          data-hidden={pageOn ? undefined : ''}
          title={pageOn ? SHARED_TITLE : HIDDEN_TITLE}
        >
          <TargetIcon aria-hidden />
          <span>{context.focus.title}</span>
          <button type="button" aria-label={`Remove the focus ${context.focus.title}`} onClick={clearAgentFocus}>
            <XIcon aria-hidden className="size-3.5" />
          </button>
        </span>
      ) : null}
    </div>
  )
}
