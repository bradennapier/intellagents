import { apiPath } from '../../../../data/api-path'
import { PartRole, PartType, type TranscriptRow } from '../transcript-model'
import { type AppShot, appShotLabel, appShotsOf, hasAppShot, stripAppShots } from './app-shot'

/**
 * @packageDocumentation The pure side of transcript media (spec combined-explorer WS8): media URLs, the prompt parser for T3 Code
 * attachments and Claude Code image notes, and the grouping of a message's image parts.
 * <agent>
 * - No DOM and no React here: `media-model.test.ts` runs in Node.
 * - The URLs are the routes of `explorer/lib/media.mjs`. Change both together.
 * </agent>
 */

/** How the viewer shows one media item. */
export const MediaKind = {
  /** A browser image type: a thumbnail, and the zoomable image in the viewer. */
  Image: 'image',
  /** A PDF: a file chip, and the browser's PDF viewer in a frame. */
  Pdf: 'pdf',
  /** Any other file (HTML, text, archives): a file chip with a download only. The server never shows these inline. */
  File: 'file',
} as const
export type MediaKind = (typeof MediaKind)[keyof typeof MediaKind]

/** One image or file that the viewer can show. */
export interface MediaItem {
  /** Unique within one gallery. */
  key: string
  kind: MediaKind
  /** The file name, or "Image 2" when the record names none. A PDF page reads "Page 7 of spec.pdf". */
  name: string
  /** The file name of a download when {@link MediaItem.name} is not one, for example `spec page 7.jpg` for the image of a PDF page. */
  downloadName?: string
  /** The MIME type when the record gives it. */
  type: string | null
  /** The size in bytes when the record gives it. */
  bytes: number | null
  /** The address that shows the item. Null when the bytes are not stored ({@link MediaItem.missing}). */
  url: string | null
  /** The address that downloads the item. */
  downloadUrl: string | null
  /** The transcript node and part that hold the item: the "Go to the event" link of the Media view. */
  node?: string
  partUid?: string
  /** The time of the part, ISO text. */
  ts?: string
  /** The local path that the harness wrote, for example a Claude Code `[Image: source: …]` note. Shown as a detail only. */
  source?: string
  /** Why the bytes are not available, in plain words. Set when {@link MediaItem.url} is null. */
  missing?: string
  /** What to say when {@link MediaItem.url} fails to load, for example a T3 Code file that the capture client has not sent yet. */
  failText?: string
}

const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
])
const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  html: 'text/html',
  htm: 'text/html',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
}

/** The MIME type of a file name, null when the extension is not known. */
export function typeOfName(name: string): string | null {
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase()
  return extension ? (EXTENSION_TYPES[extension] ?? null) : null
}

/** The {@link MediaKind} of a MIME type. An unknown type is a file. */
export function mediaKindOf(type: string | null | undefined): MediaKind {
  if (type && IMAGE_TYPES.has(type)) return MediaKind.Image
  if (type === 'application/pdf') return MediaKind.Pdf
  return MediaKind.File
}

const withQuery = (path: string, query: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value))
  const text = search.toString()
  return text ? `${path}?${text}` : path
}

/** Media item `item` of one transcript part (`explorer/lib/media.mjs` part route). `node` is the part's session_id. */
export function partMediaUrl(node: string, partUid: string, item = 0, download = false): string {
  return withQuery(apiPath(`/api/media/part/${encodeURIComponent(node)}/${encodeURIComponent(partUid)}`), {
    item: item || undefined,
    download: download ? 1 : undefined,
  })
}

/** The item list of one transcript part (`explorer/lib/media.mjs` items route): every page of a PDF `Read`, the file of a document part. */
export function partItemsUrl(node: string, partUid: string): string {
  return apiPath(`/api/media/part/${encodeURIComponent(node)}/${encodeURIComponent(partUid)}/items`)
}

/** One entry of the items route. */
export interface PartItem {
  index: number
  /** The MIME type that the transcript records. */
  type: string
  /** The recorded title, else the route's default name (`image-1.jpg`, `file-2.pdf`). */
  name: string
  /** The decoded size. Null for an outside URL. */
  bytes: number | null
  /** False for an outside URL: the transcript does not store its bytes. */
  stored: boolean
}

