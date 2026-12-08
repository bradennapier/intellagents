import { CheckIcon, ChevronDownIcon, CopyIcon } from 'lucide-react'
import {
  type CSSProperties,
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { Streamdown, type StreamdownProps } from 'streamdown'
import { formatNumber } from '../../../data/format'
import {
  MarkdownHtml,
  READER_COMPONENTS,
  READER_REHYPE_PLUGINS,
  READER_REMARK_PLUGINS,
  STREAMDOWN_PLUGINS,
  SUMMARY_REHYPE_PLUGINS,
  SUMMARY_REMARK_PLUGINS,
} from '../../../shell/markdown/streamdown-setup'
import { scopedTransition } from '../../../shell/motion'
import { fetchSessionQuery, SessionQuery } from '../data'
import type { CodeLang } from './code-colors'
import { type ReaderContextValue, useReader } from './context'
import { nativeHighlights } from './find'
import { scrollTop, settleAt } from './scroll-settle'
import './event-motion.css'

/* ---------- Copy button (modern-web-guidance "copy-button") ---------- */

/** The result of one copy. */
const CopyState = {
  Idle: 'idle',
  Copied: 'copied',
  Failed: 'failed',
} as const
type CopyState = (typeof CopyState)[keyof typeof CopyState]

/**
 * A copy button for a text that may be folded on screen: it copies `text`, all of it.
 * - `load`: set when the server cut `text` ({@link fullTextLoader}). The copy then writes the full text. The `ClipboardItem` takes the promise, so the write keeps the click's user activation.
 * - The `role="status"` bubble sits next to the button, not inside it, and clears after 2 s.
 * - The button is never disabled during the feedback, so a retry works.
 * - No `execCommand` fallback: the app is served over HTTPS only, where `navigator.clipboard` exists. A denied write shows "Copy failed".
 */
export function CopyButton({
  text,
  label,
  load,
}: {
  text: string
  label: string
  load?: (() => Promise<string>) | undefined
}) {
  const [state, setState] = useState<CopyState>(CopyState.Idle)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    clearTimeout(timer.current)
    setState(CopyState.Idle)
    let ok = false
    try {
      if (load)
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/plain': load().then((full) => new Blob([full], { type: 'text/plain' })) }),
        ])
      else await navigator.clipboard.writeText(text)
      ok = true
    } catch {
      ok = false
    }
    requestAnimationFrame(() => setState(ok ? CopyState.Copied : CopyState.Failed))
    timer.current = setTimeout(() => setState(CopyState.Idle), 2000)
  }
  return (
    <span className="copy">
      <button
        type="button"
        className="copy-button"
        aria-label={label}
        {...(state === CopyState.Copied
          ? { 'data-copied': '' }
          : state === CopyState.Failed
            ? { 'data-failed': '' }
            : {})}
        onClick={() => void copy()}
      >
        {state === CopyState.Copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </button>
      <span className="copy-tip" role="status">
        {state === CopyState.Copied ? 'Copied' : state === CopyState.Failed ? 'Copy failed' : ''}
      </span>
    </span>
  )
}

/* ---------- Folds: `hidden="until-found"` (modern-web-guidance "search-hidden-content") ---------- */

export const UNTIL_FOUND = typeof HTMLElement !== 'undefined' && 'onbeforematch' in HTMLElement.prototype
/** The event a fold listens to. The browser fires it on a find-in-page match; {@link unfold} fires it for the reader's own find. */
const BEFORE_MATCH = 'beforematch'

/**
 * The state of one fold: put `restRef` on the wrapper of the folded rest. Closed, the wrapper is `hidden="until-found"`.
 * - A find match (browser or {@link unfold}) fires `beforematch` and opens the fold.
 * - Without `until-found` support the rest always shows, and the caller hides its toggle (check {@link UNTIL_FOUND}).
 */
