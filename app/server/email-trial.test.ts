import { expect, test, vi } from 'vitest'
import { activeEmailTrialToken, emailTrialTokens } from './email-trial'

const sites = ['https://app.example.test', 'https://app.example.test:8445'] as const

function fixtureToken(origin: string, fields: Record<string, unknown> = {}) {
  const payload = Buffer.from(
    JSON.stringify({ origin, feature: 'EmailVerificationProtocol', expiry: 4102444800, ...fields }),
  )
  const header = Buffer.alloc(69)
  header[0] = 3
  header.writeUInt32BE(payload.length, 65)
  return Buffer.concat([header, payload]).toString('base64')
}

test('enables email verification only on its configured site and port', () => {
  const config = { [sites[1]]: fixtureToken(sites[1]) }
  expect(emailTrialTokens(config, sites).get(sites[1])?.token).toBe(config[sites[1]])
  expect(emailTrialTokens(undefined, sites).size).toBe(0)
  expect(() => emailTrialTokens(config, [sites[0]])).toThrow('EXPLORER_ORIGINS')
})

test('rejects invalid trial headers before the server starts', () => {
  expect(() => emailTrialTokens({ [sites[0]]: 'invalid\r\nheader' }, sites)).toThrow('trial token')
})

test('accepts first-party subdomain tokens only on the registered port', () => {
  const token = fixtureToken('https://example.test:443', { isSubdomain: true })
  expect([...emailTrialTokens({ [sites[0]]: token, [sites[1]]: token }, sites).keys()]).toEqual([sites[0]])
})

test('keeps the usual sign-in flow when the trial cannot run', () => {
  for (const token of [
    'AQIDBA==',
    fixtureToken(sites[1]),
    fixtureToken(sites[0], { expiry: 1 }),
    fixtureToken(sites[0], { feature: 'DifferentFeature' }),
    fixtureToken(sites[0], { isThirdParty: true }),
  ]) {
    expect(emailTrialTokens({ [sites[0]]: token }, sites).size).toBe(0)
  }
})

test('expires a trial while the server is running', () => {
  const expiry = Math.floor(Date.now() / 1000) + 60
  const token = fixtureToken(sites[0], { expiry })
  const tokens = emailTrialTokens({ [sites[0]]: token }, sites)
  expect(activeEmailTrialToken(tokens, sites[0])?.token).toBe(token)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiry * 1000)
  try {
    expect(activeEmailTrialToken(tokens, sites[0])).toBeUndefined()
  } finally {
    clock.mockRestore()
  }
})

test('hides setup for a third-party script token even when DevTools accepts its signature', () => {
  const token = fixtureToken('https://example.test', { isThirdParty: true, isSubdomain: true })
  const entries = (scriptOrigin: string) => ({ [sites[1]]: { token, scriptOrigin } })
  expect(emailTrialTokens(entries(sites[0]), sites).size).toBe(0)
  expect(emailTrialTokens(entries(sites[1]), sites).size).toBe(0)
  expect(() => emailTrialTokens(entries('https://elsewhere.test'), sites)).toThrow('EXPLORER_ORIGINS')
})