/** Reads the JSON of the items route loosely: a field that a newer route adds does no harm. */
export function parsePartItems(body: unknown): PartItem[] {
  const items = (body as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) return []
  return items.map((value, position) => {
    const item = (value ?? {}) as Record<string, unknown>
    const bytes = Number(item.bytes)
    return {
      index: Number.isSafeInteger(item.index) ? (item.index as number) : position,
      type: typeof item.type === 'string' ? item.type : 'application/octet-stream',
      name: typeof item.name === 'string' && item.name ? item.name : `file-${position + 1}`,
      bytes: item.bytes === null || !Number.isFinite(bytes) ? null : bytes,
      stored: item.stored !== false,
    }
  })
}

/** The page numbers of a `Read` `pages` argument (`1-6`, `7-12`, `3`, `1,3,5-6`). Empty when the text is not a page list. */
export function pageNumbersOf(pages: string): number[] {
  const numbers: number[] = []
  for (const part of pages.split(',')) {
    const range = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5}))?\s*$/.exec(part)
    if (!range) return []
    const first = Number(range[1])
    const last = range[2] ? Number(range[2]) : first
    if (last < first || numbers.length + last - first >= 1000) return []
    for (let page = first; page <= last; page += 1) numbers.push(page)
  }
  return numbers
}

/** Where the items of a part came from: {@link itemsOfPartList}'s `context`. */
export interface PartListContext {
  /** The file that the part came from, for example the PDF of a `Read`. One item takes this name. Two or more items are its pages: "Page 7 of spec.pdf", so a cut name keeps the page number. */
  fileName?: string
  /** The page number of each item ({@link pageNumbersOf}). Used only when the counts match, else the pages count from 1. */
  pages?: readonly number[]
  ts?: string
  source?: string
}

/**
 * The media items of one part from its item list.
 * - With a file name, two or more items are the pages of that file: "Page 7 of spec.pdf". Each page image downloads as `spec page 7.jpg`.
 * - An item that is an outside URL has no bytes in the transcript: a placeholder.
 */
export function itemsOfPartList(
  node: string,
  partUid: string,
  list: readonly PartItem[],
  context: PartListContext = {},
): MediaItem[] {
  const pages = context.pages?.length === list.length ? context.pages : null
  const paged = Boolean(context.fileName) && list.length > 1
  const base = context.fileName?.replace(/\.[^.]+$/, '')
  return list.map((item, position) => {
    const kind = mediaKindOf(item.type)
    const page = pages?.[position] ?? item.index + 1
    const name = context.fileName ? (paged ? `Page ${page} of ${context.fileName}` : context.fileName) : item.name
    const extension = /\.([A-Za-z0-9]+)$/.exec(item.name)?.[1] ?? 'bin'
    return {
      key: `${partUid}#${item.index}`,
      kind,
      name,
      type: item.type,
      bytes: item.bytes,
      ...(paged ? { downloadName: `${base} page ${page}.${extension}` } : {}),
      url: item.stored ? partMediaUrl(node, partUid, item.index) : null,
      downloadUrl: item.stored ? partMediaUrl(node, partUid, item.index, true) : null,
      failText: 'The stored line of this file is cut or missing.',
      node,
      partUid,
      ...(context.ts ? { ts: context.ts } : {}),
      ...(context.source ? { source: context.source } : {}),
      ...(item.stored
        ? {}
        : { missing: 'The transcript names an outside address for this file, so it does not store the bytes.' }),
    }
  })
}

/** A T3 Code attachment by its attachment ID. */
export function t3MediaUrl(attachmentId: string, download = false): string {
  return withQuery(apiPath(`/api/media/t3/${encodeURIComponent(attachmentId)}`), { download: download ? 1 : undefined })
}

/** One `<context>` block of a T3 Code `<t3_context>` envelope. */
export interface T3Context {
  /** `image`, `response`, `review-comment`, or a kind that a newer T3 Code adds. */
  kind: string
  id: string
  /** T3 Code marks a context whose content it could not attach (`unavailable="true"`). */
  unavailable: boolean
  /** The `name: value` lines of the block (`name`, `mimeType`, `sizeBytes`, `attachmentId`, `file`, `range`, `starts`…). */
  fields: Readonly<Record<string, string>>
  /** The other lines of the block, for example the comment of a review-comment context. */
  body: string
}

/** One `[Attached image "<name>" is saved at: <path>]` line of a T3 Code prompt. */
export interface AttachedFile {
  name: string
  path: string
  /** The file name without its extension: the T3 attachment ID when the file is in T3 Code's attachment folder. */
  attachmentId: string
}