export function useUntilFound(folded: boolean) {
  const restRef = useRef<HTMLDivElement>(null)
  const restId = useId()
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const rest = restRef.current
    if (!rest) return
    if (open || !UNTIL_FOUND) rest.removeAttribute('hidden')
    else rest.setAttribute('hidden', 'until-found')
  }, [open, folded])
  useEffect(() => {
    const rest = restRef.current
    if (!rest) return
    const reveal = () => {
      rest.removeAttribute('data-animate-fold')
      setOpen(true)
    }
    rest.addEventListener(BEFORE_MATCH, reveal)
    return () => rest.removeEventListener(BEFORE_MATCH, reveal)
  }, [folded])
  const toggle = (control: HTMLButtonElement) => {
    const rest = restRef.current
    if (open && rest) holdCollapseControl(control, rest)
    rest?.setAttribute('data-animate-fold', '')
    setOpen((previous) => !previous)
  }
  return { restRef, restId, open, setOpen, toggle }
}

/* ---------- Code colors (spec U8, modern-web-guidance "highlight-text-ranges") ---------- */

/** Longest layout transition duration in the given style, in milliseconds. */
function durationMs(style: CSSStyleDeclaration): number {
  return Math.max(
    ...style.transitionDuration
      .split(',')
      .map((token) => (Number.parseFloat(token) || 0) * (token.trim().endsWith('ms') ? 1 : 1000)),
  )
}

/**
 * Calls `onSeen` once, when the contents are visible and the disclosure geometry has settled.
 * The text stays usable while the layout moves. Defer Markdown and highlighting until then.
 */
export function whenSeen(element: Element, onSeen: () => void): () => void {
  let done = false
  let visible = false
  let timer: ReturnType<typeof setTimeout>
  const summaryOwner = element.closest('summary')?.parentElement
  const details: HTMLDetailsElement[] = []
  for (
    let parent = element.parentElement?.closest('details');
    parent;
    parent = parent.parentElement?.closest('details')
  ) {
    // A summary stays visible while its own details element is closed.
    if (parent !== summaryOwner) details.push(parent)
  }
  const closed = () => details.some((item) => !item.open) || element.parentElement?.closest('.nested[hidden]') != null
  const stop = () => {
    done = true
    clearTimeout(timer)
    observer.disconnect()
    for (const item of details) item.removeEventListener('toggle', recheck)
  }
  const finish = () => {
    if (done || !visible || closed()) return
    stop()
    onSeen()
  }
  const observer = new IntersectionObserver(
    (entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false
      clearTimeout(timer)
      if (done || !visible || closed()) return
      const nested = element.parentElement?.closest('.nested')
      const delay = Math.max(
        nested ? durationMs(getComputedStyle(nested)) : 0,
        ...details.map((item) => durationMs(getComputedStyle(item, '::details-content'))),
      )
      if (delay) timer = setTimeout(finish, delay)
      else finish()
    },
    { rootMargin: '200px' },
  )
  const recheck = () => {
    if (done) return
    clearTimeout(timer)
    observer.unobserve(element)
    observer.observe(element)
  }
  observer.observe(element)
  for (const item of details) item.addEventListener('toggle', recheck)
  return stop
}

/** What {@link useCodeColors} colors, and how. */
export interface CodeColors {
  lang: CodeLang
  /** Only the text after this prefix on each line is code, for example `READ_LINE_PREFIX` (`code-colors.ts`) for Read results. */
  linePrefix?: RegExp
}

/**
 * Colors the text nodes of the elements that match `selector` under `ref`, once the block is open and on screen ({@link whenSeen}).
 * - The text of each element is its last text node, so a hidden "Added: " label before it stays out.
 * - Runs again when `key` changes (for example "Show all" loads the full text). Without the CSS Custom Highlight API the text stays plain.
 * <agent>Shiki loads on demand with `code-paint.ts`; keep that a dynamic import, so the reader's first load does not grow.</agent>
 */
export function useCodeColors(
  ref: RefObject<HTMLElement | null>,
  colors: CodeColors | null | undefined,
  selector: string,
  key: unknown,
): void {
  const lang = colors?.lang
  const prefix = colors?.linePrefix
  useEffect(() => {
    const element = ref.current
    if (!element || !lang || !nativeHighlights) return
    const controller = new AbortController()
    let unpaint = () => {}
    const stop = whenSeen(element, () => {
      const nodes = [...element.querySelectorAll(selector)].flatMap((item) => {
        const text = [...item.childNodes].findLast((node) => node instanceof Text)
        return text instanceof Text ? [text] : []
      })
      void import('./code-paint')
        .then(({ colorCode }) => colorCode(nodes, lang, prefix, controller.signal))
        .then((remove) => {
          if (controller.signal.aborted) remove()
          else unpaint = remove
        })
    })
    return () => {
      stop()
      controller.abort()
      unpaint()
    }
  }, [ref, lang, prefix, selector, key])
}

