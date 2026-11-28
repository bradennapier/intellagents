/**
 * Pure logic of the tool card code colors (spec unified-explorer U8). The DOM and Shiki side is `code-paint.ts`.
 * <agent>No DOM and no Shiki import here: `reader-logic.test.ts` tests this file in Node.</agent>
 */

/**
 * The token classes of Shiki's CSS-variables theme. Each class is one named highlight, `code-<class>` in `CSS.highlights`, styled in `session.css`.
 * Tokens in the theme's foreground get no class and keep the `<pre>` text color.
 */
export const TokenClass = {
  Keyword: 'keyword',
  String: 'string',
  Comment: 'comment',
  Constant: 'constant',
  Function: 'function',
  Parameter: 'parameter',
  StringExpression: 'string-expression',
  Punctuation: 'punctuation',
  Link: 'link',
  Inserted: 'inserted',
  Deleted: 'deleted',
  Changed: 'changed',
} as const
export type TokenClass = (typeof TokenClass)[keyof typeof TokenClass]

const TOKEN_CLASSES: ReadonlySet<string> = new Set(Object.values(TokenClass))

export const highlightName = (token: TokenClass): string => `code-${token}`

/** The class of a token color from Shiki's CSS-variables theme, `var(--shiki-token-keyword)`. Null for the foreground and any other color. */
export function tokenClassOf(color: string | undefined): TokenClass | null {
  const name = /^var\(--shiki-token-([a-z-]+)\)$/.exec(color ?? '')?.[1]
  return name && TOKEN_CLASSES.has(name) ? (name as TokenClass) : null
}

/** The Shiki languages that tool cards color. Each value is a Shiki language id; Shiki loads its grammar on first use. */
export const CodeLang = {
  Bash: 'bash',
  Fish: 'fish',
  PowerShell: 'powershell',
  Json: 'json',
  Jsonc: 'jsonc',
  TypeScript: 'typescript',
  Tsx: 'tsx',
  JavaScript: 'javascript',
  Jsx: 'jsx',
  Python: 'python',
  Go: 'go',
  Rust: 'rust',
  Ruby: 'ruby',
  Java: 'java',
  Kotlin: 'kotlin',
  Swift: 'swift',
  C: 'c',
  Cpp: 'cpp',
  CSharp: 'csharp',
  Php: 'php',
  Css: 'css',
  Scss: 'scss',
  Html: 'html',
  Vue: 'vue',
  Svelte: 'svelte',
  Yaml: 'yaml',
  Toml: 'toml',
  Sql: 'sql',
  Markdown: 'markdown',
  Dockerfile: 'dockerfile',
  GraphQl: 'graphql',
  Xml: 'xml',
  Ini: 'ini',
  Diff: 'diff',
  Lua: 'lua',
  Make: 'make',
  Nix: 'nix',
  Hcl: 'hcl',
  Prisma: 'prisma',
} as const
export type CodeLang = (typeof CodeLang)[keyof typeof CodeLang]

const LANG_BY_EXTENSION: Readonly<Record<string, CodeLang>> = {
  sh: CodeLang.Bash,
  bash: CodeLang.Bash,
  zsh: CodeLang.Bash,
  fish: CodeLang.Fish,
  ps1: CodeLang.PowerShell,
  json: CodeLang.Json,
  jsonl: CodeLang.Json,
  jsonc: CodeLang.Jsonc,
  json5: CodeLang.Jsonc,
  ts: CodeLang.TypeScript,
  mts: CodeLang.TypeScript,
  cts: CodeLang.TypeScript,
  tsx: CodeLang.Tsx,
  js: CodeLang.JavaScript,
  mjs: CodeLang.JavaScript,
  cjs: CodeLang.JavaScript,
  jsx: CodeLang.Jsx,
  py: CodeLang.Python,
  go: CodeLang.Go,
  rs: CodeLang.Rust,
  rb: CodeLang.Ruby,
  java: CodeLang.Java,
  kt: CodeLang.Kotlin,
  kts: CodeLang.Kotlin,
  swift: CodeLang.Swift,
  c: CodeLang.C,
  h: CodeLang.C,
  cc: CodeLang.Cpp,
  cpp: CodeLang.Cpp,
  hpp: CodeLang.Cpp,
  cs: CodeLang.CSharp,
  php: CodeLang.Php,
  css: CodeLang.Css,
  scss: CodeLang.Scss,
  html: CodeLang.Html,
  htm: CodeLang.Html,
  vue: CodeLang.Vue,
  svelte: CodeLang.Svelte,
  yaml: CodeLang.Yaml,
  yml: CodeLang.Yaml,
  toml: CodeLang.Toml,
  sql: CodeLang.Sql,
  md: CodeLang.Markdown,
  mdx: CodeLang.Markdown,
  graphql: CodeLang.GraphQl,
  gql: CodeLang.GraphQl,
  xml: CodeLang.Xml,
  svg: CodeLang.Xml,
  ini: CodeLang.Ini,
  cfg: CodeLang.Ini,
  conf: CodeLang.Ini,
  diff: CodeLang.Diff,
  patch: CodeLang.Diff,
  lua: CodeLang.Lua,
  mk: CodeLang.Make,
  nix: CodeLang.Nix,
  tf: CodeLang.Hcl,
  hcl: CodeLang.Hcl,
  prisma: CodeLang.Prisma,
}