/** What a prompt text says about its attachments. */
export interface PromptMedia {
  /** The text without the `<t3_context>` envelopes, the `[Attached …]` lines and the app shot blocks (`app-shot.ts`): the words that the user typed. */
  body: string
  contexts: readonly T3Context[]
  attached: readonly AttachedFile[]
  /** The `[Image: <name>; ref=<id>]` markers that T3 Code puts where the user pasted an image, in order. They stay in {@link PromptMedia.body}. */
  refs: readonly { name: string; ref: string }[]
  /** The app shots of the prompt (`app-shot.ts`). */
  shots: readonly AppShot[]
}

const T3_ENVELOPE = /<t3_context\b[^>]*>([\s\S]*?)(?:<\/t3_context>|$)/g
const T3_BLOCK = /<context\s+([^>]*?)(\/?)>([\s\S]*?)(?=<\/context>|<context\s|$)(?:<\/context>)?/g
const ATTRIBUTE = /([a-zA-Z_-]+)="([^"]*)"/g
const ATTACHED_LINE = /\[Attached (?:image|file) "([^"\n]{1,300})" is saved at: ([^\]\n]{1,1000})\]/g
const IMAGE_REF = /\[Image: ([^;\]\n]{1,300}); ref=([A-Za-z0-9_-]{1,200})\]/g
const IMAGE_SOURCE_NOTE = /\[Image: source: ([^\]\n]{1,1000})\]/g

/**
 * Splits a prompt into the typed words and its T3 Code attachments.
 * - A text that T3 Code cut can end inside an envelope: the parser reads to the end of the text.
 * - A line `name: value` (a one-word name at the line start) is a field. Indented lines and other lines go to {@link T3Context.body}.
 */