/**
 * Text in a `<pre><code>` block. Past `keep` lines, the rest is `hidden="until-found"`: browser find still finds it and opens it.
 * - Short texts (up to `keep` + 8 lines) show whole, unless the server cut them: then all lines show, with an empty rest and "Show the rest".
 * - Browsers without `until-found` (Safari) show all lines, as the guide's fallback says.
 * - With `colors`, each `<code>` keeps one text node and gets code colors through {@link useCodeColors}.
 * - `loadRest`: set when the server cut the text ({@link fullTextLoader}). The toggle then reads "Show the rest", and each open (a click or a find) first loads the full text. A failed load closes the fold again.
 * - `numbers`: one label per line of `text`, drawn in a right-aligned gutter (reader audit R11). The labels are generated content (`data-lines`), so find, selection and copy see only the code.
 */
export function FoldedCode({
  text,
  keep = 30,
  className,
  colors,
  loadRest,
  numbers,
}: {
  text: string
  keep?: number
  className?: string
  colors?: CodeColors | null
  loadRest?: (() => Promise<unknown>) | undefined
  numbers?: readonly string[] | undefined
}) {
  const lines = text.split('\n')
  const short = lines.length <= keep + 8
  const folded = !short || Boolean(loadRest)
  const { restRef, restId, open, setOpen, toggle } = useUntilFound(folded)
  const { loading, loadError, ensureWhole } = useLoadRest(loadRest)
  const toggleRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const control = toggleRef.current
    const copy =
      loadRest && control && control === document.activeElement
        ? control.closest('.t-section')?.querySelector<HTMLButtonElement>('.copy-button')
        : null
    void ensureWhole().then((whole) => {
      if (!whole) setOpen(false)
      if (whole && control && copy) {
        requestAnimationFrame(() => {
          // A complete result can fit on screen or turn into a diff. Keep focus in its section.
          if (!control.isConnected && document.activeElement === document.body) copy.focus({ preventScroll: true })
        })
      }
    })
    // Recheck only when the fold changes. A new loader is made on each render.
  }, [open, ensureWhole, setOpen])
  const boxRef = useRef<HTMLDivElement & HTMLPreElement>(null)
  useCodeColors(boxRef, colors, 'pre > code', text)
  const block = (from: number, to?: number) => {
    const pre = (
      <pre className={className} data-language={colors?.lang}>
        <code>{lines.slice(from, to).join('\n')}</code>
      </pre>
    )
    return numbers ? (
      <div className="numbered">
        <span className="line-numbers" aria-hidden="true" data-lines={numbers.slice(from, to).join('\n')} />
        {pre}
      </div>
    ) : (
      pre
    )
  }
  if (!folded) return <div ref={boxRef}>{block(0)}</div>
  const head = short ? lines.length : keep
  const more = lines.length - head
  return (
    <div ref={boxRef} className="fold">
      {block(0, head)}
      <div ref={restRef} id={restId} className="fold-rest">
        {more > 0 ? block(head) : null}
      </div>
      {UNTIL_FOUND || loadRest ? (
        <button
          ref={toggleRef}
          type="button"
          className="link-button fold-toggle"
          aria-controls={restId}
          aria-expanded={open}
          aria-busy={loading || undefined}
          aria-disabled={loading || undefined}
          onClick={(event) => loading || toggle(event.currentTarget)}
        >
          {loading
            ? 'Loading the rest…'
            : open
              ? 'Show fewer lines'
              : loadRest
                ? 'Show the rest'
                : `Show ${formatNumber(more)} more lines`}
        </button>
      ) : null}
      {loadError ? <span role="alert"> {loadError}</span> : null}
    </div>
  )
}

