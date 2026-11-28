import { formatCell } from '../ask/tools/values'

const decimal = /^([+-]?\d+)(\.\d+)?$/
const thousands = /\B(?=(\d{3})+(?!\d))/g
const numberFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 21 })

/** Group SQL numbers for display without rounding quoted integers or decimals. */
export function formatPanelNumber(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return numberFormat.format(value)
  if (typeof value === 'string') {
    const match = decimal.exec(value)
    if (match?.[1]) return match[1].replace(thousands, ',') + (match[2] ?? '')
  }
  return formatCell(value)
}