export function parsePromptMedia(text: string): PromptMedia {
  const contexts: T3Context[] = []
  for (const envelope of text.matchAll(T3_ENVELOPE)) {
    for (const block of (envelope[1] ?? '').matchAll(T3_BLOCK)) {
      const attributes = Object.fromEntries(
        [...(block[1] ?? '').matchAll(ATTRIBUTE)].map((match) => [match[1], match[2]]),
      )
      const fields: Record<string, string> = {}
      const rest: string[] = []
      for (const line of (block[2] === '/' ? '' : (block[3] ?? '')).split('\n')) {
        const field = /^([A-Za-z][A-Za-z0-9]*): ?(.*)$/.exec(line)
        if (field && !(field[1]! in fields)) fields[field[1]!] = field[2]!.trim()
        else if (line.trim() || rest.length) rest.push(line)
      }
      contexts.push({
        kind: attributes.kind ?? 'unknown',
        id: attributes.id ?? '',
        unavailable: attributes.unavailable === 'true',
        fields,
        body: rest.join('\n').trim(),
      })
    }
  }
  const attached: AttachedFile[] = []
  for (const match of text.matchAll(ATTACHED_LINE)) {
    const path = match[2]!.trim()
    const file = path.split('/').pop() ?? path
    attached.push({ name: match[1]!, path, attachmentId: file.replace(/\.[^.]*$/, '') })
  }
  const refs = [...text.matchAll(IMAGE_REF)].map((match) => ({ name: match[1]!.trim(), ref: match[2]! }))
  const body = stripAppShots(text)
    .replace(T3_ENVELOPE, '')
    .replace(ATTACHED_LINE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { body, contexts, attached, refs, shots: appShotsOf(text) }
}

/**
 * The app shot of each inline image of a prompt, by image position (docs/specs/app-shots).
 * - T3 Code writes one `[Attached image …]` line for each image, in the order of the images, and an app shot block after the line of its image.
 * - Empty when `imageCount` (the image parts of the message in the loaded window) differs from the image lines: a window that starts
 *   between 2 image parts of one message would pair a shot with the wrong image.
 */
export function shotsByImage(
  media: Pick<PromptMedia, 'attached' | 'shots'>,
  imageCount: number,
): (AppShot | undefined)[] {
  const images = media.attached.filter(
    (file) => mediaKindOf(typeOfName(file.path) ?? typeOfName(file.name)) === MediaKind.Image,
  )
  if (!media.shots.length || images.length !== imageCount) return []
  return images.map((file) => media.shots.find((shot) => shot.attachmentId === file.attachmentId))
}

/** One app shot card of a prompt and its image ({@link appShotCards}). */
export interface AppShotCardData {
  shot: AppShot
  /** The stored T3 Code original, else the image part of the message. Null: the card says that the image is not stored. */
  image: MediaItem | null
}

/**
 * The app shot cards of a prompt, and the keys of the gallery items that the cards replace.
 * - `inline`: the items of the message's image parts, named with `byImage` ({@link shotsByImage}). `attachments`: the T3 Code items.
 * - A card replaces the image part of its shot and the T3 Code route item of its attachment. The route serves only the stored file, so a
 *   card with no stored original and no image part shows its note, not a broken image.
 */
export function appShotCards(
  shots: readonly AppShot[],
  byImage: readonly (AppShot | undefined)[],
  inline: readonly MediaItem[],
  attachments: readonly MediaItem[],
  stored: (attachmentId: string) => MediaItem | undefined,
): { cards: AppShotCardData[]; replaced: ReadonlySet<string> } {
  const replaced = new Set<string>()
  const cards = shots.map((shot) => {
    const id = shot.attachmentId
    const position = byImage.indexOf(shot)
    const copy = position >= 0 ? inline[position] : undefined
    const routed = id ? attachments.find((item) => item.key === `t3:${id}`) : undefined
    for (const item of [copy, routed]) if (item) replaced.add(item.key)
    return { shot, image: (id ? stored(id) : undefined) ?? copy ?? null }
  })
  return { cards, replaced }
}

/** The local paths of a text that holds only Claude Code `[Image: source: <path>]` notes. Null for any other text. */
export function imageSourceNotes(text: string): string[] | null {
  const paths = [...text.matchAll(IMAGE_SOURCE_NOTE)].map((match) => match[1]!.trim())
  if (!paths.length) return null
  return text.replace(IMAGE_SOURCE_NOTE, '').trim() === '' ? paths : null
}

/** True when a prompt text has T3 Code attachment markup that the formatted view hides. */
export const hasPromptMedia = (text: string): boolean =>
  text.includes('<t3_context') || text.includes('[Attached ') || hasAppShot(text)

/**
 * The message of a part: its `part_uid` without the last `:<part index>` (`stack/sql/mv/parts.sql`).
 * - Claude Code: `<line uuid>`. Codex: `<file_key>:<offset>`. Parts of one recorded message share it.
 */
export const messageIdOf = (partUid: string): string => partUid.replace(/:\d+$/, '')

/** The image parts of one message, shown together. */
export interface MessageImages {
  /** The row that shows the images: the prompt of the message, or its first image part when the message has no prompt text. */
  anchorN: number
  /** The prompt text row of the message, when the images belong to a prompt. */
  promptN: number | null
  images: readonly TranscriptRow[]
  /** The local path of each image from its Claude Code `[Image: source: …]` note, by image position. */
  sources: readonly (string | null)[]
}

/** {@link groupMessageMedia}'s result. */
export interface MediaGrouping {
  /** Each group by its {@link MessageImages.anchorN}. */
  byAnchor: ReadonlyMap<number, MessageImages>
  /** Rows that a group already shows: image parts that are not the anchor, and the `[Image: source: …]` note rows. The reader skips them. */
  hidden: ReadonlySet<number>
  /**
   * Each group by its message ID ({@link messageIdOf}). Another text part of the same message (for example skill text that quotes the
   * prompt with its `<t3_context>`) reads the inline image count here, so its T3 Code images do not show a second time.
   */
  byMessage: ReadonlyMap<string, MessageImages>
}

export const EMPTY_GROUPING: MediaGrouping = { byAnchor: new Map(), hidden: new Set(), byMessage: new Map() }

/**
 * The number of inline images that belong to the same send as a text part: the `inlineImages` argument of {@link itemsOfAttachments}.
 * - The images of the part's own message, else every image group that starts within {@link NOTE_WINDOW_MS} of the part.
 * - Claude Code splits one send into several lines: a slash command line (whose arguments hold the `<t3_context>`), the line with the
 *   images, and the line of `[Image: source: …]` notes. They share the time, not the message ID.
 */
export function inlineImagesOf(grouping: MediaGrouping, row: Pick<TranscriptRow, 'part_uid' | 'ts'>): number {
  const own = grouping.byMessage.get(messageIdOf(row.part_uid))
  if (own) return own.images.length
  const at = Date.parse(row.ts)
  if (Number.isNaN(at)) return 0
  let count = 0
  for (const group of grouping.byMessage.values()) {
    const start = Date.parse(group.images[0]!.ts)
    if (Math.abs(start - at) <= NOTE_WINDOW_MS) count += group.images.length
  }
  return count
}

/** How long after its images Claude Code writes the `[Image: source: …]` notes: the same send, about 1 ms later. */
const NOTE_WINDOW_MS = 5000

/**
 * Groups the image parts of each message with their prompt and their `[Image: source: …]` notes.
 * - Claude Code writes pasted images inline in the prompt line, then a second line with one `[Image: source: <path>]` text item per image.
 *   Codex writes `input_image` items in the prompt message. Either way the images share the prompt's message ID.
 * - Each note row joins the latest group that started at most {@link NOTE_WINDOW_MS} before it, in image order.
 * - A row outside the loaded window cannot join: a group can then show fewer notes. Nothing else changes.
 */
export function groupMessageMedia(rows: readonly TranscriptRow[]): MediaGrouping {
  const images = new Map<string, TranscriptRow[]>()
  const prompts = new Map<string, TranscriptRow>()
  const notes: { row: TranscriptRow; paths: string[] }[] = []
  for (const row of rows) {
    const id = messageIdOf(row.part_uid)
    if (row.part_type === PartType.Image) {
      const list = images.get(id)
      if (list) list.push(row)
      else images.set(id, [row])
    } else if (row.role === PartRole.User && (!row.part_type || row.part_type === PartType.Text)) {
      const paths = imageSourceNotes(row.text)
      if (paths) notes.push({ row, paths })
      else if (!prompts.has(id)) prompts.set(id, row)
    }
  }
  const byAnchor = new Map<number, MessageImages>()
  const byMessage = new Map<string, MessageImages>()
  const hidden = new Set<number>()
  const groups: { group: MessageImages; sources: (string | null)[]; start: number }[] = []
  for (const [id, list] of images) {
    const prompt = prompts.get(id)
    /** A prompt with an app shot shows its images in its card, also when the images come first in the message (T3 Code order). */
    const promptN = prompt && (prompt.n < list[0]!.n || hasAppShot(prompt.text)) ? prompt.n : null
    const sources: (string | null)[] = list.map(() => null)
    const group: MessageImages = { anchorN: promptN ?? list[0]!.n, promptN, images: list, sources }
    byAnchor.set(group.anchorN, group)
    byMessage.set(id, group)
    for (const row of list) if (row.n !== group.anchorN) hidden.add(row.n)
    groups.push({ group, sources, start: Date.parse(list[0]!.ts) })
  }
  groups.sort((a, b) => a.group.anchorN - b.group.anchorN)
  for (const { row, paths } of notes) {
    const at = Date.parse(row.ts)
    const target = groups.findLast(
      ({ group, start, sources }) =>
        group.anchorN < row.n && at >= start && at - start <= NOTE_WINDOW_MS && sources.includes(null),
    )
    if (!target) continue
    for (const path of paths) {
      const index = target.sources.indexOf(null)
      if (index < 0) break
      target.sources[index] = path
    }
    hidden.add(row.n)
  }
  return { byAnchor, hidden, byMessage }
}

/** The file name of a local path: the text after the last `/`. */
export const fileNameOf = (path: string): string => path.split('/').pop() || path

/**
 * The media items of one message group.
 * - Names: the app shot label ({@link shotsByImage}), else the `[Image: source: …]` file name, else the T3 context name at the same position
 *   when the counts match, else "Image k".
 */
export function itemsOfGroup(
  node: string,
  group: MessageImages,
  contexts: readonly T3Context[] = [],
  shots: readonly (AppShot | undefined)[] = [],
): MediaItem[] {
  const named = contexts.filter((context) => context.kind === 'image')
  const useContexts = named.length === group.images.length
  return group.images.map((row, index) => {
    const source = group.sources[index] ?? undefined
    const context = useContexts ? named[index] : undefined
    const size = Number(context?.fields.sizeBytes)
    return {
      key: row.part_uid,
      kind: MediaKind.Image,
      name:
        (shots[index] ? appShotLabel(shots[index]) : source ? fileNameOf(source) : context?.fields.name) ||
        `Image ${index + 1}`,
      type: context?.fields.mimeType ?? null,
      bytes: Number.isFinite(size) && size > 0 ? size : null,
      url: partMediaUrl(node, row.part_uid),
      downloadUrl: partMediaUrl(node, row.part_uid, 0, true),
      failText: 'The stored line of this image is cut or missing.',
      node,
      partUid: row.part_uid,
      ts: row.ts,
      ...(source ? { source } : {}),
    }
  })
}

/**
 * The T3 Code attachments of a prompt that have no inline image in the transcript, as media items.
 * - With inline images (`inlineImages` > 0), only non-image files come from T3 Code (an HTML file, a PDF): the inline parts show the images.
 * - Without inline images, each image context and each `[Attached …]` line becomes an item that the T3 route serves.
 * - An `unavailable` context is a placeholder: T3 Code did not attach it.
 */
export function itemsOfAttachments(media: PromptMedia, inlineImages: number): MediaItem[] {
  const items = new Map<string, MediaItem>()
  const add = (id: string, name: string, type: string | null, bytes: number | null, missing?: string) => {
    const kind = mediaKindOf(type)
    if (inlineImages > 0 && kind === MediaKind.Image) return
    if (items.has(id)) return
    items.set(id, {
      key: `t3:${id}`,
      kind,
      name,
      type,
      bytes,
      url: missing ? null : t3MediaUrl(id),
      downloadUrl: missing ? null : t3MediaUrl(id, true),
      failText: 'The capture client has not sent this T3 Code file yet.',
      ...(missing ? { missing } : {}),
    })
  }
  for (const context of media.contexts) {
    if (context.kind !== 'image') continue
    const id = context.fields.attachmentId
    const size = Number(context.fields.sizeBytes)
    const bytes = Number.isFinite(size) && size > 0 ? size : null
    if (context.unavailable) {
      if (inlineImages === 0)
        items.set(`ctx:${context.id}`, {
          key: `ctx:${context.id}`,
          kind: MediaKind.Image,
          name: context.fields.name || 'Image',
          type: context.fields.mimeType ?? null,
          bytes,
          url: null,
          downloadUrl: null,
          missing: 'T3 Code did not attach this image.',
        })
      continue
    }
    if (id)
      add(id, context.fields.name || 'Image', context.fields.mimeType || typeOfName(context.fields.name ?? ''), bytes)
  }
  for (const file of media.attached) {
    const shot = media.shots.find((item) => item.attachmentId === file.attachmentId)
    add(file.attachmentId, shot ? appShotLabel(shot) : file.name, typeOfName(file.path) ?? typeOfName(file.name), null)
  }
  return [...items.values()]
}

/** The contexts that are not attachments: a quoted earlier reply (`response`), a pull request comment (`review-comment`) and other kinds. */
export const noteContexts = (media: PromptMedia): T3Context[] =>
  media.contexts.filter((context) => context.kind !== 'image')

/** A stored blob by its SHA-256 hash (`explorer/lib/media.mjs` blob route). `name` sets the download file name. */
export function blobMediaUrl(sha256: string, name?: string, download = false): string {
  return withQuery(apiPath(`/api/media/blob/${sha256}`), { name, download: download ? 1 : undefined })
}

/** The saved queries of the media views. */
export const MediaQuery = {
  /** Image parts and prompts with attachments, from `idb.parts`: works before the media migration. */
  Parts: 'session_media',
  /** `idb.media` items (tool result images, documents) and `idb.attachments` rows: after `stack/sql/099-media.sql`. */
  Index: 'session_media_index',
} as const
export type MediaQuery = (typeof MediaQuery)[keyof typeof MediaQuery]

/** The `source` column of `queries/session_media_index.sql`. */
export const IndexSource = {
  Part: 'part',
  Attachment: 'attachment',
} as const

/** The `source` column of `idb.attachments` (`bin/idb` `MediaSource`): the `source_kind` column of `session_media_index.sql`. */
export const AttachmentSource = {
  /** A T3 Code attachment that a prompt names. The key is the attachment ID. */
  T3: 't3',
  /** The file of a Claude Code `[Image: source: …]` note. The key is the path. */
  ImagePath: 'image-path',
  /** An image of a transcript line that the collector cut. */
  CutLine: 'cut-line',
  /** A file that an Antigravity tool result names in `media`: a generated or read image. The key is the path. */
  AntigravityMedia: 'antigravity-media',
  /** The whole output of an Antigravity tool result that agy cut at about 10,000 characters (`steps/<n>/output.txt`). */
  AntigravityOutput: 'antigravity-output',
  /** A file in the `.user_uploaded` folder of an Antigravity conversation. */
  AntigravityUpload: 'antigravity-upload',
} as const
export type AttachmentSource = (typeof AttachmentSource)[keyof typeof AttachmentSource]

/** The attachment sources that belong to one tool result part (`queries/session_media_index.sql` gives them its `part_uid`). */
const PART_ATTACHMENTS: ReadonlySet<string> = new Set([
  AttachmentSource.AntigravityMedia,
  AttachmentSource.AntigravityOutput,
])

/** A stored attachment of the media index by its source and key ({@link mediaIndexOf} keys), or undefined when it is not stored. */
export const storedAttachment = (index: MediaIndex, source: AttachmentSource, key: string): MediaItem | undefined =>
  index.attachments.find((item) => item.url !== null && item.key.startsWith(`att:${source}:${key}:`))

/** The `status` column of `idb.attachments` (`bin/idb` `MediaStatus`). */
export const AttachmentStatus = {
  /** `idb.blobs` holds the bytes: the blob route serves them. */
  Stored: 'stored',
  /** The file did not exist when the capture client looked for it. */
  Missing: 'missing',
  /** Larger than 32 MB: the record keeps the name and the size only. */
  TooLarge: 'too_large',
  /** The file existed, but the capture client could not read it (permissions, an I/O error). */
  Unreadable: 'unreadable',
} as const

const ATTACHMENT_MISSING: Readonly<Record<string, string>> = {
  [AttachmentStatus.Missing]: 'The file was gone when the capture client looked for it.',
  [AttachmentStatus.TooLarge]: 'The file is larger than 32 MB, so the capture client kept its name and size only.',
  [AttachmentStatus.Unreadable]: 'The capture client could not read the file, so it kept its name only.',
}

/** One row of `queries/session_media_index.sql`. */
export interface MediaIndexRow {
  source: string
  node: string
  part_uid: string
  item_index: number
  ts: string
  tool_call_id: string
  kind: string
  mime: string
  bytes: number
  name: string
  source_kind: string
  source_key: string
  sha256: string
  status: string
  /** The Workflow run of an agent node, else empty. */
  run: string
  /** The label of a Workflow agent, else empty. */
  agent_label: string
}

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)

