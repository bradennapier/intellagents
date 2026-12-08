import { describe, expect, it } from 'vitest'
import { ProjectSort } from './search'
import {
  draftFrom,
  noFolderText,
  sortProjects,
  splitFolder,
  isChanged,
  mergePrefixes,
  parsePrefixes,
  repoLabel,
  RepoSource,
  repoSource,
  SettingsField,
  type SettingsDraft,
  templateFromTicketLink,
  ticketExample,
  validateDraft,
  withoutOwnSettings,
  withSavedItem,
  summaryLine,
} from './projects-model'
import { DEFAULTS_NEED_PREFIX, ProjectKey } from '../../../shared/contract'

const draft = (patch: Partial<SettingsDraft> = {}): SettingsDraft => ({
  alias: '',
  repo_url: '',
  ticket_prefixes: ['ENG'],
  prefix_text: '',
  ticket_url: 'https://linear.app/acme/issue/{id}',
  ...patch,
})

describe('templateFromTicketLink', () => {
  it('replaces the ticket ID at the end of a pasted link', () => {
    expect(templateFromTicketLink('https://linear.app/acme/issue/SHOP-155')).toBe('https://linear.app/acme/issue/{id}')
    expect(templateFromTicketLink('  https://linear.app/acme/issue/shop-155/ ')).toBe(
      'https://linear.app/acme/issue/{id}',
    )
  })

  it('drops a Linear title slug after the ID', () => {
    expect(templateFromTicketLink('https://linear.app/acme/issue/SHOP-155/fix-the-login')).toBe(
      'https://linear.app/acme/issue/{id}',
    )
  })

  it('offers nothing for a template or a link without a ticket ID', () => {
    expect(templateFromTicketLink('https://linear.app/acme/issue/{id}')).toBeUndefined()
    expect(templateFromTicketLink('https://linear.app/acme/issue/')).toBeUndefined()
    expect(templateFromTicketLink('')).toBeUndefined()
  })
})

describe('parsePrefixes and mergePrefixes', () => {
  it('splits on spaces and commas and changes to upper case', () => {
    expect(parsePrefixes(' eng, pro  ops,,')).toEqual(['ENG', 'PRO', 'OPS'])
    expect(parsePrefixes(' , ')).toEqual([])
  })

  it('keeps the input order and removes duplicates', () => {
    expect(mergePrefixes(['ENG', 'PRO'], 'eng ops')).toEqual(['ENG', 'PRO', 'OPS'])
  })
})

describe('isChanged', () => {
  it('ignores case, outer spaces and a pending duplicate', () => {
    const saved = draft()
    expect(isChanged(draft({ ticket_url: ' https://linear.app/acme/issue/{id} ', prefix_text: 'eng' }), saved)).toBe(
      false,
    )
  })

  it('counts pending chip text, a new order and a new URL', () => {
    const saved = draft({ ticket_prefixes: ['ENG', 'PRO'] })
    expect(isChanged(draft({ ticket_prefixes: ['ENG', 'PRO'], prefix_text: 'ops' }), saved)).toBe(true)
    expect(isChanged(draft({ ticket_prefixes: ['PRO', 'ENG'] }), saved)).toBe(true)
    expect(isChanged(draft({ ticket_prefixes: ['ENG', 'PRO'], repo_url: 'https://github.com/a/b' }), saved)).toBe(true)
  })
})

