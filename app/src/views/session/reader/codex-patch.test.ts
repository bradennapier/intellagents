import { describe, expect, it } from 'vitest'
import { parseCodexPatch } from './codex-patch'
import { DiffKind, diffStats } from './diff'

const wrap = (body: readonly string[], newline = '\n') =>
  ['*** Begin Patch', ...body, '*** End Patch', ''].join(newline)

describe(parseCodexPatch.name, () => {
  it('retains file order, exact whitespace, separate hunks and a move path', () => {
    const result = parseCodexPatch(
      wrap(
        [
          '*** Environment ID: builder',
          '*** Update File: src/old file.ts',
          '*** Move to: src/new file.ts',
          '@@ function hydrate() {',
          ' function hydrate() {',
          '-  return oldValue',
          '+  return newValue  ',
          ' }',
          '@@',
          '',
          '-old entry',
          '+new entry',
          '*** End of File',
          '*** Add File: docs/résumé.md',
          '+# Heading',
          '+',
          '*** Delete File: stale.txt',
        ],
        '\r\n',
      ),
    )
    expect(result).toEqual({
      environment: 'builder',
      files: [
        {
          action: 'Update',
          path: 'src/old file.ts',
          destination: 'src/new file.ts',
          rows: [
            [DiffKind.Skipped, '@@ function hydrate() {'],
            [DiffKind.Same, 'function hydrate() {'],
            [DiffKind.Removed, '  return oldValue'],
            [DiffKind.Added, '  return newValue  '],
            [DiffKind.Same, '}'],
            [DiffKind.Skipped, '@@'],
            [DiffKind.Same, ''],
            [DiffKind.Removed, 'old entry'],
            [DiffKind.Added, 'new entry'],
            [DiffKind.Skipped, '*** End of File'],
          ],
        },
        {
          action: 'Add',
          path: 'docs/résumé.md',
          rows: [
            [DiffKind.Added, '# Heading'],
            [DiffKind.Added, ''],
          ],
        },
        { action: 'Delete', path: 'stale.txt', rows: [] },
      ],
    })
    expect(diffStats(result?.files.flatMap((file) => file.rows) ?? [])).toEqual({ added: 4, removed: 2 })
  })

  it('keeps patch markers in code as context or changed lines', () => {
    const result = parseCodexPatch(
      wrap(['*** Update File: docs/guide.md', ' *** Add File: example.ts', '-*** End Patch', '+*** Begin Patch']),
    )
    expect(result?.files[0]?.rows).toEqual([
      [DiffKind.Same, '*** Add File: example.ts'],
      [DiffKind.Removed, '*** End Patch'],
      [DiffKind.Added, '*** Begin Patch'],
    ])
  })

  it.each([
    ['cut input', '*** Begin Patch\n*** Add File: notes.txt\n+partial'],
    ['unsupported operation', wrap(['*** Copy File: notes.txt'])],
    ['wrapped input', JSON.stringify({ patch: wrap(['*** Add File: notes.txt', '+hello']), workdir: '/tmp' })],
    ['malformed hunk', wrap(['*** Update File: one.txt', '@@', 'missing prefix', '*** Add File: two.txt', '+valid'])],
    ['empty hunk', wrap(['*** Update File: one.txt', '@@', '*** Add File: two.txt', '+valid'])],
    ['invalid delete', wrap(['*** Delete File: one.txt', '-unrecorded'])],
    ['context with no final marker', '*** Begin Patch\n*** Update File: notes.txt\n+sentence\n *** End Patch'],
    ['too many lines', wrap(['*** Add File: notes.txt', ...Array.from({ length: 1600 }, () => '+line')])],
    ['too many files', wrap(Array.from({ length: 65 }, (_, i) => `*** Delete File: file-${i}.txt`))],
  ])('leaves %s to the raw viewer', (_label, input) => {
    expect(parseCodexPatch(input)).toBeNull()
  })
})
