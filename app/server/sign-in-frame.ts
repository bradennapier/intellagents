/** @packageDocumentation Draw the same sign-in panel before the browser has an app session. */
import appearance from '../shared/appearance.css?raw'
import signIn from './sign-in.css?raw'

export const signInStyles = appearance + signIn

/**
 * The first lines of each sign-in script that can lead into the app: `localFormScript` (`local-sign-in.ts`) and the sent passkey script (`passkeyLoginScript` in `explorer-passkeys.ts`).
 * - `sign-in.css` opts each sign-in page in to cross-document view transitions (`@view-transition`), for the morph between sign-in pages. The app does not opt in.
 * - Without this, the browser aborted the transition from a sign-in page into the app, and the app logged "Uncaught (in promise) InvalidStateError: Transition was aborted because of invalid state. ViewTransition opt-in disabled" after each sign-in.
 * - The `pageswap` listener skips the transition when the destination is not an `/auth/` page of this origin, or is unknown. It catches `ready`, which the skip rejects with an `AbortError`.
 * - A browser with no `NavigationActivation` API (Safari before 26.2) cannot name the destination. It keeps its transition, as before.
 * - The sign-in CSP allows no inline script, so this text goes in front of each sent script.
 *
 * <agent>
 * - Declare no global name in this text. The password page loads both scripts into one global scope, so the listener runs twice there (harmless), and a second top-level `const` would stop the passkey script.
 * - It relies on app return paths outside `/auth/` (`localReturnPath` in `explorer-sign-in.ts`). Tests: `sign-in-frame.test.ts`.
 * </agent>
 */
export const signInTransitionScript = `addEventListener('pageswap', (event) => {
  const transition = event.viewTransition
  if (!transition || typeof NavigationActivation === 'undefined') return
  const url = event.activation?.entry?.url
  const target = url ? new URL(url) : null
  if (target && target.origin === location.origin && target.pathname.startsWith('/auth/')) return
  transition.skipTransition()
  transition.ready.catch(() => {})
})
`

/**
 * The site icon links of every sign-in document.
 * - The explorer serves these paths without a sign-in (`PUBLIC_ICON_PATHS` in `explorer/lib/app.mjs`). Keep both lists equal.
 */
export const siteIconLinks =
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png">'

export function signInFrame(content: string) {
  return `<main class="auth-stage"><section class="auth-panel">
    <div class="auth-wordmark"><span class="signal-mark" aria-hidden="true"></span>intellagents</div>
    <div class="auth-content">${content}</div></section></main>`
}
