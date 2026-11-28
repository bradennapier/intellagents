import './media.css'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  FileTextIcon,
  ImageOffIcon,
  MessageSquareQuoteIcon,
  MessagesSquareIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react'
import {
  type KeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { formatBytes, formatNumber } from '../../../../data/format'
import { MediaKind, type MediaItem, type T3Context } from './media-model'

/** Zoom steps of the viewer, as a multiple of the image's own pixel size. */
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8] as const

/** The light-dismiss attribute of a modal dialog (modern-web-guidance "light-dismiss-a-dialog"). React's types do not list it yet. */
const LIGHT_DISMISS = { closedby: 'any' } as Record<string, string>

const kindLabel = (item: MediaItem): string =>
  item.kind === MediaKind.Image ? 'Image' : item.kind === MediaKind.Pdf ? 'PDF' : 'File'

/** "Image · PNG · 120 KB", from what the record gives. */
export function mediaFacts(item: MediaItem): string {
  const facts: string[] = [kindLabel(item)]
  const subtype = item.type?.split('/')[1]
  if (subtype && item.kind !== MediaKind.Pdf) facts.push(subtype.replace('+xml', '').toUpperCase())
  if (item.bytes) facts.push(formatBytes(item.bytes))
  return facts.join(' · ')
}

const FileKindIcon = ({ item }: { item: MediaItem }) =>
  item.kind === MediaKind.Pdf || item.type?.startsWith('text/') ? (
    <FileTextIcon aria-hidden />
  ) : (
    <FileIcon aria-hidden />
  )

export interface MediaViewerProps {
  items: readonly MediaItem[]
  /** The open item. Null: the dialog is closed. */
  index: number | null
  onIndex: (index: number) => void
  onClose: () => void
  /** The accessible name of the dialog, for example "Attachments of the prompt". */
  label: string
  /** An extra action for the open item, for example a link to its event in the transcript. */
  itemAction?: ((item: MediaItem) => ReactNode) | undefined
  /** Keys of the items whose URL failed to load. The gallery owns the set, so its thumbnails and the viewer agree. */
  failed: ReadonlySet<string>
  onFailed: (key: string) => void
}

/**
 * The full-screen media viewer: a modal `<dialog>` with light dismiss (modern-web-guidance "dialog", "light-dismiss-a-dialog").
 * - Header: the title, the tools (the item action and zoom), the file actions (download, open) and the close button. In a narrow
 *   dialog `media.css` moves the tools to a second row. The zoom level is also the "fit to the screen" button.
 * - Images: fit to the screen, zoom with the buttons, the + and - keys, Ctrl or Cmd with the wheel, or a double click. Drag to pan a zoomed image.
 * - PDF: the browser's PDF viewer in a frame (`frame-src 'self'` in the app CSP; `explorer/lib/media.mjs` lets the app frame it).
 * - Other files: a download only. The server never shows them inline.
 * - Left and Right arrows, Home and End move between items. Escape, a click on the backdrop and the close button close it.
 * - The close button takes the focus on open. The browser returns the focus to the thumbnail that opened the viewer.
 */