/** Reads the rows of `session_media_index` loosely: a column that a newer query adds does no harm. */
export function parseIndexRows(rows: readonly Record<string, unknown>[]): MediaIndexRow[] {
  return rows.map((row) => ({
    source: textOf(row.source),
    node: textOf(row.node),
    part_uid: textOf(row.part_uid),
    item_index: Number(row.item_index) || 0,
    ts: textOf(row.ts),
    tool_call_id: textOf(row.tool_call_id),
    kind: textOf(row.kind),
    mime: textOf(row.mime),
    bytes: Number(row.bytes) || 0,
    name: textOf(row.name),
    source_kind: textOf(row.source_kind),
    source_key: textOf(row.source_key),
    sha256: textOf(row.sha256),
    status: textOf(row.status),
    run: textOf(row.run),
    agent_label: textOf(row.agent_label),
  }))
}

/** The media index of some nodes: part items by part UID, and the stored attachments. */
export interface MediaIndex {
  /** The items of each part, by `part_uid`, in item order. A tool call row finds its result's images under its `result_uid`. */
  byPart: ReadonlyMap<string, readonly MediaItem[]>
  /** Attachments that the capture client stored (T3 Code files, `[Image: source: …]` files, the images of cut lines). */
  attachments: readonly MediaItem[]
  /** The Workflow agents among the nodes, by node ID ({@link WorkflowAgentInfo}). */
  agents: ReadonlyMap<string, WorkflowAgentInfo>
}

