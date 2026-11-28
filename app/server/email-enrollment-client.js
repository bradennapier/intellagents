/** @packageDocumentation Create the first key after Gmail verification, then open the regular passkey sign-in page. */
const create = document.getElementById('create')
const status = document.getElementById('status')
async function post(path, body) {
  const response = await fetch('/auth/enroll/' + path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const details = await response.json().catch(() => null)
    throw new Error(details?.error || 'Setup could not finish. Start setup again or use your saved passkey.')
  }
  return response
}
if (
  window.isSecureContext &&
  window.PublicKeyCredential?.parseCreationOptionsFromJSON &&
  PublicKeyCredential.prototype.toJSON
) {
  create.disabled = false
  create.addEventListener('click', async () => {
    create.disabled = true
    status.textContent = 'Follow the instructions on your device.'
    try {
      const options = await (await post('options', {})).json()
      const key = await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
      })
      if (!(key instanceof PublicKeyCredential)) throw new Error('Your device did not create a passkey. Try again.')
      await post('save', { response: key.toJSON() })
      location.replace(create.dataset.next)
    } catch (error) {
      status.textContent =
        error instanceof DOMException
          ? 'Your device did not finish. Try again or choose a sign-in method.'
          : error instanceof TypeError
            ? 'The connection closed. Try signing in with your passkey. If it was not saved, start setup again.'
            : error.message
      create.disabled = false
    }
  })
} else {
  status.textContent = 'This browser cannot create a passkey here. Choose a sign-in method below.'
}
