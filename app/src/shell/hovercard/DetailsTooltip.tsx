/** @packageDocumentation Pointer and keyboard previews for links and controls. */
import { Tooltip } from 'radix-ui'
import { type ReactElement, type ReactNode, useState } from 'react'

export function DetailsTooltip({
  trigger,
  children,
  className = '',
}: {
  trigger: ReactElement
  children: ReactNode
  className?: string
}) {
  const [container, setContainer] = useState<HTMLDialogElement | null>(null)
  return (
    <span className="details-tooltip-anchor" ref={(node) => setContainer(node?.closest('dialog') ?? null)}>
      <Tooltip.Provider delayDuration={350}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>{trigger}</Tooltip.Trigger>
          <Tooltip.Portal container={container}>
            <Tooltip.Content
              className={`details-tooltip ${className}`}
              side="bottom"
              align="start"
              sideOffset={6}
              collisionPadding={12}
            >
              {children}
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </span>
  )
}