/** Opens every closed `<details>`, `until-found` fold and {@link ClampedMarkdown} around `node`, so a find match in it can show. */
export function unfold(node: Node | null): void {
  for (
    let element = node instanceof Element ? node : (node?.parentElement ?? null);
    element;
    element = element.parentElement
  ) {
    if (element instanceof HTMLDetailsElement && !element.open) {
      element.setAttribute('data-instant-disclosure', '')
      element.open = true
    }
    if (element.getAttribute('hidden') === 'until-found') {
      element.removeAttribute('hidden')
      element.dispatchEvent(new Event(BEFORE_MATCH))
    }
    if (element.getAttribute(CLAMP_ATTR) === ClampState.Closed) element.dispatchEvent(new Event(BEFORE_MATCH))
  }
}

/* ---------- Full text of a cut part ---------- */

/** The `part_text.sql` column to read. */
export const PartField = {
  Text: 'text',
  ToolInput: 'tool_input',
} as const
export type PartField = (typeof PartField)[keyof typeof PartField]

/** A text part as `session_transcript.sql` sent it: `shown` may be cut, `chars` is the full length. */
interface FullTextSource {
  chars: number
  shown: string
  nodeId: string
  uid: string
  field?: PartField
  onFull: (text: string) => void
}

/**
 * A loader for the rest of a text that `session_transcript.sql` cut, or `undefined` when the text is whole.
 * - It loads `part_text.sql` and passes the full text to `onFull`.
 * - {@link FullTextButton}, {@link FoldedCode} and {@link ClampedMarkdown} use it, so each block has one control that loads the rest and opens it.
 */
export function fullTextLoader({
  chars,
  shown,
  nodeId,
  uid,
  field = PartField.Text,
  onFull,
}: FullTextSource): (() => Promise<string>) | undefined {
  if (chars <= [...shown].length) return undefined
  return async () => {
    const result = await fetchSessionQuery(SessionQuery.PartText, { node: nodeId, part: uid })
    const value = result.rows[0]?.[field]
    const full = typeof value === 'string' ? value : ''
    onFull(full)
    return full
  }
}

/**
 * "Show all N characters" for a cut text with no fold or clamp of its own (thinking, a subagent report, the compaction summary). Renders nothing when the text is whole.
 */
export function FullTextButton(source: FullTextSource) {
  const loadRest = fullTextLoader(source)
  const { loading, loadError, ensureWhole } = useLoadRest(loadRest)
  if (!loadRest) return null
  return (
    <p className="full-text">
      <button
        type="button"
        className="link-button"
        aria-busy={loading || undefined}
        aria-disabled={loading || undefined}
        onClick={() => void ensureWhole()}
      >
        {loading ? 'Loading the full text…' : `Show all ${formatNumber(source.chars)} characters`}
      </button>
      {loadError ? <span role="alert"> {loadError}</span> : null}
    </p>
  )
}

/**
 * Runs a {@link fullTextLoader} and keeps its busy and error state.
 * - `ensureWhole` resolves true when the whole text is there: at once when `loadRest` is undefined, else after the load. A failed load resolves false and sets `loadError`.
 * - Calls during a load share that load, so a click and a find never fetch twice.
 */
export function useLoadRest(loadRest: (() => Promise<unknown>) | undefined) {
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const loadRef = useRef(loadRest)
  const pending = useRef<Promise<boolean> | null>(null)
  useLayoutEffect(() => {
    loadRef.current = loadRest
  })
  const ensureWhole = useCallback((): Promise<boolean> => {
    const load = loadRef.current
    if (!load) return Promise.resolve(true)
    if (pending.current) return pending.current
    setLoading(true)
    setLoadError(null)
    pending.current = load()
      .then(() => true)
      .catch((failure: unknown) => {
        setLoadError(failure instanceof Error ? failure.message : String(failure))
        return false
      })
      .finally(() => {
        pending.current = null
        setLoading(false)
      })
    return pending.current
  }, [])
  return { loading, loadError, ensureWhole }
}

