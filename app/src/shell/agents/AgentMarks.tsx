import './agents.css'
import { BotIcon, WorkflowIcon } from 'lucide-react'
import { useId } from 'react'
import { Harness, harnessLabel, modelLabel } from '../../gallery/format'
import { BrandVendor, markVendor, modelVendor, type Vendor, vendorLabel } from './model-vendor'
import { VENDOR_ICONS } from './vendor-icons'

interface MarkProps {
  /** The accessible name. Omit it when visible text next to the mark already names the program: the mark is then hidden from assistive technology. */
  title?: string
  className?: string
}

/**
 * Each mark keeps its source view box. CSS sets its size and color.
 * - A named mark has `aria-label` and a `title` attribute, never a `<title>` child: the attribute shows in the app's HTML tooltip (`shell/tip/text-tip.ts`), and a `<title>` child is held back only while the pointer or focus is on it.
 */
function Mark({ title, className = '', path, viewBox = '0 0 24 24' }: MarkProps & { path: string; viewBox?: string }) {
  return (
    <svg
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid"
      fill="currentColor"
      className={`agent-mark ${className}`}
      {...(title ? { role: 'img', 'aria-label': title, title } : { 'aria-hidden': true })}
    >
      <path d={path} />
    </svg>
  )
}

/**
 * The Claude mark, for Claude Code.
 * - Source: the SVG supplied by the user on 2026-11-18.
 */
export function ClaudeMark(props: MarkProps) {
  return (
    <Mark
      {...props}
      className={`agent-mark-claude ${props.className ?? ''}`}
      viewBox="0 0 256 257"
      path="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0l10.63 1.426 4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999z"
    />
  )
}

/**
 * The OpenAI mark, for Codex.
 * - Source: the SVG supplied by the user on 2026-11-18.
 */
export function OpenAIMark(props: MarkProps) {
  return (
    <Mark
      {...props}
      className={`agent-mark-openai ${props.className ?? ''}`}
      viewBox="0 0 256 260"
      path="M239.184 106.203a64.72 64.72 0 0 0-5.576-53.103C219.452 28.459 191 15.784 163.213 21.74A65.586 65.586 0 0 0 52.096 45.22a64.72 64.72 0 0 0-43.23 31.36c-14.31 24.602-11.061 55.634 8.033 76.74a64.67 64.67 0 0 0 5.525 53.102c14.174 24.65 42.644 37.324 70.446 31.36a64.72 64.72 0 0 0 48.754 21.744c28.481.025 53.714-18.361 62.414-45.481a64.77 64.77 0 0 0 43.229-31.36c14.137-24.558 10.875-55.423-8.083-76.483m-97.56 136.338a48.4 48.4 0 0 1-31.105-11.255l1.535-.87 51.67-29.825a8.6 8.6 0 0 0 4.247-7.367v-72.85l21.845 12.636c.218.111.37.32.409.563v60.367c-.056 26.818-21.783 48.545-48.601 48.601M37.158 197.93a48.35 48.35 0 0 1-5.781-32.589l1.534.921 51.722 29.826a8.34 8.34 0 0 0 8.441 0l63.181-36.425v25.221a.87.87 0 0 1-.358.665l-52.335 30.184c-23.257 13.398-52.97 5.431-66.404-17.803M23.549 85.38a48.5 48.5 0 0 1 25.58-21.333v61.39a8.29 8.29 0 0 0 4.195 7.316l62.874 36.272-21.845 12.636a.82.82 0 0 1-.767 0L41.353 151.53c-23.211-13.454-31.171-43.144-17.804-66.405zm179.466 41.695-63.08-36.63L161.73 77.86a.82.82 0 0 1 .768 0l52.233 30.184a48.6 48.6 0 0 1-7.316 87.635v-61.391a8.54 8.54 0 0 0-4.4-7.213m21.742-32.69-1.535-.922-51.619-30.081a8.39 8.39 0 0 0-8.492 0L99.98 99.808V74.587a.72.72 0 0 1 .307-.665l52.233-30.133a48.652 48.652 0 0 1 72.236 50.391zM88.061 139.097l-21.845-12.585a.87.87 0 0 1-.41-.614V65.685a48.652 48.652 0 0 1 79.757-37.346l-1.535.87-51.67 29.825a8.6 8.6 0 0 0-4.246 7.367zm11.868-25.58L128.067 97.3l28.188 16.218v32.434l-28.086 16.218-28.188-16.218z"
    />
  )
}

/** The outline of the Antigravity mark (LobeHub `icons/antigravity.svg`): the one-color mark, and the mask of the color mark. */
const ANTIGRAVITY_PATH =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z'

