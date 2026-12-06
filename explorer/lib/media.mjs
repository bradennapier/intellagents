import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { ClickHouseError, QueryCancelledError, cleanError, queryClickHouse, requestSignal } from './clickhouse.mjs'

/**
 * @packageDocumentation Media routes: the images and files of transcripts and attachments (spec combined-explorer WS8).
 * - `GET /api/media/part/<session>/<part_uid>?item=<k>`: media item k of one transcript part. The bytes come from the part's line in
 *   `idb.raw_lines`, so every image that a transcript holds inline works with no extra capture.
 * - `GET /api/media/t3/<attachment id>`: a T3 Code attachment. `idb.attachments` and `idb.blobs` hold it after the client uploads it
 *   (`bin/idb`, `stack/sql/099-media.sql`). A preview server on the T3 machine can also read the T3 folder (`attachmentsDir`).
 * - `GET /api/media/part/<session>/<part_uid>/items`: the list of the part's media items (index, type, name, bytes) as JSON, so a
 *   reader can show every page of a PDF `Read` or the file of a document part with its real type.
 * - `GET /api/media/blob/<sha256>`: one stored blob.
 * - `?download=1` asks for `Content-Disposition: attachment`.
 * <agent>
 * - Only the types in {@link INLINE_TYPES} show inline. Every other type (HTML, text, archives) downloads under a sandbox CSP, so a
 *   recorded file never runs script on the Explorer origin.
 * - Each lookup reads one row by its sort key (`idb.parts` by session_id, `idb.raw_lines` by host, file_key, offset): 7 to 30 MiB of
 *   ClickHouse memory for a 1 MB image line. Never scan `raw_lines` without its key.
 * - A gallery asks for many images at once (HTTP/2 on the tailnet). {@link MEDIA_CONCURRENCY} and {@link MEDIA_MEMORY_BYTES} keep the
 *   media reads under the server's total memory limit (1.12 GiB), which Ask and the lists share.
 * </agent>
 */

export const MEDIA_PATH = /^\/api\/media\//

/** Types a browser may show inline. SVG shows inline only under {@link SANDBOX_CSP}. */
export const INLINE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
  'application/pdf',
])

/** The CSP of a recorded file: no script, no requests, no forms. A PDF needs no sandbox: Chrome's viewer refuses a sandboxed PDF. */
const SANDBOX_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox"
const PDF_CSP = "default-src 'none'; frame-ancestors 'self'"

/** File extensions of the types that a transcript or an attachment can hold. */
export const MEDIA_EXTENSIONS = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/html': 'html',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'text/csv': 'csv',
})

const TYPE_OF_EXTENSION = Object.freeze(
  Object.fromEntries([
    ...Object.entries(MEDIA_EXTENSIONS).map(([type, extension]) => [extension, type]),
    ['jpeg', 'image/jpeg'],
    ['htm', 'text/html'],
    ['markdown', 'text/markdown'],
  ]),
)

/** The MIME type of a file name, `application/octet-stream` when the extension is not known. */
export function typeOfName(name) {
  return TYPE_OF_EXTENSION[path.extname(String(name)).slice(1).toLowerCase()] ?? 'application/octet-stream'
}

