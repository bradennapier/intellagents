import { describe, expect, it } from 'vitest'
import { splitSqlError } from './sql-error'

describe(splitSqlError.name, () => {
  it('keeps the position in the first sentence and moves the token list to the rest', () => {
    const parts = splitSqlError(
      'Code: 62. DB::Exception: Syntax error: failed at position 1 (SELEC): SELEC 1 FORM x. Expected one of: Query, SELECT. (SYNTAX_ERROR) (version 25.8.1.1)',
    )
    expect(parts.head).toBe('Syntax error: failed at position 1 (SELEC): SELEC 1 FORM x.')
    expect(parts.rest).toBe('Expected one of: Query, SELECT. (SYNTAX_ERROR)')
  })

  it('cuts at the token list, not at a period inside the query text', () => {
    const parts = splitSqlError(
      "Code: 62. DB::Exception: Syntax error: failed at position 1 (SELEC): SELEC 'see note. then x'. Expected one of: Query, SELECT. (SYNTAX_ERROR)",
    )
    expect(parts.head).toBe("Syntax error: failed at position 1 (SELEC): SELEC 'see note. then x'.")
    expect(parts.rest).toBe('Expected one of: Query, SELECT. (SYNTAX_ERROR)')
  })

  it('has no rest for a one-sentence message', () => {
    expect(splitSqlError('Only SELECT queries can run.')).toEqual({ head: 'Only SELECT queries can run.', rest: null })
  })
})
