import { toNumber } from './format'

/** The four token parts of a model request, as result columns. */
export const TokenPartKey = {
  /** New input that was not read from the prompt cache. */
  Input: 'input_tokens',
  /** Input written to the prompt cache. */
  CacheWrite: 'cache_write_tokens',
  /** Context re-read from the prompt cache. Usually most of all tokens. */
  CacheRead: 'cache_read_tokens',
  /** Tokens the model wrote. */
  Output: 'output_tokens',
} as const
export type TokenPartKey = (typeof TokenPartKey)[keyof typeof TokenPartKey]

export interface TokenPart {
  key: TokenPartKey
  text: string
  /** A CSS custom property from `ui.css`. Each part has one fixed color on every page. */
  color: `--tok-${string}`
}

/**
 * The four token parts in stack order, with their fixed colors (the old `TOKEN_PARTS`, `explorer/public/core.js`).
 *
 * <agent>
 * - Never show the sum of the four as one headline number: cache reads are most of it, and the sum misleads. Show the parts side by side (`TokenBar` in `shell/tokens/`), or {@link freshTokens} and {@link cachedInputShare}.
 * - The colors are aliases of the first four chart series in `ui.css`, which passed the dataviz validator in both modes.
 * </agent>
 */
export const TOKEN_PARTS: readonly TokenPart[] = [
  { key: TokenPartKey.Input, text: 'Uncached input', color: '--tok-input' },
  { key: TokenPartKey.CacheWrite, text: 'Cache writes', color: '--tok-cwrite' },
  { key: TokenPartKey.CacheRead, text: 'Cache reads', color: '--tok-cread' },
  { key: TokenPartKey.Output, text: 'Output', color: '--tok-output' },
]

export const isTokenPart = (name: string): name is TokenPartKey => TOKEN_PARTS.some((part) => part.key === name)

export type TokenParts = Readonly<Record<TokenPartKey, number>>

const value = (row: Readonly<Record<string, unknown>>, key: string) => toNumber(row[key]) ?? 0

/** The four parts of one row, with missing values as 0. */
export function tokenParts(row: Readonly<Record<string, unknown>>): TokenParts {
  return {
    input_tokens: value(row, TokenPartKey.Input),
    cache_write_tokens: value(row, TokenPartKey.CacheWrite),
    cache_read_tokens: value(row, TokenPartKey.CacheRead),
    output_tokens: value(row, TokenPartKey.Output),
  }
}

/** The four parts summed over rows, part by part. */
export function sumTokenParts(rows: readonly Readonly<Record<string, unknown>>[]): TokenParts {
  const total = { input_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, output_tokens: 0 }
  for (const row of rows) for (const part of TOKEN_PARTS) total[part.key] += value(row, part.key)
  return total
}

/** All input the model read: uncached input, cache writes and cache reads. */
export const inputTotal = (parts: TokenParts): number =>
  parts.input_tokens + parts.cache_write_tokens + parts.cache_read_tokens

/** Cache reads ÷ all input, or null when there is no input. The glossary term `cache_hit_rate` explains it. */
export function cachedInputShare(parts: TokenParts): number | null {
  const input = inputTotal(parts)
  return input > 0 ? parts.cache_read_tokens / input : null
}

/** Input (uncached) + cache writes + output: the new work. The glossary term `fresh_tokens` explains it. */
export const freshTokens = (parts: TokenParts): number =>
  parts.input_tokens + parts.cache_write_tokens + parts.output_tokens
