/**
 * @packageDocumentation
 * Keyboard shortcuts of the Ask dock. They work only while focus is inside the dock (`target`), so they never take a key from the page.
 * <agent>
 * - `Escape` stops a running reply only. While no reply runs it stays with the dock dialog, which closes the sheet (`shell/dock/Dock.tsx`).
 * - The hint under the composer (`Thread.tsx` `ShortcutHint`) lists {@link AskHotkey}. Change both together.
 * </agent>
 */
import { useAui, useAuiState } from '@assistant-ui/react'
import { useHotkey } from '@tanstack/react-hotkeys'
import type { RefObject } from 'react'

/** The Ask shortcuts. TanStack Hotkeys reads `Mod` as Cmd on macOS and Ctrl elsewhere. */
export const AskHotkey = {
  /** Start a new thread and put focus in the composer. The same key as ChatGPT and T3 Code. */
  NewThread: 'Mod+Shift+O',
  /** Stop the reply that runs. */
  Stop: 'Escape',
} as const

/** Puts focus in the composer of the dock that holds `root`. */
export function focusComposer(root: HTMLElement | null): void {
  root?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
}

export function AskShortcuts({ root }: { root: RefObject<HTMLElement | null> }) {
  const aui = useAui()
  const running = useAuiState((state) => state.thread.isRunning)
  useHotkey(
    AskHotkey.NewThread,
    () => {
      aui.threads.switchToNewThread()
      requestAnimationFrame(() => focusComposer(root.current))
    },
    { target: root, meta: { name: 'New thread' } },
  )
  useHotkey(AskHotkey.Stop, () => aui.thread.cancelRun(), {
    target: root,
    enabled: running,
    meta: { name: 'Stop the reply' },
  })
  return null
}
