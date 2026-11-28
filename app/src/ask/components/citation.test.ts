import { describe, expect, it } from 'vitest'
import { findCitationSource, sourceUrl } from './citation-source'

describe('citation previews', () => {
  const url = 'https://neon.com/docs/introduction'
  const record = { url, title: 'Neon documentation', description: 'A source description.' }

  it('uses the title and description from the same source record', () => {
    expect(findCitationSource([{ rows: [record] }], url)).toEqual({
      title: record.title,
      description: record.description,
    })
    expect(findCitationSource([{ content: [{ type: 'text', text: JSON.stringify([record]) }] }], url)).toEqual({
      title: record.title,
      description: record.description,
    })
    expect(findCitationSource([{ description: 'Another page', resource: { url, title: record.title } }], url)).toEqual({
      title: record.title,
      description: undefined,
    })
  })

  it('leaves ordinary navigation and unrecognized URLs outside the citation renderer', () => {
    for (const href of [
      '/sessions',
      '#footnote',
      'mailto:source@example.org',
      'data:text/plain,test',
      'javascript:void(0)',
      'https://user:pass@example.org',
    ])
      expect(sourceUrl(href)).toBeUndefined()
    expect(sourceUrl(url)?.href).toBe(url)
    expect(findCitationSource([{ ...record, url: url + '/other' }], url)).toBeUndefined()
  })
})
