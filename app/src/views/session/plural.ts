import { formatNumber } from '../../data/format'

/** The `Intl.PluralRules` category that takes the singular word in English. */
const PluralCategory = {
  One: 'one',
} as const

const rules = new Intl.PluralRules('en-US')

/**
 * The word form for `count`: the `one` word when `Intl.PluralRules` gives the category `one` (count 1), else the `many` word (every other count, also 0).
 * - For a label that prints its number apart, such as a stat tile. Else use {@link countOf}.
 */
export const wordFor = (count: number, one: string, many: string): string =>
  rules.select(count) === PluralCategory.One ? one : many

/** "1 error", "2 errors", "0 errors": the count with its word form ({@link wordFor}). */
export const countOf = (count: number, one: string, many: string): string =>
  `${formatNumber(count)} ${wordFor(count, one, many)}`