describe('validateDraft', () => {
  it('gives the parsed body for valid values', () => {
    expect(validateDraft(draft({ prefix_text: 'pro', alias: ' Shop ' })).input).toEqual({
      alias: 'Shop',
      repo_url: '',
      ticket_prefixes: ['ENG', 'PRO'],
      ticket_url: 'https://linear.app/acme/issue/{id}',
    })
  })

  it('gives the schema text next to each field and marks bad chips', () => {
    const check = validateDraft(
      draft({ repo_url: 'ftp://x', ticket_prefixes: ['ENG', 'E', '9AB'], ticket_url: 'https://x.dev/{id}/{id}' }),
    )
    expect(check.input).toBeUndefined()
    expect(check.errors[SettingsField.RepoUrl]).toBe('The repository URL must be empty or an http: or https: URL.')
    expect(check.errors[SettingsField.TicketPrefixes]).toBe(
      'Each ticket prefix must be 2 to 10 letters, for example ENG.',
    )
    expect(check.errors[SettingsField.TicketUrl]).toBe('The ticket link must contain {id} exactly one time.')
    expect([...check.badPrefixes]).toEqual([1, 2])
  })

  it('needs a prefix in the defaults card and not in a project form (F1)', () => {
    const empty = draft({ ticket_prefixes: [], prefix_text: '' })
    const check = validateDraft(empty, ProjectKey.Defaults)
    expect(check.input).toBeUndefined()
    expect(check.errors[SettingsField.TicketPrefixes]).toBe(DEFAULTS_NEED_PREFIX)
    expect(validateDraft(empty, 'e2e-repo').input?.ticket_prefixes).toEqual([])
  })
})

describe('ticketExample', () => {
  it('uses the first prefix', () => {
    expect(ticketExample(['SHOP', 'PRO'], 'https://linear.app/acme/issue/{id}')).toEqual({
      id: 'SHOP-155',
      url: 'https://linear.app/acme/issue/SHOP-155',
    })
  })

  it('gives nothing without a prefix or a usable template', () => {
    expect(ticketExample([], 'https://linear.app/acme/issue/{id}')).toBeUndefined()
    expect(ticketExample(['ENG'], 'javascript:alert({id})')).toBeUndefined()
    expect(ticketExample(['ENG'], 'https://x.dev/{id}/{id}')).toBeUndefined()
  })
})

describe('repoSource and repoLabel', () => {
  it('names where the URL comes from', () => {
    expect(repoSource({ repo_url: 'https://gitlab.com/a/b', detected_repo_url: 'https://github.com/a/b' })).toBe(
      RepoSource.Set,
    )
    expect(repoSource({ repo_url: '', detected_repo_url: 'https://github.com/a/b' })).toBe(RepoSource.Detected)
    expect(repoSource({ repo_url: '', detected_repo_url: '' })).toBe(RepoSource.None)
  })

  it('shortens a GitHub URL to owner/name', () => {
    expect(repoLabel('https://github.com/Acme/storefront.git')).toBe('Acme/storefront')
    expect(repoLabel('https://gitlab.com/team/app/')).toBe('gitlab.com/team/app')
  })

  it('reads the defaults without a repository', () => {
    expect(draftFrom({ ticket_prefixes: ['ENG'], ticket_url: '' }).repo_url).toBe('')
  })
})

describe('withSavedItem and withoutOwnSettings', () => {
  const item = {
    project: 'e2e-repo',
    sessions: 3,
    last_ts: '2026-11-17T10:00:00Z',
    detected_repo: 'a/e2e-repo',
    detected_repo_url: 'https://github.com/a/e2e-repo',
    repo_url: '',
    ticket_prefixes: [],
    ticket_url: '',
    configured: false,
    effective: {
      repo_url: 'https://github.com/a/e2e-repo',
      ticket_prefixes: ['ENG'],
      ticket_url: 'https://t.dev/{id}',
    },
  }
  const list = { defaults: { ticket_prefixes: ['ENG'], ticket_url: 'https://t.dev/{id}' }, projects: [item] }

  it('puts a saved row in place and keeps its counts', () => {
    const saved = {
      ...item,
      sessions: 0,
      last_ts: '',
      repo_url: 'https://x.dev/r',
      ticket_prefixes: ['QA'],
      configured: true,
      effective: { ...item.effective, repo_url: 'https://x.dev/r', ticket_prefixes: ['QA'] },
    }
    const next = withSavedItem(list, saved).projects[0]
    expect(next?.configured).toBe(true)
    expect(next?.effective.ticket_prefixes).toEqual(['QA'])
    expect(next?.sessions).toBe(3)
  })

  it('reads a saved * as the defaults', () => {
    expect(withSavedItem(list, { ...item, project: '*', ticket_prefixes: ['PRO'] }).defaults.ticket_prefixes).toEqual([
      'PRO',
    ])
  })

  it('gives a row the defaults and the detected repository after a delete', () => {
    const configured = {
      ...list,
      projects: [
        {
          ...item,
          repo_url: 'https://x.dev/r',
          configured: true,
          effective: { ...item.effective, repo_url: 'https://x.dev/r' },
        },
      ],
    }
    const next = withoutOwnSettings(configured, 'e2e-repo').projects[0]
    expect(next?.configured).toBe(false)
    expect(next?.effective).toEqual({
      repo_url: 'https://github.com/a/e2e-repo',
      ticket_prefixes: ['ENG'],
      ticket_url: 'https://t.dev/{id}',
    })
  })
})

