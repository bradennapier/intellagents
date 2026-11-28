import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  differentLinearWorkspace,
  invalidateLinearPreviews,
  linearKeys,
  linearTicketId,
  linearTicketReferenceId,
  linearTicketReferences,
} from './linear'

describe('Linear preview targets', () => {
  it('recognizes issue URLs without accepting similar domains or another service', () => {
    expect(linearTicketId('https://linear.app/acme/issue/shop-142/a-title?x=1')).toBe('SHOP-142')
    expect(linearTicketId('https://linear.app/issue/A1-2')).toBe('A1-2')
    for (const href of [
      'https://linear.app.evil.test/issue/SHOP-1',
      'https://evil.test/linear.app/issue/SHOP-1',
      'javascript:alert(1)',
      'https://linear.app/settings/SHOP-1',
      'https://linear.app:8443/issue/SHOP-1',
      'https://name@linear.app/issue/SHOP-1',
    ]) {
      expect(linearTicketId(href)).toBeUndefined()
    }
  })

  it('uses a bounded private marker for plain IDs', () => {
    expect(linearTicketReferenceId('#idb-linear-ticket/SHOP-142')).toBe('SHOP-142')
    expect(linearTicketReferenceId('#idb-linear-ticket/SHOP-142/extra')).toBeUndefined()
    expect(linearTicketReferenceId('https://example.com/#idb-linear-ticket/SHOP-142')).toBeUndefined()
  })

  it('does not preview an issue from another workspace with the same identifier', () => {
    const target = 'https://linear.app/acme/issue/SHOP-12/fix-printing'
    expect(differentLinearWorkspace(target, 'https://linear.app/other/issue/SHOP-12')).toBe(true)
    expect(differentLinearWorkspace(target, 'https://linear.app/acme/issue/SHOP-12/renamed')).toBe(false)
    expect(differentLinearWorkspace(undefined, target)).toBe(false)
  })

  it('keeps code, existing links, paths, and longer identifiers unchanged', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', value: 'Read SHOP-1 and wx-20. Keep xSHOP-2x and branch/SHOP-3.' }],
        },
        { type: 'code', value: 'SHOP-4' },
        { type: 'inlineCode', value: 'SHOP-5' },
        { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: 'SHOP-6' }] },
      ],
    }
    linearTicketReferences()(tree)
    expect(tree.children[0]?.children).toEqual([
      { type: 'text', value: 'Read ' },
      { type: 'link', url: '#idb-linear-ticket/SHOP-1', children: [{ type: 'text', value: 'SHOP-1' }] },
      { type: 'text', value: ' and ' },
      { type: 'link', url: '#idb-linear-ticket/WX-20', children: [{ type: 'text', value: 'wx-20' }] },
      { type: 'text', value: '. Keep xSHOP-2x and branch/SHOP-3.' },
    ])
    expect(tree.children[3]).toEqual({
      type: 'link',
      url: 'https://example.com',
      children: [{ type: 'text', value: 'SHOP-6' }],
    })
    expect(tree.children[1]?.value).toBe('SHOP-4')
    expect(tree.children[2]?.value).toBe('SHOP-5')
  })

  it('discards cached titles when the browser changes its Linear connection', () => {
    const client = new QueryClient()
    client.setQueryData(linearKeys.issue('ada', 0, 'SHOP-1'), {
      status: 'available',
      issue: { title: 'Previous account title' },
    })
    expect(client.getQueryData(linearKeys.issue('bea', 0, 'SHOP-1'))).toBeUndefined()
    expect(client.getQueryData(linearKeys.issue(undefined, 0, 'SHOP-1'))).toBeUndefined()
    client.setQueryData(['another-query'], 'keep')
    invalidateLinearPreviews(client)
    expect(client.getQueriesData({ queryKey: linearKeys.all })).toEqual([])
    expect(client.getQueryData(['another-query'])).toBe('keep')
    client.clear()
  })
})