/**
 * Loads the full text of a cut part that holds find matches past the cut ({@link ReaderContextValue.findLate}), so the reader's find reaches them.
 * - Only parts that the server marked: a common word must not fetch every cut part on the page.
 * - A failed load stays silent: the block's own control still offers the load.
 */
export function useLoadForFind(uid: string, loadRest: (() => Promise<string>) | undefined) {
  const { findLate } = useReader()
  const wanted = Boolean(loadRest) && findLate.has(uid)
  const loadRef = useRef(loadRest)
  useLayoutEffect(() => {
    loadRef.current = loadRest
  })
  useEffect(() => {
    if (wanted) loadRef.current?.().catch(() => undefined)
  }, [wanted])
}

/** A text and its full-text override: `full` is null until a {@link fullTextLoader} ("Read more", "Show the rest", "Show all" or a find) loads it. */
export function useFullText(text: string): [string, (full: string) => void] {
  const [full, setFull] = useState<string | null>(null)
  return [full ?? text, setFull]
}

/* ---------- Markdown (spec U2: no raw HTML) ---------- */

interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
}

/**
 * A remark step that turns each newline inside a paragraph into a line break, as `remark-breaks` does.
 * - For prompts: people type line breaks without Markdown, and plain Markdown would join those lines into one.
 * - Runs after the shared raw-HTML-as-text step, so a multi-line tag such as `<system-reminder>` keeps its lines too.
 */
function softBreaks() {
  const walk = (node: MdNode) => {
    if (!node.children) return
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text' || !child.value?.includes('\n')) {
        walk(child)
        return [child]
      }
      return child.value
        .split('\n')
        .flatMap((value, index): MdNode[] =>
          index === 0 ? [{ type: 'text', value }] : [{ type: 'break' }, { type: 'text', value }],
        )
    })
  }
  return (tree: MdNode) => walk(tree)
}

/** The shared remark list (Streamdown's defaults, then raw HTML as text: `READER_REMARK_PLUGINS` in `shell/markdown/safe-markdown.ts`), with {@link softBreaks} for prompts. */
const REMARK_PLUGINS = READER_REMARK_PLUGINS
const REMARK_PLUGINS_BREAKS: NonNullable<StreamdownProps['remarkPlugins']> = [...REMARK_PLUGINS, softBreaks]
const REHYPE_PLUGINS = READER_REHYPE_PLUGINS
/** The remark and rehype lists of each {@link MarkdownHtml} value, without and with {@link softBreaks}. */
const HTML_PLUGINS = {
  [MarkdownHtml.Text]: { remark: REMARK_PLUGINS, breaks: REMARK_PLUGINS_BREAKS, rehype: REHYPE_PLUGINS },
  [MarkdownHtml.Disclosure]: {
    remark: SUMMARY_REMARK_PLUGINS,
    breaks: [...SUMMARY_REMARK_PLUGINS, softBreaks],
    rehype: SUMMARY_REHYPE_PLUGINS,
  },
} satisfies Record<
  MarkdownHtml,
  {
    remark: StreamdownProps['remarkPlugins']
    breaks: StreamdownProps['remarkPlugins']
    rehype: StreamdownProps['rehypePlugins']
  }
>
const COMPONENTS = READER_COMPONENTS
const READ_ONLY_COMPONENTS: NonNullable<StreamdownProps['components']> = {
  a: ({ children }) => <span>{children}</span>,
  input: ({ checked, type }) =>
    type === 'checkbox' ? (
      <span role="img" aria-label={checked ? 'Checked' : 'Unchecked'}>
        {checked ? '☑' : '☐'}
      </span>
    ) : null,
}

/**
 * The reader's Streamdown controls (reader audit R10): one copy button for code blocks, tables and diagrams. No download and no full screen in a transcript.
 * <agent>The Ask chat keeps the shared `STREAMDOWN_CONTROLS` from `shell/markdown/streamdown-setup.ts`. The copy buttons get the app's `.copy-button` look in `session.css` (`[data-streamdown]` rules).</agent>
 */
const READER_CONTROLS = {
  code: { copy: true, download: false },
  table: { copy: true, download: false, fullscreen: false },
  mermaid: { copy: true, download: false, fullscreen: false, panZoom: true },
} satisfies NonNullable<StreamdownProps['controls']>