/** A Workflow agent that the media queries found through a run ID: the `run` and `agent_label` columns. */
export interface WorkflowAgentInfo {
  run: string
  label: string
}

/** The Workflow agents of media query rows, by node ID. A row of a node that is not a Workflow agent has an empty `run`. */
export function workflowAgentsOf(
  rows: readonly { node?: unknown; run?: unknown; agent_label?: unknown }[],
): Map<string, WorkflowAgentInfo> {
  const agents = new Map<string, WorkflowAgentInfo>()
  for (const row of rows) {
    const run = textOf(row.run)
    const node = textOf(row.node)
    if (run && node && !agents.has(node)) agents.set(node, { run, label: textOf(row.agent_label) })
  }
  return agents
}

export const EMPTY_INDEX: MediaIndex = { byPart: new Map(), attachments: [], agents: new Map() }

/** Builds the {@link MediaIndex} of `session_media_index` rows. */
export function mediaIndexOf(rows: readonly MediaIndexRow[]): MediaIndex {
  const byPart = new Map<string, MediaItem[]>()
  const attachments: MediaItem[] = []
  for (const row of rows) {
    const type = row.mime || null
    if (row.source === IndexSource.Part) {
      const list = byPart.get(row.part_uid) ?? []
      const kind = mediaKindOf(type)
      const extension = type?.split('/')[1]?.replace('jpeg', 'jpg').replace('+xml', '') ?? 'bin'
      list.push({
        key: `${row.part_uid}#${row.item_index}`,
        kind,
        type,
        bytes: row.bytes || null,
        name: row.name || `${kind === MediaKind.Image ? 'image' : 'file'}-${row.item_index + 1}.${extension}`,
        url: partMediaUrl(row.node, row.part_uid, row.item_index),
        downloadUrl: partMediaUrl(row.node, row.part_uid, row.item_index, true),
        node: row.node,
        partUid: row.part_uid,
        ts: row.ts,
      })
      byPart.set(row.part_uid, list)
    } else if (row.source === IndexSource.Attachment) {
      const stored = row.status === AttachmentStatus.Stored && row.sha256 !== ''
      const missing = stored ? undefined : (ATTACHMENT_MISSING[row.status] ?? 'The file is not stored.')
      /** An Antigravity tool result file goes under its result part only, so the session media panel shows it once. */
      const target =
        row.part_uid !== '' && PART_ATTACHMENTS.has(row.source_kind) ? (byPart.get(row.part_uid) ?? []) : attachments
      if (target !== attachments) byPart.set(row.part_uid, target)
      target.push({
        key: `att:${row.source_kind}:${row.source_key}:${row.node}`,
        kind: mediaKindOf(type),
        type,
        bytes: row.bytes || null,
        name: row.name || row.source_key,
        url: stored ? blobMediaUrl(row.sha256, row.name) : null,
        downloadUrl: stored ? blobMediaUrl(row.sha256, row.name, true) : null,
        node: row.node,
        ts: row.ts,
        ...(target !== attachments ? { partUid: row.part_uid } : {}),
        ...(missing ? { missing } : {}),
      })
    }
  }
  return { byPart, attachments, agents: workflowAgentsOf(rows) }
}