/** The blurred color shapes of the color Antigravity mark, each with the box and the blur of its filter (LobeHub `icons/antigravity-color.svg`). */
const ANTIGRAVITY_BLOBS: readonly {
  d: string
  fill: string
  x: number
  y: number
  width: number
  height: number
  blur: number
}[] = [
  {
    d: 'M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z',
    fill: '#FFE432',
    x: -3.288,
    y: -11.917,
    width: 19.838,
    height: 17.587,
    blur: 1.117,
  },
  {
    d: 'M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z',
    fill: '#FC413D',
    x: 4.251,
    y: -13.493,
    width: 38.9,
    height: 38.565,
    blur: 5.4,
  },
  {
    d: 'M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z',
    fill: '#00B95C',
    x: -21.889,
    y: -10.592,
    width: 40.955,
    height: 36.517,
    blur: 4.591,
  },
  {
    d: 'M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z',
    fill: '#00B95C',
    x: -21.889,
    y: -10.592,
    width: 40.955,
    height: 36.517,
    blur: 4.591,
  },
  {
    d: 'M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z',
    fill: '#00B95C',
    x: -19.099,
    y: -10.278,
    width: 36.632,
    height: 36.595,
    blur: 4.591,
  },
  {
    d: 'M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z',
    fill: '#3186FF',
    x: 0.981,
    y: 8.758,
    width: 33.533,
    height: 34.087,
    blur: 4.363,
  },
  {
    d: 'M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z',
    fill: '#FBBC04',
    x: -6.143,
    y: -21.659,
    width: 35.978,
    height: 35.276,
    blur: 3.954,
  },
  {
    d: 'M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z',
    fill: '#3186FF',
    x: -11.96,
    y: -0.46,
    width: 45.114,
    height: 46.523,
    blur: 3.531,
  },
  {
    d: 'M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z',
    fill: '#749BFF',
    x: 10.485,
    y: 0.58,
    width: 25.094,
    height: 24.054,
    blur: 3.159,
  },
  {
    d: 'M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z',
    fill: '#FC413D',
    x: 5.833,
    y: -12.467,
    width: 33.508,
    height: 30.007,
    blur: 2.669,
  },
  {
    d: 'M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z',
    fill: '#FFEE48',
    x: -8.355,
    y: -8.876,
    width: 22.194,
    height: 26.151,
    blur: 3.303,
  },
]

/**
 * The Antigravity mark in color, for Antigravity (agy).
 * - Source: `@lobehub/icons-static-svg` 1.107.0, `icons/antigravity-color.svg` (github.com/lobehub/lobe-icons). License: MIT. The `<title>` of the source is left out.
 * - Each mask and filter `id` starts with this instance's `useId`: a page shows many marks, and a repeated `id` makes every mark use the first one's mask.
 */
export function AntigravityMark({ title, className = '' }: MarkProps) {
  const id = useId()
  return (
    <svg
      viewBox="0 0 24 24"
      preserveAspectRatio="xMidYMid"
      className={`agent-mark agent-mark-antigravity-color ${className}`}
      {...(title ? { role: 'img', 'aria-label': title, title } : { 'aria-hidden': true })}
    >
      <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x="0" y="1" width="24" height="23">
        <path d={ANTIGRAVITY_PATH} fill="#fff" />
      </mask>
      <g mask={`url(#${id}-mask)`}>
        {ANTIGRAVITY_BLOBS.map((blob, index) => (
          <g key={index} filter={`url(#${id}-blur-${index})`}>
            <path d={blob.d} fill={blob.fill} />
          </g>
        ))}
      </g>
      <defs>
        {ANTIGRAVITY_BLOBS.map((blob, index) => (
          <filter
            key={index}
            id={`${id}-blur-${index}`}
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            x={blob.x}
            y={blob.y}
            width={blob.width}
            height={blob.height}
          >
            <feGaussianBlur stdDeviation={blob.blur} />
          </filter>
        ))}
      </defs>
    </svg>
  )
}

/**
 * The Antigravity mark in one color, for a place that needs one color.
 * - Source: `@lobehub/icons-static-svg` 1.107.0, `icons/antigravity.svg` (github.com/lobehub/lobe-icons). License: MIT.
 * - It takes `--brand-antigravity` (`ui.css`, through `.agent-mark-antigravity` in agents.css).
 */
export function AntigravityMonoMark(props: MarkProps) {
  return <Mark {...props} className={`agent-mark-antigravity ${props.className ?? ''}`} path={ANTIGRAVITY_PATH} />
}

/**
 * The GitHub mark, for repository links.
 * - Source: `simple-icons` 13.21.0, `icons/github.svg` (cdn.jsdelivr.net). License: CC0-1.0.
 */