// Only ordinary prose can skip the parser. Markdown punctuation, indentation, URLs,
// email addresses, ticket IDs and script-specific formatting all use the full renderer.
const PROSE_LINE = /^[A-Za-z][A-Za-z0-9 .,?!:;'"()’“”–—…-]*$/
const POSSIBLE_TEXT_LINK = /\bwww\.|-[0-9]/i

function plainParagraphs(text: string): string[] | null {
  if (POSSIBLE_TEXT_LINK.test(text)) return null
  const lines = text.split('\n')
  if (lines.some((line) => line !== '' && (!PROSE_LINE.test(line) || line.endsWith(' ')))) return null
  const prose = text.trim()
  return prose ? prose.split(/\n{2,}/) : null
}

/**
 * Markdown of a reply, a prompt, a thinking block or a subagent report, through Streamdown in static mode.
 * - `breaks`: each newline in a paragraph is a line break ({@link softBreaks}). Prompts use it.
 * - `readOnly`: preserves readable text and formatting in a preview, with no links or controls in the tab order.
 * - `html`: how raw HTML shows ({@link MarkdownHtml}). Only AI summaries use `Disclosure`.
 */
export const Markdown = memo(function Markdown({
  text,
  breaks = false,
  className,
  readOnly = false,
  html = MarkdownHtml.Text,
}: {
  text: string
  breaks?: boolean
  className?: string | undefined
  readOnly?: boolean
  html?: MarkdownHtml
}) {
  const prose = plainParagraphs(text)
  const classes = className ? `t-markdown ${className}` : 't-markdown'
  if (prose) {
    return (
      <div className={classes}>
        {prose.map((paragraph, index) => (
          <Fragment key={index}>
            {index > 0 && '\n'}
            <p>
              {breaks
                ? paragraph.split('\n').map((line, lineIndex) => (
                    <Fragment key={lineIndex}>
                      {lineIndex > 0 && (
                        <>
                          <br />
                          {'\n'}
                        </>
                      )}
                      {line}
                    </Fragment>
                  ))
                : paragraph}
            </p>
          </Fragment>
        ))}
      </div>
    )
  }
  return (
    <Streamdown
      mode="static"
      className={classes}
      plugins={STREAMDOWN_PLUGINS}
      remarkPlugins={breaks ? HTML_PLUGINS[html].breaks : HTML_PLUGINS[html].remark}
      rehypePlugins={HTML_PLUGINS[html].rehype}
      components={readOnly ? READ_ONLY_COMPONENTS : COMPONENTS}
      shikiTheme={['github-light', 'github-dark']}
      controls={readOnly ? false : READER_CONTROLS}
      tableMaxHeight="none"
      codeBlockMaxHeight="none"
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  )
})

/* ---------- "Read more" clamp (spec U11) ---------- */

/** How the content of a {@link ClampedMarkdown} compares with its line limit. `session.css` styles each value on `.clamp[data-fit]`. */
const ClampFit = {
  /** Not measured yet, for example in a part that `content-visibility` skips. The box clips at the limit, with no fade and no button, so a long text never shows whole for a frame. */
  Unknown: 'unknown',
  /** At most {@link CLAMP_SLACK_LINES} lines over the limit: the text shows whole. */
  Fits: 'fits',
  /** Longer: the fade and the "Read more" button show. */
  Over: 'over',
} as const
type ClampFit = (typeof ClampFit)[keyof typeof ClampFit]

/** The attribute on the clip box that {@link unfold} reads. */
const CLAMP_ATTR = 'data-clamp'
const ClampState = {
  /** The box clips its text. */
  Closed: 'closed',
  /** The box shows all of its text. */
  Open: 'open',
} as const
type ClampState = (typeof ClampState)[keyof typeof ClampState]

/** A text this many lines over the limit shows whole: a button that hides one or two lines helps nobody. */
const CLAMP_SLACK_LINES = 2

const clampWatchers = new WeakMap<Element, (height: number) => void>()
let clampObserver: ResizeObserver | null = null

/**
 * Calls `onHeight` with the border-box height of `body` each time it changes. Returns the function that stops it.
 * - One `ResizeObserver` serves every clamp on the page (a page holds up to 200 parts).
 * - A part that `content-visibility: auto` skips reports 0. Its first real height comes when it renders near the viewport.
 */
function watchHeight(body: Element, onHeight: (height: number) => void): () => void {
  clampObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries)
      clampWatchers.get(entry.target)?.(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height)
  })
  clampWatchers.set(body, onHeight)
  clampObserver.observe(body)
  return () => {
    clampObserver?.unobserve(body)
    clampWatchers.delete(body)
  }
}