/** What a `Read` or `view_image` call opened, by the extension of its path. */
export const ReadKind = {
  /** A PNG, JPEG, GIF or WebP file: the result holds the one image (item 0). */
  Image: 'image',
  /** A PDF: the result holds one image per page (Claude Code `Read` with `pages`) or one document. The items route lists them. */
  Pdf: 'pdf',
} as const
export type ReadKind = (typeof ReadKind)[keyof typeof ReadKind]

/** The raster image extensions whose `Read` result is the image itself. An SVG `Read` returns text, so it is not here. */
const READ_IMAGE = /\.(png|jpe?g|gif|webp)$/i

/** The tool names that open a file as an image: Claude Code `Read`, Codex `view_image`. */
const MEDIA_READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'view_image'])

/** The {@link ReadKind} of a path that a `Read` or `view_image` call opened, else null (text, code, SVG and other files). */
export function readKindOf(path: string): ReadKind | null {
  if (READ_IMAGE.test(path)) return ReadKind.Image
  if (/\.pdf$/i.test(path)) return ReadKind.Pdf
  return null
}

/** What a tool call read: {@link readMediaOf}'s result. */
export interface ReadMedia {
  path: string
  kind: ReadKind
  /** The `pages` argument of a PDF `Read` (`7-12`), else empty. */
  pages: string
}