export function GitHubMark(props: MarkProps) {
  return (
    <Mark
      {...props}
      path="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
    />
  )
}

/** The letter π, drawn for this app: the Pi mark when the model of a Pi session has no known vendor. */
const PI_PATH =
  'M3 5h18v2.6H3zM7.2 7.6h2.7v6.2c0 2.6-.6 4.6-1.9 6.2H5.1c1.4-1.6 2.1-3.6 2.1-6.2zM14.2 7.6h2.7v9.1c0 .9.4 1.3 1.2 1.3h1.6v2.5h-2.4c-2.1 0-3.1-1.1-3.1-3.3z'

/** The mark of Pi (pi.dev) for a session whose model has no known vendor. It takes the text color. */
export function PiMark(props: MarkProps) {
  return <Mark {...props} className={`agent-mark-pi ${props.className ?? ''}`} path={PI_PATH} />
}

/**
 * Removes the `<title>` child that each `@lobehub/icons` brand component draws.
 * - A mark has its name in `aria-label` and a `title` attribute ({@link Mark}). A `<title>` child adds a native tooltip next to the HTML tooltip of `shell/tip/text-tip.ts`, and on a decorative mark it shows the text of the brand file ("Azure" for Microsoft).
 * - The brand component sets its children after the props, so no prop removes the `<title>`. React does not put it back: its props never change.
 */
const dropTitle = (svg: SVGSVGElement | null) => {
  svg?.querySelector(':scope > title')?.remove()
}

/**
 * The mark of a model vendor ({@link modelVendor}).
 * - A {@link BrandVendor} shows the Claude or OpenAI mark, with its brand color.
 * - Any other vendor shows its one-color brand component of {@link VENDOR_ICONS} in the text color.
 */
export function VendorMark({ vendor, title, className = '' }: MarkProps & { vendor: Vendor }) {
  if (vendor === BrandVendor.claude) return <ClaudeMark className={className} {...(title ? { title } : {})} />
  if (vendor === BrandVendor.openai) return <OpenAIMark className={className} {...(title ? { title } : {})} />
  const { Icon } = VENDOR_ICONS[vendor]
  return (
    <Icon
      ref={dropTitle}
      className={`agent-mark agent-mark-vendor ${className}`}
      {...(title ? { role: 'img', 'aria-label': title, title } : { 'aria-hidden': true })}
    />
  )
}

/**
 * The mark of an agent program (`harness`): Claude for Claude Code, OpenAI for Codex, the color Antigravity mark for Antigravity, π for Pi, a neutral robot for any other program.
 * - The Claude and OpenAI marks take the brand tokens `--brand-claude` and `--brand-openai` (`ui.css`, through `.agent-mark-claude` and `.agent-mark-openai` in agents.css). The robot and π take the text color.
 * - A session on a model of another vendor shows the {@link VendorMark} of that vendor ({@link markVendor}): a Claude Code session on `x-ai/grok-4` shows the Grok mark.
 *   Its accessible name then also names the model, for example "Claude Code, Grok 4".
 */
export function HarnessMark({ harness, title, model = '' }: { harness: string; title?: boolean; model?: string }) {
  const name = title ? harnessLabel(harness) || 'Agent' : undefined
  const vendor = markVendor(harness, model)
  if (vendor) {
    const label = name ? `${name}, ${modelLabel(model) || vendorLabel(vendor)}` : undefined
    return <VendorMark vendor={vendor} {...(label ? { title: label } : {})} />
  }
  if (harness === Harness.claude_code) return <ClaudeMark {...(name ? { title: name } : {})} />
  if (harness === Harness.codex) return <OpenAIMark {...(name ? { title: name } : {})} />
  if (harness === Harness.antigravity) return <AntigravityMark {...(name ? { title: name } : {})} />
  if (harness === Harness.pi) return <PiMark {...(name ? { title: name } : {})} />
  return name ? (
    <BotIcon className="agent-mark" role="img" aria-label={name} />
  ) : (
    <BotIcon className="agent-mark" aria-hidden />
  )
}

/**
 * The decorative mark of one model row: the vendor of `model`, else the {@link HarnessMark} of its agent program.
 * - Unlike {@link HarnessMark}, a model of the program's own vendor also shows its vendor: an Antigravity row on `gemini-3-pro` shows the Gemini mark.
 */
export function ModelMark({ harness, model }: { harness: string; model: string }) {
  const vendor = modelVendor(model)
  return vendor ? <VendorMark vendor={vendor} /> : <HarnessMark harness={harness} />
}

/** The mark of the workflow segment. */
export function WorkflowMark() {
  return <WorkflowIcon className="agent-mark" aria-hidden />
}