let stopCollapseAnchor: (() => void) | undefined

/** Keep a visible button in place when a long block above it collapses. */
function holdCollapseControl(control: HTMLButtonElement, block: HTMLElement): void {
  const top = control.getBoundingClientRect().top
  const padding = scrollTop()
  if (top < padding || top > innerHeight || block.getBoundingClientRect().top >= padding) return
  stopCollapseAnchor?.()
  const documentRoot = document.documentElement
  documentRoot.setAttribute('data-reader-collapse-anchor', '')
  const container = block.closest<HTMLElement>('.turns') ?? block
  stopCollapseAnchor = settleAt(
    container,
    () => control.getBoundingClientRect().top,
    () => top,
    {
      duration: durationMs(getComputedStyle(block)) + 100,
      onStop: () => {
        stopCollapseAnchor = undefined
        documentRoot.removeAttribute('data-reader-collapse-anchor')
      },
    },
  )
}

/** The text of the control can morph while the live content and adjacent rows resize. */
export function useDisclosureLabel() {
  const labelRef = useRef<HTMLSpanElement>(null)
  const updateLabel = (update: () => void) => {
    scopedTransition(labelRef.current, () => flushSync(update), { waitForPaint: false })
  }
  return { labelRef, updateLabel }
}

/**
 * {@link Markdown} clipped at about `lines` lines, with a fade and a centered "Read more" button; "Show less" when open. The summary, replies and prompts use it.
 * - The button shows only when the text is longer than the limit plus {@link CLAMP_SLACK_LINES}. The height comes from {@link watchHeight}, never from a layout read in render.
 * - Find: the clipped text stays in the page, so browser find and the reader's find reach it.
 *   - Browser find (and a text fragment or a Tab to a clipped link) scrolls the `overflow: hidden` box. The `scroll` listener opens the clamp and moves the page by the same distance, so the match stays in place.
 *   - The reader's find calls {@link unfold}, which fires `beforematch` on a closed box.
 *   - Both open it with no animation, so the match shows at once.
 * - `subject` ends the button's accessible name ("Read more of the reply"), so a list of buttons tells them apart.
 * - `loadRest`: set when the server cut the text ({@link fullTextLoader}). "Read more" then always shows, and each open (a click or a find) first loads the rest. So the block has no second "Show all" control.
 * <agent>No `hidden="until-found"` here: that hides all of an element, and this box must show its first lines. The box is never hidden, only clipped. `CLAMP_ATTR` marks a closed box for {@link unfold}.</agent>
 */