/** The path and the {@link ReadKind} of a tool call that reads an image or a PDF, else null. Its result holds the media. */
export function readMediaOf(toolName: string, toolInput: string): ReadMedia | null {
  if (!MEDIA_READ_TOOLS.has(toolName)) return null
  let input: Record<string, unknown>
  try {
    input = JSON.parse(toolInput) as Record<string, unknown>
  } catch {
    return null
  }
  const path =
    typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : null
  const kind = path ? readKindOf(path) : null
  return path && kind
    ? {
        path,
        kind,
        pages:
          typeof input.pages === 'string' ? input.pages : typeof input.pages === 'number' ? String(input.pages) : '',
      }
    : null
}

/** The one image of a tool result that read an image file: item 0 of the result part, named after the file. */
export function readImageItem(node: string, resultUid: string, path: string, ts?: string): MediaItem {
  return {
    key: `${resultUid}#0`,
    kind: MediaKind.Image,
    name: fileNameOf(path),
    type: typeOfName(path),
    bytes: null,
    url: partMediaUrl(node, resultUid),
    downloadUrl: partMediaUrl(node, resultUid, 0, true),
    failText: 'The stored line of this image is cut or missing.',
    node,
    partUid: resultUid,
    source: path,
    ...(ts ? { ts } : {}),
  }
}
