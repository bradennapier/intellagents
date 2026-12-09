import 'katex/dist/katex.min.css'
import { cjk } from '@streamdown/cjk'
import { code } from '@streamdown/code'
import type { MathPlugin } from '@streamdown/math'
import { createMermaidPlugin, type MermaidConfig } from '@streamdown/mermaid'
import type { KatexOptions } from 'katex'
import remarkMath from 'remark-math'
import type { StreamdownProps } from 'streamdown'
import { rehypeMath } from './rehype-math'

/**
 * The safe Markdown parts live in `safe-markdown.ts`, a module with no heavy plugin, so a light view (the Sessions description) can import them without Mermaid, KaTeX or the code highlighter.
 * They are re-exported here, so every view still imports them from one place.
 */
export {
  dropUnsafeIds,
  LINK_PROTOCOLS,
  MarkdownHtml,
  MarkdownLink,
  READER_COMPONENTS,
  READER_REHYPE_PLUGINS,
  READER_REMARK_PLUGINS,
  SAFE_ID_PREFIX,
  SANITIZE_PLUGIN,
  SUMMARY_REHYPE_PLUGINS,
  SUMMARY_REMARK_PLUGINS,
} from './safe-markdown'

/**
 * KaTeX limits for text from transcripts and chat answers. `@streamdown/math` passes only `errorColor`, so KaTeX would run with no size limit.
 * - `errorColor`: the subtle text color, so a bad formula reads as quiet text.
 * - `maxSize`: caps every size that the text gives (`\rule`, `\kern`, `\hspace`) at 10 em. Without it, `$$\rule{500em}{500em}$$` draws a block far larger than the page.
 * - `maxExpand`: pins KaTeX's default of 1,000 macro expansions, so a recursive `\def` stops with an error and cannot hang the tab.
 * - `trust`: false refuses `\href`, `\url`, `\includegraphics` and `\htmlClass`, so a formula can add no link, image or class.
 * - `strict`: `'ignore'` renders non-standard LaTeX without a console warning for each formula.
 */
export const KATEX_OPTIONS = {
  errorColor: 'var(--fg-subtle)',
  maxSize: 10,
  maxExpand: 1000,
  trust: false,
  strict: 'ignore',
} as const satisfies KatexOptions

// Mermaid calculates shades from hex colors and cannot use CSS custom properties.
const diagramColors = {
  darkMode: true,
  primaryColor: '#10274a',
  primaryTextColor: '#f5f8fc',
  primaryBorderColor: '#5aa7ff',
  lineColor: '#8e9bad',
  secondaryColor: '#27323f',
  tertiaryColor: '#1a222e',
  edgeLabelBackground: '#121821',
  textColor: '#c2cbd8',
}

/**
 * Config keys that a diagram's `%%{init: …}%%` directive or front matter cannot change.
 * - The first 6 keys are Mermaid 12.4.0's default `secure` list (`defaultConfig.secure`). Setting `secure` replaces that list, so it is copied here.
 * - `htmlLabels`, `themeCSS` and `flowchart` are added: without them, a diagram in a transcript can turn on HTML labels or inject its own CSS (for example `position: fixed`).
 * - `theme` and `themeVariables` are added so a diagram cannot replace the explorer's colors (agent prompt: "Do not set a Mermaid theme or an init line").
 * <agent>`streamdown-setup.test.ts` fails when a Mermaid upgrade adds a default key that this list lacks.</agent>
 */
export const MERMAID_SECURE = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'htmlLabels',
  'themeCSS',
  'flowchart',
  'theme',
  'themeVariables',
]

/**
 * Mermaid with the strict security level and SVG text labels.
 * - `htmlLabels: false` keeps labels as SVG `<text>`. HTML labels need `<foreignObject>`, which the Trusted Types policy (DOMPurify SVG profile) removes.
 */
export const MERMAID_CONFIG = {
  securityLevel: 'strict',
  secure: MERMAID_SECURE,
  htmlLabels: false,
  flowchart: { htmlLabels: false, padding: 14, nodeSpacing: 36, rankSpacing: 44 },
  theme: 'base',
  themeVariables: {
    fontFamily: 'system-ui, sans-serif',
    fontSize: '14px',
    ...diagramColors,
  },
} satisfies MermaidConfig

const mermaid = createMermaidPlugin({ config: MERMAID_CONFIG })

/**
 * The math plugin of Streamdown, in the shape of `@streamdown/math`, with {@link KATEX_OPTIONS}.
 * - The rehype step is {@link rehypeMath}, not `rehype-katex`: `rehype-katex` parses each formula with `innerHTML`, so in production each formula went through the Trusted Types policy and logged a warning.
 * <agent>`remark-math` is a direct dependency at the version that `@streamdown/math` 1.0.4 uses. Upgrade them together.</agent>
 */
const math: MathPlugin = {
  name: 'katex',
  type: 'math',
  remarkPlugin: [remarkMath, { singleDollarTextMath: false }],
  rehypePlugin: [rehypeMath, KATEX_OPTIONS],
  getStyles() {
    return 'katex/dist/katex.min.css'
  },
}

/**
 * Code highlighting, Mermaid diagrams, KaTeX math and CJK text, for every Markdown view: the Ask chat (`ask/components/MarkdownText.tsx`) and the reader (`views/session/reader/widgets.tsx`).
 * - Math uses `$$…$$`, inline or as a block. One `$` stays text, because replies often hold dollar amounts ("$0.42 to $1.10"). Its KaTeX limits: {@link KATEX_OPTIONS}.
 * - The KaTeX CSS and fonts are bundled (`katex/dist/katex.min.css`), so they load from `'self'` under the CSP.
 * - Streamdown puts the KaTeX rehype step after the view's own rehype list, so `sanitize` never strips the KaTeX markup.
 * <agent>Change plugins here only, so the two views never drift. Each view keeps its own remark and rehype lists (the reader shows raw HTML as text, the Ask chat keeps `raw`), but both take {@link SANITIZE_PLUGIN} from here. The reader keeps its own controls (`READER_CONTROLS` in `views/session/reader/widgets.tsx`: copy only, reader audit R10).</agent>
 */
export const STREAMDOWN_PLUGINS = { code, mermaid, math, cjk } satisfies NonNullable<StreamdownProps['plugins']>

/** The Ask chat's controls: copy and download for code blocks and tables. Diagrams also get fullscreen and pan and zoom. The reader uses its own, copy-only set. */
export const STREAMDOWN_CONTROLS = {
  code: true,
  table: true,
  mermaid: { fullscreen: true, download: true, copy: true, panZoom: true },
} satisfies NonNullable<StreamdownProps['controls']>
