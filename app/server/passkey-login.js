/** @packageDocumentation Start passkey sign-in before the browser can load the app. */
const control = document.querySelector('#sign-in, #passkey-link')
const status = document.querySelector('#status, #passkey-status')
const preference = document.currentScript.dataset.preference
const supported =
  window.isSecureContext &&
  !!window.PublicKeyCredential?.parseRequestOptionsFromJSON &&
  !!window.PublicKeyCredential.prototype.toJSON

async function request(path, body) {
  const result = await fetch('/auth/passkey/' + path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (result.status === 429) throw new Error('Too many attempts. Wait a minute and try again.')
  if (!result.ok) throw new Error('Sign-in failed. Try again or choose another method.')
  return result
}

if (control && status) {
  if (supported && control instanceof HTMLAnchorElement) {
    try {
      if (localStorage.getItem(preference) === 'true') {
        const choices = control.parentElement
        choices.querySelector('.primary')?.classList.remove('primary')
        control.classList.add('provider', 'primary')
        choices.prepend(control)
      }
    } catch {
      /* The default sign-in choices work when browser storage is blocked. */
    }
  }
  if (control instanceof HTMLButtonElement) {
    control.disabled = !supported
    if (!supported) status.textContent = 'This browser cannot use a passkey here. Choose another sign-in method.'
  }
  if (supported)
    control.addEventListener('click', async (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      if (control.getAttribute('aria-disabled') === 'true') return
      control.setAttribute('aria-disabled', 'true')
      status.textContent = 'Follow the instructions on your device.'
      try {
        const options = await (await request('generate-authenticate-options', {})).json()
        const credential = await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
        })
        if (!credential) throw new Error('Your device did not return a passkey.')
        await request('verify-authentication', { response: credential.toJSON() })
        try {
          localStorage.setItem(preference, 'true')
        } catch {
          /* Continue sign-in when storage is blocked. */
        }
        // The server validates both return paths before rendering the control.
        const path =
          control instanceof HTMLAnchorElement
            ? new URL(control.href).searchParams.get('return')
            : control.dataset.return
        const next = new URL(path || '/', location.origin)
        location.replace(next.origin === location.origin ? next.href : '/')
      } catch (error) {
        status.textContent =
          error instanceof DOMException
            ? 'Your device did not complete sign-in. Try again or choose another method.'
            : error.message
        control.removeAttribute('aria-disabled')
      }
    })
}
