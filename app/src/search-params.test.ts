import { describe, expect, it } from 'vitest'
import { validateAskSearch } from './ask/search'
import { validateSavedSearch } from './saved/search'
import { isTrueParam, parseSearch, stringifySearch } from './search-params'

describe('search codec', () => {
  it('keeps numeric-looking values as strings, as link_to writes them', () => {
    expect(parseSearch('?pr=123&project=2024&origin=all')).toEqual({ pr: '123', project: '2024', origin: 'all' })
    expect(stringifySearch({ pr: '123', project: '2024' })).toBe('?pr=123&project=2024')
  })

  it('writes true as 1 and drops empty values', () => {
    expect(stringifySearch({ demo: true, thread: undefined, tq: '', off: false })).toBe('?demo=1')
  })

  it('round-trips text that needs encoding', () => {
    const search = { q: 'a & b = "c"', project: '(none)' }
    expect(parseSearch(stringifySearch(search))).toEqual(search)
  })

  it('gives an empty string for an empty search', () => {
    expect(stringifySearch({})).toBe('')
    expect(parseSearch('')).toEqual({})
  })
})

describe('flag params', () => {
  it('accepts every demo form this app has written, so old ?demo=true bookmarks stay on fixtures', () => {
    for (const value of ['1', 'true', 1, true]) expect(isTrueParam(value)).toBe(true)
    for (const value of ['0', 'false', '', undefined, 'yes']) expect(isTrueParam(value)).toBe(false)
    expect(validateAskSearch(parseSearch('?demo=true&thread=t1'))).toEqual({ demo: true, thread: 't1' })
    expect(validateSavedSearch(parseSearch('?demo=true'))).toMatchObject({ demo: true })
  })
})