/** A MIME type without parameters, in lower case. Anything that is not `type/subtype` becomes `application/octet-stream`. */
export function cleanType(value) {
  const type = String(value ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(type) ? type : 'application/octet-stream'
}

/** `{ type, base64 }` of a `data:` URL, or null for any other URL. */
export function parseDataUrl(url) {
  const match = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(String(url ?? ''))
  if (!match) return null
  const base64 = /;base64/i.test(match[2])
  return {
    type: cleanType(match[1] || 'text/plain'),
    base64: base64 ? match[3] : Buffer.from(decodeURIComponent(match[3])).toString('base64'),
  }
}

/**
 * The media items of one transcript content block, in order.
 * - Claude Code: an `image` or `document` block, or the `image` and `document` items of a `tool_result` block.
 * - Codex: an `input_image` item (a `data:` URL), or the `input_image` items of a tool output array.
 * - Pi: an `image` block `{ type, data, mimeType }` (base64 `data`), or the images of a tool result ({@link blockOf}).
 * - Each item is `{ type, base64 }` for stored bytes, `{ type, url }` for an outside URL, or `{ type, text }` for a text document.
 */
export function mediaItemsOf(block) {
  if (!block || typeof block !== 'object') return []
  const one = (item) => {
    if (!item || typeof item !== 'object') return null
    if (item.type === 'image' || item.type === 'document') {
      const source = item.source ?? {}
      const name = typeof item.title === 'string' ? item.title : undefined
      if (source.type === 'base64' && typeof source.data === 'string')
        return { type: cleanType(source.media_type), base64: source.data, name }
      if (source.type === 'url' && typeof source.url === 'string')
        return { type: cleanType(source.media_type ?? 'application/octet-stream'), url: source.url, name }
      if (source.type === 'text' && typeof source.data === 'string')
        return { type: 'text/plain', text: source.data, name }
      if (item.type === 'image' && typeof item.data === 'string')
        return { type: cleanType(item.mimeType ?? 'application/octet-stream'), base64: item.data, name }
      return null
    }
    if (item.type === 'input_image') {
      const url = typeof item.image_url === 'string' ? item.image_url : item.image_url?.url
      const data = parseDataUrl(url)
      if (data) return data
      return typeof url === 'string' ? { type: 'application/octet-stream', url } : null
    }
    return null
  }
  if (block.type === 'tool_result' && Array.isArray(block.content)) return block.content.map(one).filter(Boolean)
  const single = one(block)
  return single ? [single] : []
}

/** Pi message roles whose whole content is one part (bin/idb `PI_ONE_PART_ROLES`). `hookMessage` is `custom` before format 3. */
const PI_ONE_PART_ROLES = ['toolResult', 'custom', 'hookMessage']

/**
 * The content block of part `partIndex` of one parsed transcript line, as `stack/sql/mv/parts.sql` numbers them.
 * - Claude Code: `message.content[partIndex]`.
 * - Claude Code mid-turn message: `attachment.prompt[partIndex]` of a `queued_command` line (docs/specs/app-shots).
 * - Codex: `payload.content[partIndex]` for a message, and the `payload.output` array for a tool output (one part, index 0).
 * - Pi: `message.content[partIndex]` for a user or assistant message. The content of a tool result or an extension message (role
 *   `custom`, or a `custom_message` entry) is one part (index 0), as in parts.sql and bin/idb `PI_ONE_PART_ROLES`.
 */
export function blockOf(line, partIndex) {
  if (!line || typeof line !== 'object') return null
  const queued =
    line.type === 'attachment' && line.attachment?.type === 'queued_command' ? line.attachment.prompt : undefined
  if (Array.isArray(queued)) return queued[partIndex] ?? null
  const content = line.message?.content
  if (Array.isArray(content) && line.type === 'message' && PI_ONE_PART_ROLES.includes(line.message?.role))
    return partIndex === 0 ? { type: 'tool_result', content } : null
  if (line.type === 'custom_message' && Array.isArray(line.content))
    return partIndex === 0 ? { type: 'tool_result', content: line.content } : null
  if (Array.isArray(content)) return content[partIndex] ?? null
  const payload = line.payload
  if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.content)) return payload.content[partIndex] ?? null
    if (Array.isArray(payload.output) && partIndex === 0) return { type: 'tool_result', content: payload.output }
  }
  return null
}