export function MediaViewer({
  items,
  index,
  onIndex,
  onClose,
  label,
  itemAction,
  failed: failedKeys,
  onFailed,
}: MediaViewerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  /** The close button takes the focus when the viewer opens: the first control in the header can be a link that leaves the page. */
  const closeRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const open = index !== null
  const item = index === null ? null : (items[index] ?? null)
  /** Null: fit to the stage. A number: that multiple of the image's own pixel size. */
  const [zoom, setZoom] = useState<number | null>(null)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const failed = item ? failedKeys.has(item.key) : false
  /** True while the open item is an image that can show: the zoom controls and keys work only then. */
  const zoomable = item?.kind === MediaKind.Image && Boolean(item.url) && !failed

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      closeRef.current?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  useEffect(() => {
    setZoom(null)
    setNatural(null)
  }, [item?.key])

  /** The zoom of a fitted image, so the first zoom step goes up from what the user sees. */
  const fitScale = (): number => {
    const image = stageRef.current?.querySelector('img')
    return image && natural ? image.getBoundingClientRect().width / natural.width : 1
  }
  const zoomBy = (direction: 1 | -1) => {
    const current = zoom ?? fitScale()
    const next =
      direction > 0
        ? ZOOM_STEPS.find((step) => step > current + 0.01)
        : [...ZOOM_STEPS].reverse().find((step) => step < current - 0.01)
    setZoom(next ?? (direction > 0 ? ZOOM_STEPS.at(-1)! : ZOOM_STEPS[0]))
  }

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !zoomable) return
    /** Ctrl or Cmd with the wheel zooms the image, not the page. Not passive, so it can stop the browser zoom. */
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(event.deltaY < 0 ? 1 : -1)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  })

  const step = (to: number) => {
    if (!items.length) return
    onIndex((to + items.length) % items.length)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (index === null || event.altKey || event.ctrlKey || event.metaKey) return
    const handled: Record<string, () => void> = {
      ArrowLeft: () => step(index - 1),
      ArrowRight: () => step(index + 1),
      Home: () => onIndex(0),
      End: () => onIndex(items.length - 1),
      '+': () => zoomBy(1),
      '=': () => zoomBy(1),
      '-': () => zoomBy(-1),
      '0': () => setZoom(null),
    }
    const action = handled[event.key]
    if (!action || (event.target instanceof HTMLElement && event.target.closest('input, textarea, select'))) return
    if (event.key.length === 1 && !zoomable) return
    event.preventDefault()
    action()
  }

  /** Drag to pan a zoomed image: the stage scrolls under the pointer. */
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom === null || event.button !== 0) return
    const stage = event.currentTarget
    drag.current = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop }
    stage.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start) return
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
  }
  const endDrag = () => {
    drag.current = null
  }

  const zoomText = zoom === null ? 'Fit' : `${Math.round(zoom * 100)}%`
  const action = item ? itemAction?.(item) : null
  return (
    <dialog
      ref={dialogRef}
      className="media-viewer"
      aria-labelledby={titleId}
      onClose={onClose}
      onKeyDown={onKeyDown}
      {...LIGHT_DISMISS}
    >
      {item ? (
        <>
          <header className="media-viewer-bar">
            <div className="media-viewer-title">
              <strong id={titleId} title={item.name}>
                {item.name}
              </strong>
              <span>
                {items.length > 1 ? `${formatNumber((index ?? 0) + 1)} of ${formatNumber(items.length)} · ` : ''}
                {mediaFacts(item)}
                <span className="media-viewer-context"> · {label}</span>
              </span>
            </div>
            {action || zoomable ? (
              <div className="media-viewer-tools" role="group" aria-label="Viewer actions">
                {action}
                {zoomable ? (
                  <div className="media-viewer-group">
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => zoomBy(-1)}
                      aria-label="Zoom out"
                      title="Zoom out"
                      aria-keyshortcuts="-"
                    >
                      <ZoomOutIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="media-zoom-level"
                      onClick={() => setZoom(null)}
                      aria-pressed={zoom === null}
                      aria-label={zoom === null ? 'Fit to the screen' : `${zoomText}: fit to the screen`}
                      title="Fit to the screen"
                      aria-keyshortcuts="0"
                    >
                      {zoomText}
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => zoomBy(1)}
                      aria-label="Zoom in"
                      title="Zoom in"
                      aria-keyshortcuts="+"
                    >
                      <ZoomInIcon aria-hidden />
                    </button>
                    <output className="visually-hidden" aria-live="polite">
                      {zoom === null ? 'The image fits the screen.' : `Zoom ${zoomText}.`}
                    </output>
                  </div>
                ) : null}
              </div>
            ) : null}
            {item.downloadUrl || (item.url && item.kind !== MediaKind.File) ? (
              <div className="media-viewer-group media-viewer-files" role="group" aria-label="File actions">
                {item.downloadUrl ? (
                  <a
                    className="icon-button"
                    href={item.downloadUrl}
                    download={item.downloadName ?? item.name}
                    aria-label={`Download ${item.name}`}
                    title="Download"
                  >
                    <DownloadIcon aria-hidden />
                  </a>
                ) : null}
                {item.url && item.kind !== MediaKind.File ? (
                  <a
                    className="icon-button"
                    href={item.url}
                    target="_blank"
                    rel="noopener"
                    aria-label="Open the original in a new tab"
                    title="Open the original in a new tab"
                  >
                    <ExternalLinkIcon aria-hidden />
                  </a>
                ) : null}
              </div>
            ) : null}
            <button
              ref={closeRef}
              type="button"
              className="icon-button media-viewer-close"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close the viewer"
              title="Close"
            >
              <XIcon aria-hidden />
            </button>
          </header>
          <div
            ref={stageRef}
            className="media-viewer-stage"
            data-kind={item.kind}
            data-zoom={zoom === null ? 'fit' : 'zoomed'}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {!item.url || failed ? (
              <div className="media-viewer-panel" role="status">
                <ImageOffIcon aria-hidden />
                <p>
                  {item.missing ?? item.failText ?? 'The file is not stored. The record keeps its name and size only.'}
                </p>
              </div>
            ) : item.kind === MediaKind.Image ? (
              <img
                src={item.url}
                alt={item.name}
                decoding="async"
                draggable={false}
                style={
                  zoom !== null && natural
                    ? { inlineSize: `${natural.width * zoom}px`, blockSize: `${natural.height * zoom}px` }
                    : undefined
                }
                onLoad={(event) =>
                  setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
                }
                onError={() => onFailed(item.key)}
                onDoubleClick={() => setZoom(zoom === null ? 1 : null)}
              />
            ) : item.kind === MediaKind.Pdf ? (
              <iframe src={item.url} title={item.name} />
            ) : (
              <div className="media-viewer-panel">
                <FileKindIcon item={item} />
                <p>This file type opens only as a download, so no script in it can run on this site.</p>
                {item.downloadUrl ? (
                  <a
                    className="media-viewer-download"
                    href={item.downloadUrl}
                    download={item.downloadName ?? item.name}
                  >
                    <DownloadIcon aria-hidden />
                    Download {item.name}
                  </a>
                ) : null}
              </div>
            )}
            {items.length > 1 ? (
              <>
                <button
                  type="button"
                  className="icon-button media-viewer-step"
                  data-step="previous"
                  onClick={() => step((index ?? 0) - 1)}
                  aria-label="Previous file"
                  aria-keyshortcuts="ArrowLeft"
                >
                  <ChevronLeftIcon aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-button media-viewer-step"
                  data-step="next"
                  onClick={() => step((index ?? 0) + 1)}
                  aria-label="Next file"
                  aria-keyshortcuts="ArrowRight"
                >
                  <ChevronRightIcon aria-hidden />
                </button>
              </>
            ) : null}
          </div>
          {items.length > 1 ? (
            <nav className="media-viewer-strip" aria-label="Files in this viewer">
              {items.map((other, position) => (
                <button
                  key={other.key}
                  type="button"
                  aria-current={position === index}
                  aria-label={`${other.name}, ${position + 1} of ${items.length}`}
                  onClick={() => onIndex(position)}
                >
                  {other.kind === MediaKind.Image && other.url && !failedKeys.has(other.key) ? (
                    <img src={other.url} alt="" loading="lazy" decoding="async" onError={() => onFailed(other.key)} />
                  ) : other.kind === MediaKind.Image ? (
                    <ImageOffIcon aria-hidden />
                  ) : (
                    <FileKindIcon item={other} />
                  )}
                </button>
              ))}
            </nav>
          ) : null}
        </>
      ) : null}
    </dialog>
  )
}

