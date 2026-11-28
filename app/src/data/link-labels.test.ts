import { describe, expect, it } from 'vitest'
import { SITE_ORIGIN } from '../site-origin'
import { linkedSessionId, sessionLinkTitle } from './link-labels'

const id = '3b64d766-1f2e-4a5b-9c7d-0e1f2a3b4c5d'

describe('session link names', () => {
  it('resolves new, persisted, encoded, and node targets without changing their URLs', () => {
    for (const href of [
      `/session/${id}`,
      `${SITE_ORIGIN}/#/session/${id}?part=p1`,
      `/app/session/${id}`,
    ])
      expect(linkedSessionId(href)).toBe(id)
    expect(linkedSessionId('/session/root?node=subagent-1&part=p1')).toBe('subagent-1')
    expect(linkedSessionId('/session/a%2Fb')).toBe('a/b')
    expect(linkedSessionId('/session/%ZZ')).toBeUndefined()
  })
  it('does not read titles for another site or a non-session destination', () => {
    for (const href of [
      `https://example.com/session/${id}`,
      '/sessions',
      '/classic/#/session/a',
      'javascript:alert(1)',
      '#session',
    ])
      expect(linkedSessionId(href)).toBeUndefined()
  })
  it('gives real titles priority and never shows an ID fallback', () => {
    expect(sessionLinkTitle(id, 'Stored title', 'Older title')).toBe('Stored title')
    expect(sessionLinkTitle(id, '', 'Useful title')).toBe('Useful title')
    for (const label of [id, id.slice(0, 8), `Session ${id.slice(0, 8)}`, 'Session', '(no prompt)', '  '])
      expect(sessionLinkTitle(id, undefined, label)).toBe('Untitled session')
    expect(sessionLinkTitle('wf_123')).toBe('Workflow run')
    expect(sessionLinkTitle(id, '  Read\n the tests ')).toBe('Read the tests')
  })
})
