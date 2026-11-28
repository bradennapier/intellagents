import { type KeyboardEvent, useRef } from 'react'
import { SAVED_TABS, SavedTab } from '../search'

/** The visible name of each tab. The page title uses it too ("Saved: Dashboards"). */
export const TAB_LABEL: Record<SavedTab, string> = {
  [SavedTab.Notes]: 'Notes',
  [SavedTab.Tags]: 'Tags',
  [SavedTab.Dashboards]: 'Dashboards',
}

/** Id of a tab button. The tab panel names itself with `aria-labelledby` on this id. */
export const tabId = (tab: SavedTab) => `saved-tab-${tab}`

/** Chrome 150+ moves focus between the tabs by itself with `focusgroup`. Other browsers get the arrow-key fallback below. */
const nativeFocusgroup = typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'focusGroup')

const ArrowKey = { Next: 'ArrowRight', Previous: 'ArrowLeft', First: 'Home', Last: 'End' } as const

interface SavedTabsProps {
  value: SavedTab
  /** Item count per tab. Absent while the count loads. */
  counts: Partial<Record<SavedTab, number>>
  onSelect: (tab: SavedTab) => void
}

/**
 * The tablist of the Saved page. Selection follows activation, not focus: a tab change writes the URL.
 *
 * <agent>
 * - `focusgroup="tablist nomemory"` gives arrow keys and the `tab` roles in Chrome 150+. The explicit `role` attributes cover other browsers, because the focusgroup polyfill is not installed.
 * - `focusgroupstart` must stay on the selected tab, so focus that enters the group lands on it.
 * - Style the selected tab from `aria-selected` only (`saved.css`).
 * </agent>
 */
export function SavedTabs({ value, counts, onSelect }: SavedTabsProps) {
  const listRef = useRef<HTMLDivElement>(null)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
    const current = buttons.findIndex((button) => button === document.activeElement)
    if (current < 0) return
    const next =
      event.key === ArrowKey.Next
        ? (current + 1) % buttons.length
        : event.key === ArrowKey.Previous
          ? (current - 1 + buttons.length) % buttons.length
          : event.key === ArrowKey.First
            ? 0
            : event.key === ArrowKey.Last
              ? buttons.length - 1
              : -1
    if (next < 0) return
    event.preventDefault()
    buttons[next]?.focus()
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Saved items"
      {...({ focusgroup: 'tablist nomemory' } as Record<string, string>)}
      onKeyDown={nativeFocusgroup ? undefined : onKeyDown}
      className="saved-tablist flex gap-1 overflow-x-auto"
    >
      {SAVED_TABS.map((tab) => {
        const selected = tab === value
        const count = counts[tab]
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            id={tabId(tab)}
            aria-selected={selected}
            {...(selected ? { focusgroupstart: '' } : {})}
            tabIndex={nativeFocusgroup ? undefined : selected ? 0 : -1}
            onClick={() => onSelect(tab)}
            className="saved-tab inline-flex h-7 flex-none items-center gap-1.5 px-2 text-md font-medium text-muted-foreground hover:text-foreground"
          >
            {TAB_LABEL[tab]}
            <span
              className="saved-count text-sm font-normal text-muted-foreground tabular-nums"
              aria-hidden={count === undefined}
            >
              {count ?? '–'}
            </span>
          </button>
        )
      })}
    </div>
  )
}
