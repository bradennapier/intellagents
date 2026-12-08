/**
 * @packageDocumentation
 * The small menu of a dashboard, a widget or a list card (modern-web-guidance "menu"). It took over `saved/components/PanelMenu.tsx`.
 * - Desktop: a popover below its trigger. The trigger is a command invoker (`commandfor`, `command="toggle-popover"`).
 * - Phone ({@link usePhone}): the shared bottom sheet with one row per item.
 * - An item with `checked` is a toggle (`menuitemcheckbox`). Other items are actions (`menuitem`).
 *
 * <agent>
 * - `focusgroup="menu nomemory"` gives the arrow keys in the newest Chrome. The class `panel-menu` keeps the open and close motion of `shell/motion.css`.
 * - Focus moves into the menu only after a keyboard open (Enter, Space or ArrowDown on the trigger).
 * </agent>
 */
import './action-menu.css'
import { CheckIcon, type LucideIcon, MoreHorizontalIcon } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, type ToggleEvent, useId, useRef, useState } from 'react'
import { usePhone } from '../../shell/phone'
import { Sheet, SheetSize } from '../../shell/sheet/Sheet'

export interface MenuItem {
  label: string
  onSelect: () => void
  /**
   * A toggle: shows a check mark when true. Absent for an action.
   */
  checked?: boolean
  /**
   * A change that deletes or removes: the danger color.
   */
  danger?: boolean
  disabled?: boolean
  icon?: LucideIcon
}

interface ActionMenuProps {
  /**
   * The accessible name and the tooltip of the trigger.
   */
  label: string
  /**
   * The sheet title on a phone.
   */
  title: string
  items: readonly (MenuItem | false | null | undefined)[]
  /**
   * The trigger content. Absent: the "more" icon.
   */
  trigger?: ReactNode
  /**
   * A text trigger (`text-button`) in place of an icon button.
   */
  textTrigger?: boolean
}

const shown = (items: ActionMenuProps['items']): MenuItem[] => items.filter((item): item is MenuItem => !!item)

export function ActionMenu(props: ActionMenuProps) {
  if (usePhone()) return <SheetMenu {...props} />
  return <PopoverMenu {...props} />
}

function TriggerContent({
  trigger,
  textTrigger,
  label,
}: {
  trigger?: ReactNode | undefined
  textTrigger?: boolean | undefined
  label: string
}) {
  if (trigger) return <>{trigger}</>
  return textTrigger ? <span>{label}</span> : <MoreHorizontalIcon aria-hidden />
}

function SheetMenu({ label, title, items, trigger, textTrigger }: ActionMenuProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={textTrigger ? 'text-button dash-menu-trigger' : 'icon-button dash-menu-trigger'}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <TriggerContent trigger={trigger} textTrigger={textTrigger} label={label} />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title} size={SheetSize.Content}>
        <ul className="sheet-list">
          {shown(items).map((item) => (
            <li key={item.label}>
              <button
                type="button"
                className="sheet-row panel-menu-row"
                disabled={item.disabled}
                data-danger={item.danger || undefined}
                {...(item.checked !== undefined ? { 'aria-pressed': item.checked } : {})}
                onClick={() => {
                  item.onSelect()
                  setOpen(false)
                }}
              >
                {item.checked !== undefined ? (
                  <CheckIcon aria-hidden />
                ) : item.icon ? (
                  <item.icon aria-hidden />
                ) : (
                  <span aria-hidden="true" className="panel-menu-blank" />
                )}
                <span>{item.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    </>
  )
}

function PopoverMenu({ label, items, trigger, textTrigger }: ActionMenuProps) {
  const menuId = useId()
  const triggerId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const enterOnOpen = useRef(false)
  const [open, setOpen] = useState(false)

  const onToggle = (event: ToggleEvent<HTMLDivElement>) => {
    const opened = event.newState === 'open'
    setOpen(opened)
    if (opened && enterOnOpen.current) menuRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    enterOnOpen.current = false
  }
  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') enterOnOpen.current = true
    if (event.key !== 'ArrowDown') return
    event.preventDefault()
    if (menuRef.current?.matches(':popover-open'))
      menuRef.current.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    else {
      enterOnOpen.current = true
      triggerRef.current?.click()
    }
  }
  const pick = (item: MenuItem, fromPointer: boolean) => {
    menuRef.current?.hidePopover()
    triggerRef.current?.focus({ focusVisible: !fromPointer } as FocusOptions)
    item.onSelect()
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={textTrigger ? 'text-button dash-menu-trigger' : 'icon-button dash-menu-trigger'}
        aria-label={trigger || !textTrigger ? label : undefined}
        title={textTrigger ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onTriggerKeyDown}
        {...({ commandfor: menuId, command: 'toggle-popover' } as Record<string, string>)}
      >
        <TriggerContent trigger={trigger} textTrigger={textTrigger} label={label} />
      </button>
      <div ref={menuRef} id={menuId} popover="auto" className="panel-menu dash-menu" onToggle={onToggle}>
        <div aria-labelledby={triggerId} role="menu" {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}>
          {shown(items).map((item) => (
            <button
              key={item.label}
              type="button"
              role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={item.checked}
              disabled={item.disabled}
              data-danger={item.danger || undefined}
              data-action={item.checked === undefined || undefined}
              onClick={(event) => pick(item, event.detail > 0)}
            >
              {item.checked === undefined && item.icon ? <item.icon aria-hidden /> : null}
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