/** `attachment` or `inline` with an RFC 6266 file name. */
export function contentDisposition(name, download) {
  const safe = String(name || 'file')
    .replace(/[\r\n"\\]/g, '_')
    .slice(0, 180)
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_')
  return `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`
}

/** The response headers of one media answer. An unsafe type always downloads under {@link SANDBOX_CSP}. */
export function mediaHeaders({ type, name, download, etag }) {
  const inline = INLINE_TYPES.has(type) && !download
  return {
    'Content-Type': INLINE_TYPES.has(type) ? type : 'application/octet-stream',
    'Content-Disposition': contentDisposition(name, !inline),
    'Content-Security-Policy': type === 'application/pdf' ? PDF_CSP : SANDBOX_CSP,
    'X-Frame-Options': 'SAMEORIGIN',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: etag,
  }
}

/** How many media reads of one server run at the same time. The others wait in order. */
export const MEDIA_CONCURRENCY = 4

/**
 * The ClickHouse memory limit of one media query (`max_memory_usage`), in bytes.
 * - A 4 MiB line or a 32 MiB blob fits. With {@link MEDIA_CONCURRENCY} reads, the media routes use at most 768 MiB of the server's 1.12 GiB.
 */
export const MEDIA_MEMORY_BYTES = 192 * 1024 * 1024

/**
 * A first-in, first-out limit on concurrent async tasks.
 * @param {number} limit
 * @returns {<T>(task: () => Promise<T>) => Promise<T>}
 */
export function createLimiter(limit) {
  let active = 0
  const waiting = []
  const next = () => {
    if (active >= limit || !waiting.length) return
    active += 1
    waiting.shift()()
  }
  return async (task) => {
    await new Promise((resolve) => {
      waiting.push(resolve)
      next()
    })
    try {
      return await task()
    } finally {
      active -= 1
      next()
    }
  }
}

/** The decoded size of base64 text: 3 bytes per 4 characters, less the padding (`idb_b64_bytes` in `stack/sql/099-media.sql`). */
export function base64Bytes(text) {
  const clean = String(text).replace(/\s+/g, '')
  return Math.max(0, Math.floor((clean.length * 3) / 4) - (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0))
}

/** The default file name of item `item` of a part: `image-1.png`, `file-2.pdf`. */
const itemName = (media, item) =>
  media.name ||
  `${media.type.startsWith('image/') ? 'image' : 'file'}-${item + 1}.${MEDIA_EXTENSIONS[media.type] ?? 'bin'}`

/** A T3 Code attachment ID: `<thread id>-<attachment uuid>`, letters, digits and dashes. */
export const ATTACHMENT_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,200}$/
const SHA256 = /^[0-9a-f]{64}$/

class MediaError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** True for the ClickHouse error of a table that does not exist yet (Code 60), so a route can use its fallback before a migration. */
export const isUnknownTable = (error) =>
  error instanceof ClickHouseError && /\bCode: 60\b|UNKNOWN_TABLE/.test(error.message)

/**
 * Builds the media handler.
 * @param {object} config
 * @param {string} config.clickhouseUrl
 * @param {string} config.readerPassword
 * @param {string} [config.attachmentsDir] - the T3 Code attachment folder of this machine, for a preview server on the T3 machine only.
 * @param {(sql: string, params: object, signal?: AbortSignal) => Promise<Buffer>} [config.raw] - a raw-bytes query (tests replace it).
 * @param {(sql: string, params: object, signal?: AbortSignal) => Promise<object>} [config.json] - a JSON query (tests replace it).
 */
export function createMediaRoutes({
  clickhouseUrl,
  readerPassword,
  attachmentsDir,
  raw,
  json,
  concurrency = MEDIA_CONCURRENCY,
}) {
  const settings = {
    log_comment: 'explorer:media',
    max_execution_time: '30',
    max_threads: '1',
    max_memory_usage: String(MEDIA_MEMORY_BYTES),
    cancel_http_readonly_queries_on_client_close: '1',
  }
  const limit = createLimiter(concurrency)
  json ??= (sql, params, signal) =>
    queryClickHouse({ url: clickhouseUrl, user: 'reader', password: readerPassword, sql, params, settings, signal })
  raw ??= async (sql, params, signal) => {
    const search = new URLSearchParams(settings)
    for (const [name, value] of Object.entries(params)) search.set(`param_${name}`, String(value))
    let bytes
    let response
    try {
      response = await fetch(`${clickhouseUrl.replace(/\/+$/, '')}/?${search}`, {
        method: 'POST',
        body: sql,
        headers: {
          Authorization: `Basic ${Buffer.from(`reader:${readerPassword}`).toString('base64')}`,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        signal: requestSignal(signal, 35000),
      })
      bytes = Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (signal?.aborted) throw new QueryCancelledError()
      throw new ClickHouseError(
        `Cannot reach ClickHouse (${error.name === 'TimeoutError' ? 'no answer in 35 s' : (error.cause?.code ?? error.message)}).`,
        502,
      )
    }
    if (!response.ok)
      throw new ClickHouseError(
        cleanError(bytes.toString('utf8')),
        response.status === 401 || response.status === 403 ? 502 : 400,
      )
    return bytes
  }

  /** The media items of one part, from its stored line ({@link mediaItemsOf}). */
  async function partItems(session, partUid, signal) {
    const found = await json(
      `SELECT host, file_key, toString(offset) AS offset, part_index, part_type FROM idb.parts
       WHERE session_id = {session:String} AND part_uid = {uid:String} LIMIT 1`,
      { session, uid: partUid },
      signal,
    )
    const part = found.data[0]
    if (!part) throw new MediaError(404, 'This part is not in the database.')
    const line = await raw(
      `SELECT line FROM idb.raw_lines WHERE host = {host:String} AND file_key = {file:String} AND offset = {offset:UInt64}
       ORDER BY ingested_at DESC LIMIT 1 FORMAT RawBLOB`,
      { host: part.host, file: part.file_key, offset: part.offset },
      signal,
    )
    if (!line.length) throw new MediaError(404, 'The line of this part is not stored.')
    let parsed
    try {
      parsed = JSON.parse(line.toString('utf8'))
    } catch {
      throw new MediaError(410, 'The stored line is cut, so its media is lost.')
    }
    return mediaItemsOf(blockOf(parsed, Number(part.part_index)))
  }

  async function partMedia(session, partUid, item, signal) {
    const items = await partItems(session, partUid, signal)
    const media = items[item]
    if (!media) throw new MediaError(404, `This part has no media item ${item}.`)
    if (media.url)
      throw new MediaError(404, 'This media item is an outside URL. The transcript does not store its bytes.')
    const body = media.text !== undefined ? Buffer.from(media.text) : Buffer.from(media.base64, 'base64')
    return { body, type: media.type, name: itemName(media, item) }
  }

  /** `{ items: [{ index, type, name, bytes, stored }] }` of one part. `stored` is false for an outside URL, whose bytes are not in the transcript. */
  async function partItemList(session, partUid, signal) {
    const items = await partItems(session, partUid, signal)
    return {
      items: items.map((media, index) => ({
        index,
        type: media.type,
        name: itemName(media, index),
        stored: !media.url,
        bytes:
          media.text !== undefined
            ? Buffer.byteLength(media.text)
            : media.base64 !== undefined
              ? base64Bytes(media.base64)
              : null,
      })),
    }
  }

  /** One blob with its type and name: `concat(type, '\n', name, '\n', data)`, so one RawBLOB answer carries all three. */
  async function storedBlob(sql, params, signal) {
    const bytes = await raw(sql, params, signal)
    const first = bytes.indexOf(10)
    const second = first < 0 ? -1 : bytes.indexOf(10, first + 1)
    if (second < 0) return null
    return {
      type: cleanType(bytes.subarray(0, first).toString('utf8')),
      name: bytes.subarray(first + 1, second).toString('utf8'),
      body: bytes.subarray(second + 1),
    }
  }

  async function folderAttachment(id) {
    if (!attachmentsDir) return null
    let names
    try {
      names = await readdir(attachmentsDir)
    } catch {
      return null
    }
    const file = names.find((name) => name.startsWith(id + '.') && !name.includes('/') && path.basename(name) === name)
    if (!file) return null
    return { body: await readFile(path.join(attachmentsDir, file)), type: typeOfName(file), name: file }
  }

  async function t3Media(id, signal) {
    let blob = null
    try {
      blob = await storedBlob(
        `SELECT concat(b.mime, '\\n', a.name, '\\n', b.data) FROM idb.blobs AS b
         INNER JOIN (SELECT sha256, name FROM idb.attachments WHERE source = 't3' AND source_key = {id:String} AND sha256 != ''
                     ORDER BY ingested_at DESC LIMIT 1) AS a ON a.sha256 = b.sha256
         LIMIT 1 FORMAT RawBLOB`,
        { id },
        signal,
      )
    } catch (error) {
      if (!isUnknownTable(error)) throw error
    }
    blob ??= await folderAttachment(id)
    if (!blob)
      throw new MediaError(404, 'This attachment is not stored. The machine that ran T3 Code has not sent it yet.')
    return blob
  }

  async function blobMedia(sha, signal) {
    let blob = null
    try {
      blob = await storedBlob(
        `SELECT concat(mime, '\\n', '', '\\n', data) FROM idb.blobs WHERE sha256 = {sha:String} LIMIT 1 FORMAT RawBLOB`,
        { sha },
        signal,
      )
    } catch (error) {
      if (!isUnknownTable(error)) throw error
    }
    if (!blob) throw new MediaError(404, 'This file is not stored.')
    return { ...blob, name: `${sha.slice(0, 12)}.${MEDIA_EXTENSIONS[blob.type] ?? 'bin'}` }
  }

  /**
   * Answers one `/api/media/*` request. Returns false when the path is not a media route.
   * @param {(res: object, status: number, body: unknown, headers?: object) => void} send - the explorer's `send`.
   * @param {AbortSignal} [signal] - aborts when the browser request closes: a running read stops, and a waiting read does not start.
   */
  return async function handleMedia(req, res, url, send, signal) {
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return send(res, 405, { error: 'Media routes answer GET and HEAD only.' }, { Allow: 'GET, HEAD' })
    let segments
    try {
      segments = url.pathname.slice('/api/media/'.length).split('/').map(decodeURIComponent)
    } catch {
      return send(res, 400, { error: 'The media path is not valid.' })
    }
    const download = url.searchParams.get('download') === '1'
    const nameParam = url.searchParams.get('name')
    /** Runs one read under the concurrency limit. A read whose client went away while it waited does not run: null. */
    const read = (task) => limit(() => (signal?.aborted || res.closed || res.socket?.destroyed ? null : task()))
    let found
    let key
    try {
      if (segments[0] === 'part' && segments.length === 4 && segments[1] && segments[2] && segments[3] === 'items') {
        key = `items:${segments[1]}:${segments[2]}`
        if (req.headers['if-none-match'] === etagOf(key)) return send(res, 304, '', mediaCacheHeaders(key))
        const list = await read(() => partItemList(segments[1], segments[2], signal))
        return list && send(res, 200, list, mediaCacheHeaders(key))
      } else if (segments[0] === 'part' && segments.length === 3 && segments[1] && segments[2]) {
        const item = Number(url.searchParams.get('item') ?? 0)
        if (!Number.isSafeInteger(item) || item < 0 || item > 1000)
          return send(res, 400, { error: 'item must be a whole number from 0.' })
        key = `part:${segments[1]}:${segments[2]}:${item}`
        if (req.headers['if-none-match'] === etagOf(key)) return send(res, 304, '', mediaCacheHeaders(key))
        found = await read(() => partMedia(segments[1], segments[2], item, signal))
      } else if (segments[0] === 't3' && segments.length === 2 && ATTACHMENT_ID.test(segments[1])) {
        key = `t3:${segments[1]}`
        found = await read(() => t3Media(segments[1], signal))
      } else if (segments[0] === 'blob' && segments.length === 2 && SHA256.test(segments[1])) {
        key = `blob:${segments[1]}`
        if (req.headers['if-none-match'] === etagOf(key)) return send(res, 304, '', mediaCacheHeaders(key))
        found = await read(() => blobMedia(segments[1], signal))
      } else {
        return send(res, 404, { error: 'Unknown media route.' })
      }
    } catch (error) {
      if (error instanceof MediaError) return send(res, error.status, { error: error.message })
      throw error
    }
    if (!found) return undefined
    const name = nameParam && /^[^/\\\0]{1,180}$/.test(nameParam) ? nameParam : found.name
    send(res, 200, found.body, mediaHeaders({ type: found.type, name, download, etag: etagOf(key) }))
  }
}

/** A strong ETag for the bytes of one media key. The bytes of a key never change: a part's line and a blob's hash are fixed. */
const etagOf = (key) => `"${createHash('sha256').update(key).digest('base64url').slice(0, 27)}"`
const mediaCacheHeaders = (key) => ({ 'Cache-Control': 'private, max-age=31536000, immutable', ETag: etagOf(key) })