/** File names with no useful extension. Keys are lower case. */
const LANG_BY_NAME: Readonly<Record<string, CodeLang>> = {
  dockerfile: CodeLang.Dockerfile,
  makefile: CodeLang.Make,
  '.bashrc': CodeLang.Bash,
  '.zshrc': CodeLang.Bash,
  '.env': CodeLang.Ini,
}

/** The language of a file path by its name or extension, else null (the card stays plain). */
export function langForPath(path: unknown): CodeLang | null {
  if (typeof path !== 'string') return null
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  const byName = LANG_BY_NAME[name] ?? (name.startsWith('dockerfile') ? CodeLang.Dockerfile : undefined)
  if (byName) return byName
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (LANG_BY_EXTENSION[name.slice(dot + 1)] ?? null) : null
}

/**
 * The line-number prefix of a Claude Code Read result: spaces, the number, then `→` or a tab.
 * Read results are colored without it. A line with no prefix (for example a `<system-reminder>` after the file) stays plain.
 */
export const READ_LINE_PREFIX = /^ *\d+(?:→|\t)/

/** A run of the tokenized source: source offsets `[from, from + length)` are offsets `[start, start + length)` of text segment `segment`. */
export interface Piece {
  from: number
  segment: number
  start: number
  length: number
}

/**
 * The source to tokenize, from the texts of the card's text nodes (`segments`), in order.
 * - Segments join with `\n`: the folded parts of one `<pre>`, or the lines of a diff table.
 * - With `prefix`, each line keeps only the text after the prefix, and a line without the prefix is left out.
 */
export function buildSource(segments: readonly string[], prefix?: RegExp): { code: string; pieces: Piece[] } {
  const pieces: Piece[] = []
  const parts: string[] = []
  let from = 0
  const push = (segment: number, start: number, text: string) => {
    pieces.push({ from, segment, start, length: text.length })
    parts.push(text)
    from += text.length + 1
  }
  segments.forEach((text, segment) => {
    if (!prefix) return push(segment, 0, text)
    let start = 0
    for (const line of text.split('\n')) {
      const head = prefix.exec(line)?.[0]
      if (head !== undefined) push(segment, start + head.length, line.slice(head.length))
      start += line.length + 1
    }
  })
  return { code: parts.join('\n'), pieces }
}

/** One colored token: source offset, length in UTF-16 code units (as `Range` offsets count), and class. */
export interface CodeToken {
  offset: number
  length: number
  token: TokenClass
}

/** A colored run in one text segment, ready to become a `Range`. */
export interface SegmentRange {
  segment: number
  start: number
  end: number
  token: TokenClass
}

/**
 * Maps tokens (sorted by offset) onto the text segments. A token never crosses a piece: Shiki tokens end at a line end, and pieces join with `\n`.
 * A token that runs past its piece is cut at the piece end.
 */
export function segmentRanges(tokens: readonly CodeToken[], pieces: readonly Piece[]): SegmentRange[] {
  const ranges: SegmentRange[] = []
  let index = 0
  for (const { offset, length, token } of tokens) {
    while (index < pieces.length && pieces[index]!.from + pieces[index]!.length <= offset) index += 1
    const piece = pieces[index]
    if (!piece || offset < piece.from) continue
    const start = piece.start + offset - piece.from
    const end = Math.min(start + length, piece.start + piece.length)
    if (end > start) ranges.push({ segment: piece.segment, start, end, token })
  }
  return ranges
}

/** Above this many characters a card stays plain: tokenizing it would cost seconds of main-thread time. */
export const MAX_COLOR_CHARS = 200_000
