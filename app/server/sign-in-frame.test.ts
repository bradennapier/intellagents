import { createContext, runInContext, Script } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { passkeyLoginScript } from './explorer-passkeys'
import { localFormScript } from './local-sign-in'
import { signInTransitionScript } from './sign-in-frame'

const ORIGIN = 'http://localhost:7317'

type Listener = (event: unknown) => void

/**
 * Runs {@link signInTransitionScript} as a sign-in page on {@link ORIGIN} and returns its `pageswap` listeners.
 * @param navigationApi false for a browser with no `NavigationActivation` interface.
 * @param runs how many scripts in the page start with the handler.
 */
function pageswapListeners({ navigationApi = true, runs = 1 } = {}): Listener[] {
  const listeners: Listener[] = []
  const context = createContext({
    URL,
    location: new URL(`${ORIGIN}/auth/login`),
    addEventListener: (type: string, listener: Listener) => {
      if (type === 'pageswap') listeners.push(listener)
    },
    ...(navigationApi ? { NavigationActivation: class NavigationActivation {} } : {}),
  })
  for (let run = 0; run < runs; run += 1) runInContext(signInTransitionScript, context)
  return listeners
}

/**
 * A `pageswap` event with a view transition. `skipTransition` rejects `ready` as a browser does, so a missing catch fails the test run as an unhandled rejection.
 */
function swapTo(url: string | null) {
  let reject: (reason: Error) => void = () => {}
  const transition = {
    skipped: 0,
    ready: new Promise<void>((_resolve, fail) => {
      reject = fail
    }),
    skipTransition() {
      transition.skipped += 1
      reject(new Error('AbortError: Transition was skipped'))
    },
  }
  return { transition, event: { viewTransition: transition, activation: url === null ? null : { entry: { url } } } }
}

const send = (listeners: readonly Listener[], event: unknown) => {
  for (const listener of listeners) listener(event)
}

describe('signInTransitionScript', () => {
  it('keeps the transition to another sign-in page', () => {
    const { transition, event } = swapTo(`${ORIGIN}/auth/passkey/login?return=%2F`)
    send(pageswapListeners(), event)
    expect(transition.skipped).toBe(0)
  })

  it.each([`${ORIGIN}/`, `${ORIGIN}/settings?x=1`, 'https://example.com/auth/login', null])(
    'skips the transition to %s and catches the rejected ready promise',
    async (url) => {
      const { transition, event } = swapTo(url)
      send(pageswapListeners(), event)
      expect(transition.skipped).toBe(1)
      await expect(transition.ready).rejects.toThrow('Transition was skipped')
    },
  )

  it('does nothing when the browser starts no transition', () => {
    expect(() => send(pageswapListeners(), { viewTransition: null, activation: null })).not.toThrow()
  })

  it('keeps the transition in a browser with no NavigationActivation interface', () => {
    const { transition, event } = swapTo(null)
    send(pageswapListeners({ navigationApi: false }), event)
    expect(transition.skipped).toBe(0)
  })

  it('runs twice in one page with no error, as on the password page', () => {
    const listeners = pageswapListeners({ runs: 2 })
    const { transition, event } = swapTo(`${ORIGIN}/`)
    send(listeners, event)
    expect(listeners).toHaveLength(2)
    expect(transition.skipped).toBe(2)
  })

  it('starts each sent sign-in script, and each still compiles', () => {
    for (const script of [localFormScript, passkeyLoginScript]) {
      expect(script.startsWith(signInTransitionScript)).toBe(true)
      expect(() => new Script(script)).not.toThrow()
    }
  })
})
