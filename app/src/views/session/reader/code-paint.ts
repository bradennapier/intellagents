import { createCssVariablesTheme, createHighlighter, createJavaScriptRegexEngine, type GrammarState } from 'shiki'
import {
  buildSource,
  type CodeLang,
  type CodeToken,
  highlightName,
  MAX_COLOR_CHARS,
  segmentRanges,
  type TokenClass,
  tokenClassOf,
} from './code-colors'

/**
 * Shiki and CSS Custom Highlight side of the tool card code colors (spec unified-explorer U8). Loaded on demand by `useCodeColors` in `widgets.tsx`.
 * <agent>
 * - The text stays one text node per `<code>` (or diff cell): colors are `Range`s in named highlights, never spans. Reader find, `hidden="until-found"` and copy rely on that.
 * - Find highlights (`find.ts`) have a higher `priority`, so a match paints over code colors.
 * </agent>
 */

const THEME_NAME = 'reader-code'
const THEME = createCssVariablesTheme({ name: THEME_NAME, fontStyle: false })

/**
 * The JavaScript regex engine, as `@streamdown/code` uses: no WebAssembly, so it runs under the production CSP.
 * `forgiving` skips a grammar pattern that it cannot convert, instead of failing the whole language.
 */
let highlighter: ReturnType<typeof createHighlighter> | null = null
const getHighlighter = () =>
  (highlighter ??= createHighlighter({
    themes: [THEME],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }))

/** Main-thread budget per task, the long-task limit (modern-web-guidance "break-up-long-tasks"). */
const BUDGET_MS = 50
/**
 * Lines per `codeToTokens` call, so that one call stays far below {@link BUDGET_MS}.
 * - At 40 lines, the first TypeScript batch took 172 ms in one task (U8 profile): regexes run slowly on first use.
 */
const BATCH_LINES = 8
/** Per-line limit that Shiki passes to the grammar. The rest of a slower line stays plain. */
const LINE_LIMIT_MS = 20
/** Languages whose root grammar rules are compiled ({@link warmUp}). */
const warmed = new Set<CodeLang>()

type SchedulerYield = { scheduler?: { yield?: () => Promise<void> } }
const yieldToMain = (): Promise<void> => {
  const yielder = (globalThis as SchedulerYield).scheduler?.yield
  return yielder
    ? yielder.call((globalThis as SchedulerYield).scheduler)
    : new Promise((resolve) => setTimeout(resolve, 0))
}

/** Tokens by language and code. A card that mounts again (a page reload in the window, a subagent opened twice) skips Shiki. */
const tokenCache = new Map<string, CodeToken[]>()
const TOKEN_CACHE_MAX = 32

/** One job at a time: 20 cards opened together tokenize one after another, each yielding between batches. */
let queue: Promise<unknown> = Promise.resolve()

type Shiki = Awaited<ReturnType<typeof createHighlighter>>

/**
 * Loads `lang` and tokenizes one empty line, then yields.
 * - The empty line converts the root rules to JavaScript regexes and runs each once: 60 to 100 ms for TypeScript, in a task of its own instead of in the first batch.
 */
async function warmUp(shiki: Shiki, lang: CodeLang, signal: AbortSignal): Promise<void> {
  if (warmed.has(lang)) return
  if (!shiki.getLoadedLanguages().includes(lang)) await shiki.loadLanguage(lang)
  await yieldToMain()
  if (signal.aborted) return
  shiki.codeToTokens('', { lang, theme: THEME_NAME })
  warmed.add(lang)
  await yieldToMain()
}

async function tokenize(code: string, lang: CodeLang, signal: AbortSignal): Promise<CodeToken[] | null> {
  const key = `${lang}\n${code}`
  const cached = tokenCache.get(key)
  if (cached) return cached
  const shiki = await getHighlighter()
  if (signal.aborted) return null
  await warmUp(shiki, lang, signal)
  const lines = code.split('\n')
  const tokens: CodeToken[] = []
  let grammarState: GrammarState | undefined
  let offset = 0
  let deadline = performance.now() + BUDGET_MS
  for (let first = 0; first < lines.length; first += BATCH_LINES) {
    if (signal.aborted) return null
    const chunk = lines.slice(first, first + BATCH_LINES).join('\n')
    const result = shiki.codeToTokens(chunk, {
      lang,
      theme: THEME_NAME,
      tokenizeMaxLineLength: 2000,
      tokenizeTimeLimit: LINE_LIMIT_MS,
      ...(grammarState ? { grammarState } : {}),
    })
    grammarState = result.grammarState
    for (const line of result.tokens) {
      for (const token of line) {
        const kind = tokenClassOf(token.color)
        if (kind && token.content.trim())
          tokens.push({ offset: offset + token.offset, length: token.content.length, token: kind })
      }
    }
    offset += chunk.length + 1
    if (performance.now() >= deadline) {
      await yieldToMain()
      deadline = performance.now() + BUDGET_MS
    }
  }
  tokenCache.set(key, tokens)
  if (tokenCache.size > TOKEN_CACHE_MAX) tokenCache.delete(tokenCache.keys().next().value!)
  return tokens
}

/** One shared `Highlight` per token class, registered on first use. Code colors keep priority 0, below find. */
const highlights = new Map<TokenClass, Highlight>()
function highlightFor(token: TokenClass): Highlight {
  const name = highlightName(token)
  let highlight = highlights.get(token)
  if (!highlight || CSS.highlights.get(name) !== highlight) {
    highlight = new Highlight()
    highlight.priority = 0
    CSS.highlights.set(name, highlight)
    highlights.set(token, highlight)
  }
  return highlight
}

const NOTHING = () => {}

/**
 * Colors the text of `nodes` (in order, as one source) as `lang`, and returns the function that removes the colors.
 * - Does nothing when the text is longer than {@link MAX_COLOR_CHARS}, when `signal` aborts first, or when a node's text changed while Shiki ran.
 * - Each job yields first. Without that, jobs that queued while a grammar loaded ran back to back in one microtask checkpoint: one 179 ms long task in the U8 trace.
 */
export function colorCode(
  nodes: readonly Text[],
  lang: CodeLang,
  prefix: RegExp | undefined,
  signal: AbortSignal,
): Promise<() => void> {
  const job = async (): Promise<() => void> => {
    await yieldToMain()
    if (signal.aborted) return NOTHING
    const texts = nodes.map((node) => node.data)
    const { code, pieces } = buildSource(texts, prefix)
    if (!code.trim() || code.length > MAX_COLOR_CHARS) return NOTHING
    const tokens = await tokenize(code, lang, signal)
    if (!tokens || signal.aborted || nodes.some((node, index) => !node.isConnected || node.data !== texts[index]))
      return NOTHING
    const painted: [Highlight, Range][] = []
    for (const { segment, start, end, token } of segmentRanges(tokens, pieces)) {
      const range = new Range()
      range.setStart(nodes[segment]!, start)
      range.setEnd(nodes[segment]!, end)
      const highlight = highlightFor(token)
      highlight.add(range)
      painted.push([highlight, range])
    }
    return () => {
      for (const [highlight, range] of painted) highlight.delete(range)
    }
  }
  const run = queue.then(job, job)
  queue = run.catch(NOTHING)
  return run.catch((failure: unknown) => {
    console.warn('Reader code colors failed:', failure)
    return NOTHING
  })
}
