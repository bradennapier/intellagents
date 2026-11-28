import { bundledLanguages } from 'shiki'
import { describe, expect, it } from 'vitest'
import {
  buildSource,
  CodeLang,
  type CodeToken,
  langForPath,
  READ_LINE_PREFIX,
  segmentRanges,
  TokenClass,
  tokenClassOf,
} from './code-colors'

describe('tokenClassOf', () => {
  it('reads the class of a CSS-variables theme color', () => {
    expect(tokenClassOf('var(--shiki-token-keyword)')).toBe(TokenClass.Keyword)
    expect(tokenClassOf('var(--shiki-token-string-expression)')).toBe(TokenClass.StringExpression)
  })

  it('gives no class to the foreground, an unknown token or a plain color', () => {
    expect(tokenClassOf('var(--shiki-foreground)')).toBeNull()
    expect(tokenClassOf('var(--shiki-token-unknown)')).toBeNull()
    expect(tokenClassOf('#ff0000')).toBeNull()
    expect(tokenClassOf(undefined)).toBeNull()
  })
})

describe('langForPath', () => {
  it('picks the language by extension, in any case', () => {
    expect(langForPath('/home/me/app/src/main.tsx')).toBe(CodeLang.Tsx)
    expect(langForPath('C:\\repo\\SCRIPT.PY')).toBe(CodeLang.Python)
    expect(langForPath('~/x/compose.yml')).toBe(CodeLang.Yaml)
  })

  it('picks the language by file name', () => {
    expect(langForPath('/repo/Dockerfile')).toBe(CodeLang.Dockerfile)
    expect(langForPath('/repo/Dockerfile.dev')).toBe(CodeLang.Dockerfile)
    expect(langForPath('/repo/Makefile')).toBe(CodeLang.Make)
  })

  it('gives null for an unknown extension, no extension, a dot file or no path', () => {
    expect(langForPath('/repo/notes.txt')).toBeNull()
    expect(langForPath('/repo/LICENSE')).toBeNull()
    expect(langForPath('/repo/.gitignore')).toBeNull()
    expect(langForPath(undefined)).toBeNull()
  })

  it('uses only languages that Shiki bundles', () => {
    for (const lang of Object.values(CodeLang)) expect(bundledLanguages, lang).toHaveProperty(lang)
  })
})

const token = (offset: number, length: number, kind: TokenClass = TokenClass.Keyword): CodeToken => ({
  offset,
  length,
  token: kind,
})

describe('buildSource and segmentRanges', () => {
  it('maps tokens across folded segments of one text', () => {
    const { code, pieces } = buildSource(['const a = 1\nlet b', 'return b'])
    expect(code).toBe('const a = 1\nlet b\nreturn b')
    const ranges = segmentRanges([token(0, 5), token(12, 3), token(18, 6)], pieces)
    expect(ranges).toEqual([
      { segment: 0, start: 0, end: 5, token: TokenClass.Keyword },
      { segment: 0, start: 12, end: 15, token: TokenClass.Keyword },
      { segment: 1, start: 0, end: 6, token: TokenClass.Keyword },
    ])
  })

  it('strips Read line numbers and leaves unnumbered lines out', () => {
    const read = '     1→import x\n     2\tconst y\n\n<system-reminder>note</system-reminder>'
    const { code, pieces } = buildSource([read], READ_LINE_PREFIX)
    expect(code).toBe('import x\nconst y')
    const [first, second] = segmentRanges([token(0, 6), token(9, 5)], pieces)
    expect(read.slice(first!.start, first!.end)).toBe('import')
    expect(read.slice(second!.start, second!.end)).toBe('const')
  })

  it('cuts a token at its piece end and skips tokens outside every piece', () => {
    const { pieces } = buildSource(['ab', 'cd'])
    expect(segmentRanges([token(1, 5), token(2, 1)], pieces)).toEqual([
      { segment: 0, start: 1, end: 2, token: TokenClass.Keyword },
    ])
  })

  it('counts UTF-16 code units, as Range offsets do', () => {
    const { pieces } = buildSource(['"😀" x'])
    const [range] = segmentRanges([token(5, 1)], pieces)
    expect('"😀" x'.slice(range!.start, range!.end)).toBe('x')
  })
})
