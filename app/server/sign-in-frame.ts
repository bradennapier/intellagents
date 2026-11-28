/** @packageDocumentation Draw the same sign-in panel before the browser has an app session. */
import appearance from '../shared/appearance.css?raw'
import signIn from './sign-in.css?raw'

export const signInStyles = appearance + signIn

/**
 * The site icon links of every sign-in document.
 * - The explorer serves these paths without a sign-in (`PUBLIC_ICON_PATHS` in `explorer/lib/app.mjs`). Keep both lists equal.
 */
export const siteIconLinks =
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png">'

export function signInFrame(content: string) {
  return `<main class="auth-stage"><section class="auth-panel">
    <div class="auth-wordmark"><span class="signal-mark" aria-hidden="true"></span>intelligents</div>
    <div class="auth-content">${content}</div></section></main>`
}
