/** Id of the one polite live region of the shell (`AppShell`). It is in the page from load, so screen readers register it. */
export const STATUS_REGION_ID = 'shell-status'

let clearTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Announces a short status through the shell's polite live region, then clears it after a second.
 * - A small delay lets a focus-change announcement finish first.
 * - Use it for results that are not visible otherwise, such as a dock resize. Never for "Loading…".
 */
export function announce(message: string): void {
  const region = document.getElementById(STATUS_REGION_ID)
  if (!region) return
  clearTimeout(clearTimer)
  setTimeout(() => {
    region.textContent = message
    clearTimer = setTimeout(() => {
      region.textContent = ''
    }, 1000)
  }, 150)
}
