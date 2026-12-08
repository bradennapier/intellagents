import { describe, expect, it } from 'vitest'
import type { ProjectList } from '../../shared/contract'
import {
  NO_PROJECT_SETTINGS,
  parsePrRef,
  projectPath,
  projectSettings,
  prLabel,
  prUrl,
  repoUrl,
  safeHttpUrl,
  ticketUrl,
  hiddenProjects,
  projectLabel,
} from './project-links'

describe(safeHttpUrl.name, () => {
  it('keeps http and https URLs and refuses every other protocol', () => {
    expect(safeHttpUrl('https://linear.app/x')).toBe('https://linear.app/x')
    expect(safeHttpUrl('http://git.example/a')).toBe('http://git.example/a')
    for (const bad of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,x',
      'ftp://x',
      '/relative',
      '',
      null,
      undefined,
    ])
      expect(safeHttpUrl(bad)).toBeUndefined()
  })
})

describe(ticketUrl.name, () => {
  it('puts the encoded id into the template', () => {
    expect(ticketUrl({ ticket_url: 'https://linear.app/acme/issue/{id}' }, 'SHOP-142')).toBe(
      'https://linear.app/acme/issue/SHOP-142',
    )
    expect(ticketUrl({ ticket_url: 'https://t.example/?q={id}' }, 'A B&C')).toBe('https://t.example/?q=A%20B%26C')
  })
  it('gives no link without a template, without {id} or with an unsafe template', () => {
    expect(ticketUrl({ ticket_url: '' }, 'SHOP-1')).toBeUndefined()
    expect(ticketUrl({ ticket_url: 'https://t.example/' }, 'SHOP-1')).toBeUndefined()
    expect(ticketUrl({ ticket_url: 'javascript:alert("{id}")' }, 'SHOP-1')).toBeUndefined()
  })
})

describe(prUrl.name, () => {
  it('links owner/repo#123 to the GitHub pull request', () => {
    expect(prUrl('Acme/storefront#126')).toBe('https://github.com/Acme/storefront/pull/126')
    expect(prUrl('not a ref')).toBeUndefined()
    expect(prUrl('a/b#x')).toBeUndefined()
  })
})

describe(parsePrRef.name, () => {
  it('refuses each ref form that GitHub cannot have (F7)', () => {
    const refused = [
      '../..#1',
      'evil.example/x#1',
      '-/-#0',
      'owner/repo#0',
      'owner/repo#007',
      'owner/.#5',
      'owner/..#5',
      '-owner/repo#5',
      'owner-/repo#5',
      'a--b/repo#5',
      `${'a'.repeat(40)}/repo#5`,
      'own er/repo#5',
      'owner/re po#5',
    ]
    for (const ref of refused) {
      expect(parsePrRef(ref), ref).toBeUndefined()
      expect(prUrl(ref), ref).toBeUndefined()
      expect(prLabel(ref, 'owner/repo'), ref).toBe('')
    }
  })
  it('accepts the forms of real refs', () => {
    expect(parsePrRef(`${'a'.repeat(39)}/repo#5`)).toEqual({ owner: 'a'.repeat(39), repo: 'repo', number: '5' })
    expect(parsePrRef('a-b/my.repo_x-y#12')).toEqual({ owner: 'a-b', repo: 'my.repo_x-y', number: '12' })
    expect(prUrl('Acme/.github#3')).toBe('https://github.com/Acme/.github/pull/3')
  })
})

describe(prLabel.name, () => {
  it('shortens a PR of the project repository and names the repository of another', () => {
    expect(prLabel('Acme/storefront#126', 'Acme/storefront')).toBe('#126')
    expect(prLabel('acme/Storefront#126', 'https://github.com/Acme/storefront.git')).toBe('#126')
    expect(prLabel('vercel/ai#22192', 'Acme/storefront')).toBe('ai#22192')
    expect(prLabel('vercel/ai#22192', '')).toBe('ai#22192')
    expect(prLabel('odd', 'x/y')).toBe('')
  })
})

const LIST: ProjectList = {
  defaults: { ticket_prefixes: ['SHOP', 'WX'], ticket_url: 'https://linear.app/acme/issue/{id}' },
  projects: [
    {
      project: 'storefront',
      sessions: 3,
      last_ts: '2026-11-17T00:00:00.000Z',
      detected_repo: 'Acme/storefront',
      detected_repo_url: 'https://github.com/Acme/storefront',
      repo_url: 'javascript:alert(1)',
      ticket_prefixes: [],
      ticket_url: '',
      configured: true,
      effective: {
        repo_url: 'javascript:alert(1)',
        ticket_prefixes: ['SHOP', 'WX'],
        ticket_url: 'https://linear.app/acme/issue/{id}',
      },
    },
  ],
}

describe(projectSettings.name, () => {
  it('gives the effective values of a listed project and the defaults for another', () => {
    expect(projectSettings(LIST, 'storefront')).toMatchObject({
      detected_repo: 'Acme/storefront',
      ticket_prefixes: ['SHOP', 'WX'],
    })
    expect(projectSettings(LIST, 'other')).toEqual({
      repo_url: '',
      ticket_prefixes: ['SHOP', 'WX'],
      ticket_url: LIST.defaults.ticket_url,
      detected_repo: '',
      alias: '',
    })
    expect(projectSettings(undefined, 'storefront')).toBe(NO_PROJECT_SETTINGS)
  })
  it('never turns a stored unsafe repository URL into a link', () =>
    expect(repoUrl(projectSettings(LIST, 'storefront'))).toBeUndefined())
})

describe(projectLabel.name, () => {
  it('shows the alias with the project name as the tooltip, and the name alone with no alias', () => {
    expect(projectLabel('storefront', 'Shop')).toEqual({ text: 'Shop', title: 'storefront' })
    expect(projectLabel('storefront', '')).toEqual({ text: 'storefront', title: undefined })
    expect(projectLabel('', 'Scratch')).toEqual({ text: 'Scratch', title: 'No project' })
  })
  it('lists the hidden projects of the list only', () => {
    const list = { ...LIST, projects: LIST.projects.map((item, index) => ({ ...item, hidden: index === 0 })) }
    expect(hiddenProjects(list)).toEqual([LIST.projects[0]?.project])
    expect(hiddenProjects(undefined)).toEqual([])
  })
})

describe(projectPath.name, () => {
  it('encodes the name and writes the "no project" row as (none)', () => {
    expect(projectPath('a b/c')).toBe('/api/ai/projects/a%20b%2Fc')
    expect(projectPath('')).toBe('/api/ai/projects/(none)')
    expect(projectPath('*')).toBe('/api/ai/projects/*')
  })
})
