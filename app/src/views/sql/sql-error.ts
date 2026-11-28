/** A ClickHouse error, split for the SQL page: the first sentence in view, the rest behind a disclosure. */
export interface SqlErrorParts {
  /** The first sentence. A syntax error names its position and the query text here. */
  head: string
  /** The rest of the message, for example the long "Expected one of" list. Null when the message is one sentence. */
  rest: string | null
}

/**
 * Splits a ClickHouse error message (`Code: 62. DB::Exception: …`) after its first sentence.
 * - Drops the `Code: N. DB::Exception:` prefix and the `(version …)` suffix: they say nothing about the query.
 * - A syntax error repeats the query text, which can hold ". " itself. So the cut is where the list starts ({@link LIST_START}), and the first ". " only when the message has no list.
 */
/** The end of the first sentence of a syntax error: the period before "Expected one of" or "Maybe you meant". */
const LIST_START = /\. (?=Expected |Maybe you meant)/

export function splitSqlError(message: string): SqlErrorParts {
  const text = message
    .replace(/^Code: \d+\. DB::Exception: /, '')
    .replace(/\s*\(version [^)]*\)\s*$/, '')
    .trim()
  const list = text.search(LIST_START)
  const cut = list >= 0 ? list : text.indexOf('. ')
  if (cut < 0) return { head: text, rest: null }
  return { head: text.slice(0, cut + 1), rest: text.slice(cut + 2).trim() || null }
}