export function ClampedMarkdown({
  text,
  lines,
  breaks = false,
  subject,
  loadRest,
  html,
}: {
  text: string
  lines: number
  breaks?: boolean
  subject?: string
  loadRest?: (() => Promise<unknown>) | undefined
  /** {@link Markdown} `html`. */
  html?: MarkdownHtml
}) {
  const { labelRef, updateLabel } = useDisclosureLabel()
  const boxRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const boxId = useId()
  const [fit, setFit] = useState<ClampFit>(ClampFit.Unknown)
  const [open, setOpen] = useState(false)
  /** True after a find opened the clamp: that open skips the animation. */
  const [instant, setInstant] = useState(false)
  const { loading, loadError, ensureWhole } = useLoadRest(loadRest)

  useEffect(() => {
    const box = boxRef.current
    const body = bodyRef.current
    if (!box || !body) return
    return watchHeight(body, (height) => {
      if (height === 0) return
      const line = parseFloat(getComputedStyle(box).lineHeight)
      if (!Number.isFinite(line)) return
      setFit(height > (lines + CLAMP_SLACK_LINES) * line ? ClampFit.Over : ClampFit.Fits)
    })
  }, [lines])

  useEffect(() => {
    const box = boxRef.current
    if (!box || open) return
    const reveal = () => {
      setInstant(true)
      setOpen(true)
      void ensureWhole()
    }
    const onScroll = () => {
      const shift = box.scrollTop
      if (shift === 0) return
      box.scrollTop = 0
      /** Open first, synchronously: with the page still at its clamped height, a scroll near the page end stops short and leaves the match below the viewport (U11 review). */
      flushSync(reveal)
      scrollBy({ top: shift, behavior: 'instant' })
    }
    /** A `<details>` of an AI summary that opens in the closed box opens the box too, so its text shows. `toggle` does not bubble: the listener uses the capture phase. */
    const onToggle = (event: Event) => {
      if (event.target instanceof HTMLDetailsElement && event.target.open) reveal()
    }
    box.addEventListener('scroll', onScroll)
    box.addEventListener(BEFORE_MATCH, reveal)
    box.addEventListener('toggle', onToggle, true)
    return () => {
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener(BEFORE_MATCH, reveal)
      box.removeEventListener('toggle', onToggle, true)
    }
  }, [open, ensureWhole])

  const toggle = (control: HTMLButtonElement) => {
    if (loading) return
    if (!open && loadRest) {
      const box = boxRef.current
      const animate =
        box &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches &&
        CSS.supports('interpolate-size: allow-keywords')
      if (animate) {
        box.style.blockSize = `${box.getBoundingClientRect().height}px`
        box.setAttribute('data-loading-preview', '')
        // Commit the old height before the fetched text changes the natural height.
        void box.offsetHeight
      }
      const releasePreview = () => {
        if (!animate) return
        box.style.removeProperty('block-size')
        box.removeAttribute('data-loading-preview')
      }
      void ensureWhole().then((whole) => {
        if (!whole) {
          releasePreview()
          return
        }
        updateLabel(() => {
          releasePreview()
          setInstant(false)
          setOpen(true)
        })
      })
      return
    }
    updateLabel(() => {
      const box = boxRef.current
      if (open && box) holdCollapseControl(control, box)
      setInstant(false)
      setOpen((previous) => !previous)
    })
  }
  const state: ClampState = open || fit === ClampFit.Fits ? ClampState.Open : ClampState.Closed
  return (
    <div
      className="clamp"
      data-fit={fit}
      {...(open ? { 'data-open': '' } : {})}
      {...(instant ? { 'data-instant': '' } : {})}
      style={{ '--clamp-lines': lines } as CSSProperties}
    >
      <div ref={boxRef} id={boxId} className="clamp-box" {...{ [CLAMP_ATTR]: state }}>
        <div ref={bodyRef}>
          <Markdown text={text} breaks={breaks} {...(html ? { html } : {})} />
        </div>
      </div>
      {fit === ClampFit.Over || loadRest ? (
        <div className="clamp-foot">
          <button
            type="button"
            className="clamp-toggle"
            aria-expanded={open}
            aria-controls={boxId}
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            onClick={(event) => toggle(event.currentTarget)}
          >
            <span ref={labelRef} className="reader-fold-label">
              {loading ? 'Loading the rest…' : open ? 'Show less' : 'Read more'}
            </span>
            {subject ? <span className="visually-hidden"> {subject}</span> : null}
            <ChevronDownIcon aria-hidden />
          </button>
          {loadError ? <span role="alert"> {loadError}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * A labelled block inside a card: "Output, 12 lines" with a copy button on the right.
 * - `tools`: controls before the copy button, for example the Formatted and Raw switch (`FormatSwitch.tsx`).
 */
export function Section({
  label,
  copy,
  tools,
  children,
}: {
  label: ReactNode
  copy?: { text: string; label: string; load?: (() => Promise<string>) | undefined }
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="t-section">
      <header className="t-section-head">
        <span className="t-section-label">{label}</span>
        {tools}
        {copy?.text ? <CopyButton text={copy.text} label={copy.label} load={copy.load} /> : null}
      </header>
      {children}
    </section>
  )
}
