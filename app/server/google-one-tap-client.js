import { createAuthClient } from 'better-auth/client'
import { oneTapClient } from 'better-auth/client/plugins'

const button = document.querySelector('[data-google-client]')
const status = document.getElementById('google-status')
if (button && status) {
  const auth = createAuthClient({
    baseURL: location.origin + '/auth',
    plugins: [oneTapClient({ clientId: button.dataset.googleClient, autoSelect: false })],
  })
  auth
    .oneTap({
      nonce: button.dataset.challenge,
      button: {
        container: button,
        config: {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: 'continue_with',
          width: Math.min(400, Math.floor(button.parentElement.clientWidth)),
        },
      },
      fetchOptions: {
        onSuccess: ({ data }) => location.assign(data.next),
        onError: ({ error }) => {
          status.textContent = error.error || 'Google sign-in could not finish. Try again.'
        },
      },
    })
    .then(() => {
      status.textContent = ''
    })
    .catch(() => {
      status.textContent = 'Google sign-in could not load. Reload this page to try again.'
    })
}
