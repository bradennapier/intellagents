import type { ComponentPropsWithRef } from 'react'
import { Button } from '../../components/ui/button'
import { cn } from '../../lib/utils'

/**
 * An icon button of the Ask thread with a visible name on hover and focus.
 * - The name is a plain `title`: the app's HTML text tip shows it in the top layer and moves into the open dock dialog (`shell/tip/text-tip.ts`).
 * - It replaces the Radix tooltip button of the assistant-ui registry. That tooltip rendered into `document.body`, under the modal dock (sheet and expanded modes), so it never showed there.
 */
export function IconButton({
  label,
  className,
  children,
  ...rest
}: ComponentPropsWithRef<typeof Button> & { label: string }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      className={cn('aui-button-icon ask-icon-button', className)}
      {...rest}
    >
      {children}
    </Button>
  )
}
