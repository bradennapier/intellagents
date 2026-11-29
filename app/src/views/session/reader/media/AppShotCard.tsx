import { type KeyboardEvent, useMemo, useRef, useState } from 'react'
import { formatNumber } from '../../../../data/format'
import { useLoadRest } from '../widgets'
import { type AppShot, type AppShotElement, appShotLabel } from './app-shot'
import type { MediaItem } from './media-model'
import './app-shot.css'

/** One row of the flat tree: an element and its level. */
interface TreeRow {
  element: AppShotElement
  level: number
}

function rowsOf(root: AppShotElement | null): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (element: AppShotElement, level: number) => {
    rows.push({ element, level })
    for (const child of element.children) walk(child, level + 1)
  }
  if (root) walk(root, 1)
  return rows
}

/** The words of one element row: its name, value and description. All are captured text, so they render as React text only. */
const elementText = (element: AppShotElement): string =>
  [element.name, element.value ? `= ${element.value}` : '', element.description].filter(Boolean).join(' ')

/**
 * The element tree of an app shot: an ARIA tree with one tab stop. The arrow keys, Home and End move between elements.
 * - Pointing at or focusing an element calls `onActive`, and the card draws the element's box on the image. When the pointer leaves, the
 *   box goes back to the focused element, so a scroll under a still pointer does not clear the box of the keyboard user.
 */
function ElementTree({
  rows,
  active,
  onActive,
}: {
  rows: readonly TreeRow[]
  active: number | null
  onActive: (index: number | null) => void
}) {
  const [focus, setFocus] = useState(0)
  const items = useRef<(HTMLLIElement | null)[]>([])
  const move = (index: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, index))
    setFocus(next)
    items.current[next]?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) move(focus + step)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(rows.length - 1)
    else return
    event.preventDefault()
  }
  return (
    <ul
      role="tree"
      aria-label="Elements of the captured window"
      className="app-shot-tree"
      onKeyDown={onKeyDown}
      onPointerLeave={() => onActive(items.current.includes(document.activeElement as HTMLLIElement) ? focus : null)}
    >
      {rows.map(({ element, level }, index) => (
        <li
          key={index}
          ref={(node) => {
            items.current[index] = node
          }}
          role="treeitem"
          aria-level={level}
          aria-selected={active === index}
          tabIndex={index === focus ? 0 : -1}
          className="app-shot-element"
          style={{ paddingInlineStart: `calc(${level - 1} * var(--space-3))` }}
          data-bounds={element.bounds ? '' : undefined}
          onFocus={() => {
            setFocus(index)
            onActive(index)
          }}
          onPointerEnter={() => onActive(index)}
        >
          <span className="app-shot-role mono">{element.role || 'element'}</span>
          {elementText(element) ? <span className="app-shot-text">{elementText(element)}</span> : null}
          {element.state.map((flag) => (
            <span key={flag} className="badge app-shot-flag">
              {flag}
            </span>
          ))}
        </li>
      ))}
    </ul>
  )
}

/**
 * One app shot (docs/specs/app-shots): the app name and window title, the image, and the element tree in a closed disclosure.
 * - `image`: the stored original, else the transcript copy, else null (the card says that the image is not stored).
 * - `imagePending`: the media index still loads, so the card waits before it says that the image is not stored.
 * - `loadRest`: the loader of the full prompt text. A cut block shows a button that loads it, and the parent then passes the whole shot.
 * <agent>Every string of the shot is untrusted text from another app: render it as React text only, never as HTML or a URL.</agent>
 */
export function AppShotCard({
  shot,
  image,
  imagePending = false,
  loadRest,
}: {
  shot: AppShot
  image: MediaItem | null
  imagePending?: boolean
  loadRest?: (() => Promise<unknown>) | undefined
}) {
  const rows = useMemo(() => rowsOf(shot.root), [shot.root])
  const [active, setActive] = useState<number | null>(null)
  const { loading, loadError, ensureWhole } = useLoadRest(shot.complete ? undefined : loadRest)
  const label = appShotLabel(shot)
  const box = active !== null ? rows[active]?.element.bounds : null
  const size = shot.imageSize
  return (
    <figure className="app-shot">
      <figcaption className="app-shot-head">
        <span className="app-shot-app">{shot.appName || 'App shot'}</span>
        {shot.windowTitle ? <span className="app-shot-title">{shot.windowTitle}</span> : null}
        {size ? <span className="app-shot-size mono">{`${size.width} × ${size.height}`}</span> : null}
      </figcaption>
      {image?.url ? (
        <div className="app-shot-frame">
          <img src={image.url} alt={`App shot: ${label}`} loading="lazy" decoding="async" />
          {box && size ? (
            <div
              aria-hidden="true"
              className="app-shot-box"
              style={{
                left: `${(box.x / size.width) * 100}%`,
                top: `${(box.y / size.height) * 100}%`,
                width: `${(box.width / size.width) * 100}%`,
                height: `${(box.height / size.height) * 100}%`,
              }}
            />
          ) : null}
        </div>
      ) : (
        <p className="t-muted">{imagePending ? 'Loading the image…' : 'The image of this app shot is not stored.'}</p>
      )}
      {rows.length ? (
        <details className="disclose app-shot-details">
          <summary>
            Element tree, {formatNumber(shot.elementCount)} {shot.elementCount === 1 ? 'element' : 'elements'}
          </summary>
          <ElementTree rows={rows} active={active} onActive={setActive} />
          {shot.treeCut ? (
            <p className="t-muted">
              The tree is longer. The reader shows the first {formatNumber(rows.length)} elements.
            </p>
          ) : null}
        </details>
      ) : !shot.complete && loadRest ? (
        <p className="app-shot-load">
          <button
            type="button"
            className="link-button"
            aria-busy={loading || undefined}
            onClick={() => void ensureWhole()}
          >
            {loading ? 'Loading the element tree…' : 'Load the element tree'}
          </button>
          {loadError ? <span role="alert"> {loadError}</span> : null}
        </p>
      ) : null}
    </figure>
  )
}