export interface MediaGalleryProps {
  items: readonly MediaItem[]
  /** The accessible name of the list and of its viewer. */
  label: string
  itemAction?: MediaViewerProps['itemAction']
}

/**
 * Thumbnails for images and chips for files, with one {@link MediaViewer} for all of them.
 * - One image shows large at its own aspect ratio. Two or more share a grid that the gallery's own width sets (a size container).
 * - A thumbnail whose bytes are not stored, or that fails to load, shows a placeholder with its name.
 */
export function MediaGallery({ items, label, itemAction }: MediaGalleryProps) {
  const [open, setOpen] = useState<number | null>(null)
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set())
  const onFailed = (key: string) => setFailed((before) => (before.has(key) ? before : new Set(before).add(key)))
  if (!items.length) return null
  const images = items.filter((item) => item.kind === MediaKind.Image)
  const files = items.filter((item) => item.kind !== MediaKind.Image)
  return (
    <div className="media-gallery" data-images={images.length > 1 ? 'many' : String(images.length)}>
      {images.length ? (
        <ul className="media-grid" aria-label={label}>
          {images.map((item) => (
            <li key={item.key}>
              <button type="button" className="media-thumb" onClick={() => setOpen(items.indexOf(item))}>
                {item.url && !failed.has(item.key) ? (
                  <img src={item.url} alt="" loading="lazy" decoding="async" onError={() => onFailed(item.key)} />
                ) : (
                  <span className="media-missing">
                    <ImageOffIcon aria-hidden />
                    <span className="media-missing-text" title={item.missing ?? item.failText ?? 'Not stored'}>
                      {item.missing ?? item.failText ?? 'Not stored'}
                    </span>
                  </span>
                )}
                <span className="media-thumb-name" title={item.name}>
                  {item.name}
                  {item.bytes ? <span className="visually-hidden">, {formatBytes(item.bytes)}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul className="media-files" aria-label={images.length ? `Files: ${label}` : label}>
          {files.map((item) => (
            <li key={item.key}>
              <button type="button" className="media-file" onClick={() => setOpen(items.indexOf(item))}>
                <FileKindIcon item={item} />
                <span className="media-file-name" title={item.name}>
                  {item.name}
                </span>
                <span className="media-file-meta">{item.url ? mediaFacts(item) : (item.missing ?? 'Not stored')}</span>
              </button>
              {item.downloadUrl ? (
                <a
                  className="icon-button"
                  href={item.downloadUrl}
                  download={item.downloadName ?? item.name}
                  aria-label={`Download ${item.name}`}
                >
                  <DownloadIcon aria-hidden />
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <MediaViewer
        items={items}
        index={open}
        onIndex={setOpen}
        onClose={() => setOpen(null)}
        label={label}
        itemAction={itemAction}
        failed={failed}
        onFailed={onFailed}
      />
    </div>
  )
}

/** The plain label of a T3 Code context kind. */
const CONTEXT_LABEL: Readonly<Record<string, string>> = {
  response: 'Reply to an earlier response',
  'review-comment': 'Review comment',
}

/**
 * The T3 Code contexts of a prompt that are not attachments: a quoted earlier reply (`response`) or a pull request comment
 * (`review-comment`). A kind that a newer T3 Code adds shows its name and its fields.
 */
export function T3ContextNotes({ contexts }: { contexts: readonly T3Context[] }) {
  if (!contexts.length) return null
  return (
    <div className="media-gallery">
      {contexts.map((context) => {
        const { starts, file, range, comment, section, ...fields } = context.fields
        const lines = [starts, comment, context.body && !starts ? context.body : null].filter((line): line is string =>
          Boolean(line),
        )
        const where = [file, section && section !== file ? section : null, range].filter(Boolean).join(' · ')
        const other = Object.entries(fields).map(([key, value]) => `${key}: ${value}`)
        return (
          <blockquote key={`${context.kind}:${context.id}`} className="media-context">
            <span className="media-context-label">
              {context.kind === 'response' ? (
                <MessageSquareQuoteIcon aria-hidden />
              ) : (
                <MessagesSquareIcon aria-hidden />
              )}
              {CONTEXT_LABEL[context.kind] ?? `T3 Code context: ${context.kind}`}
            </span>
            {where ? <p>{where}</p> : null}
            {[...lines, ...other].map((line) => (
              <p key={line}>{line}</p>
            ))}
          </blockquote>
        )
      })}
    </div>
  )
}