describe('sortProjects', () => {
  const base = {
    detected_repo: '',
    detected_repo_url: '',
    repo_url: '',
    ticket_prefixes: [],
    ticket_url: '',
    configured: false,
    effective: { repo_url: '', ticket_prefixes: [], ticket_url: '' },
  }
  const items = [
    { ...base, project: 'beta', sessions: 5, last_ts: '2026-11-10T00:00:00Z', worktrees: 1, branches: 9 },
    { ...base, project: '', sessions: 50, last_ts: '2026-11-17T00:00:00Z', worktrees: 0, branches: 3 },
    { ...base, project: 'alpha', sessions: 5, last_ts: '', worktrees: 7, branches: 1 },
  ]
  const names = (sort: ProjectSort) => sortProjects(items, sort).map((item) => item.project)

  it('puts the newest first and a project with no sessions last', () => {
    expect(names(ProjectSort.LastActivity)).toEqual(['', 'beta', 'alpha'])
  })

  it('sorts counts largest first and keeps the order of equal counts', () => {
    expect(names(ProjectSort.Sessions)).toEqual(['', 'beta', 'alpha'])
    expect(names(ProjectSort.Worktrees)).toEqual(['alpha', 'beta', ''])
    expect(names(ProjectSort.Branches)).toEqual(['beta', '', 'alpha'])
  })

  it('sorts names A to Z, with "No project" by its display name', () => {
    expect(names(ProjectSort.Name)).toEqual(['alpha', 'beta', ''])
  })
})

describe('splitFolder and noFolderText', () => {
  it('keeps the last path part whole', () => {
    expect(splitFolder('/home/alex/projects/storefront')).toEqual({
      head: '/home/alex/projects',
      tail: '/storefront',
    })
    expect(splitFolder('/Users/me/app/')).toEqual({ head: '/Users/me', tail: '/app' })
    expect(splitFolder('C:\\code\\app')).toEqual({ head: 'C:\\code', tail: '\\app' })
    expect(splitFolder('/app')).toEqual({ head: '', tail: '/app' })
    expect(splitFolder('app')).toEqual({ head: '', tail: 'app' })
  })

  it('names the folders of the no-project row and the worktree sessions of a project', () => {
    const host = { folder: '', folders: 139, worktree_sessions: 4 }
    expect(noFolderText(host, '')).toBe('139 folders')
    expect(noFolderText(host, 'app')).toBe('Only in worktrees: 4 sessions')
    expect(noFolderText({ ...host, folder: '/x/app' }, 'app')).toBeUndefined()
    expect(noFolderText({ ...host, worktree_sessions: 0 }, 'app')).toBe('No folder stored')
  })

  it('shows a Markdown summary as one plain line, without its <details> block', () => {
    const text =
      'The shop **checkout** works again.\n\n- Fixed the [retry](https://example.test) rule.\n- Added `3` tests.\n\n<details>\n<summary>🔍 More</summary>\n\n- Hidden detail.\n\n</details>'
    expect(summaryLine(text)).toBe('The shop checkout works again. Fixed the retry rule. Added 3 tests.')
    expect(summaryLine('Start.\n<details><summary>Cut</summary>\n- no end tag')).toBe('Start.')
  })
})
