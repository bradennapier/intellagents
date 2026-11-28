import { describe, expect, it } from 'vitest'
import { formatPanelNumber } from './panel-values'

describe('saved panel numbers', () => {
  it('keeps quoted SQL integer and decimal precision', () => {
    expect(formatPanelNumber('18446744073709551615')).toBe('18,446,744,073,709,551,615')
    expect(formatPanelNumber('-0.0000232567')).toBe('-0.0000232567')
    expect(formatPanelNumber('12345.6789')).toBe('12,345.6789')
  })

  it('formats a number or a missing value', () => {
    expect(formatPanelNumber(4304)).toBe('4,304')
    expect(formatPanelNumber(null)).toBe('null')
  })
})
